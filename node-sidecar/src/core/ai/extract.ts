/** 여러 문서 × 열 → 표 — 문서마다 AI 1회(JSON 스키마), 실패한 문서는 failed 에 담고 나머지는 계속. xlsx(기본) 또는 csv 로 저장
 *
 * 행에는 열 값과 함께 "파일"(문서 이름) 칸이 맨 앞에 붙는다.
 */

import { writeClaimed } from '../files/io.js';
import { basename, extname } from 'node:path';
import type { BatchItemResult } from '../../types/rpc-contract.js';
import { ask, contextCharBudget, parseJsonLoose, type JsonSchema } from '../../infra/llm/index.js';
import { besideCells } from '../../infra/llm/mask-near.js';
import { sendProgress } from '../../infra/progress.js';
import { logger } from '../../infra/logger.js';
import { aiErrorText } from '../errors.js';
import { loadDoc, selectPassages, unescapeAnswer } from './docs.js';
import { cellText } from './fill.js';
import { stemOf } from '../output/index.js';
import { resolveOutputPath } from './output.js';
import { FIDELITY_RULES } from './prompts.js';
import { writeCsv, writeXlsx } from './xlsx.js';

const SYSTEM = [
  '당신은 문서에서 정해진 항목의 값을 찾아 표로 옮기는 정리 담당입니다.',
  FIDELITY_RULES,
  '- 문서에 적힌 값을 그대로 옮기세요. 문서에 없는 항목은 빈 문자열("")로 두세요.',
  '- 값만 쓰세요. 설명이나 출처를 붙이지 마세요.',
].join('\n');

const FILE_COL = '파일';

/** 답에서 항목 값을 담은 객체를 꺼낸다. 배열·null·다른 이름표로 온 답은 모든 칸이 빈 줄 하나로 저장돼 "문서에 값이 없음"으로 읽혔다 → 실패로 알린다.
 *  문서 하나 = 줄 하나(문서 수합이 차례로 짝을 맞춘다)라 여러 건으로 온 답은 펴지 않는다 */
function answerRow(text: string, columns: string[]): Record<string, unknown> {
  let raw = parseJsonLoose<unknown>(text);
  if (Array.isArray(raw)) {
    if (raw.length > 1) throw new Error(`AI가 이 문서에서 ${raw.length}건을 따로 뽑아 한 줄로 옮기지 못했습니다. 문서를 건마다 나눠 다시 뽑거나 값을 직접 옮기세요.`);
    raw = raw[0];
  }
  const row = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  if (!columns.some((c) => Object.hasOwn(row, c) && cellText(row[c]) !== undefined)) {
    throw new Error('AI 답에서 뽑을 항목의 값을 읽지 못했습니다. 다시 시도하거나 설정 › AI 연결에서 다른 모델을 고르세요.');
  }
  return row;
}

export async function extractTable(
  params: { paths: string[]; columns: string[]; output_path?: string },
  signal: AbortSignal,
): Promise<{ rows: Array<Record<string, string>>; output_path: string; failed: BatchItemResult[]; partial?: string[]; masked?: string[]; blanked?: Array<{ path: string; columns: string[] }>; unseen?: string[] }> {
  const columns = [...new Set((params.columns ?? []).map((c) => String(c).trim()).filter(Boolean))];
  if (!params.paths?.length) throw new Error('표로 만들 문서를 하나 이상 고르세요.');
  if (!columns.length) throw new Error('뽑을 항목(열 이름)을 하나 이상 적으세요.');

  const maxTokens = Math.min(2500, 200 + columns.length * 100);
  const budget = await contextCharBudget({ reserveTokens: maxTokens, signal });
  const colList = columns.map((c) => `- ${c}`).join('\n');
  const room = Math.max(800, budget - SYSTEM.length - colList.length - 400);
  const schema: JsonSchema = {
    type: 'object',
    properties: Object.fromEntries(columns.map((c) => [c, { type: 'string' }])),
    required: columns,
    additionalProperties: false,
  };

  const rows: Array<Record<string, string>> = [];
  const failed: BatchItemResult[] = [];
  /** 길어서 항목과 가까운 대목만 읽은 문서 — 빈칸이 "문서에 없음"이 아니라 "보지 못함"일 수 있다 */
  const partial: string[] = [];
  /** 되돌리지 못한 가림 꼴(●)이 칸에 남은 문서 */
  const masked: string[] = [];
  /** 글자가 아닌 값(객체)이 와서 비운 칸이 있는 문서: 빈칸이 "문서에 없음"이 아니다 */
  const blanked: Array<{ path: string; columns: string[] }> = [];
  /** 화면에 보이지 않는 글이 든 문서: 뽑은 값이 그 글에서 왔을 수 있다 */
  const unseen: string[] = [];
  for (let i = 0; i < params.paths.length; i++) {
    const path = params.paths[i];
    signal.throwIfAborted();
    sendProgress({ current: i, total: params.paths.length, message: `${basename(path)}에서 뽑는 중 (${i + 1}/${params.paths.length})` });
    try {
      const doc = await loadDoc(path, signal);
      const { selected, whole } = selectPassages(doc.passages, colList, room);
      if (!whole) partial.push(path);
      const text = selected.map((p) => p.text).join('\n\n');
      const r = await ask({
        system: SYSTEM,
        messages: [{ role: 'user', content: `[뽑을 항목]\n${colList}\n\n[문서: ${doc.name}]\n${text}\n\n항목 이름을 키로 하는 JSON 객체 하나로 답하세요.` }],
        schema,
        maxTokens,
        signal,
        stream: false,
      });
      const raw = answerRow(r.text, columns);
      const row: Record<string, string> = columns.includes(FILE_COL) ? {} : { [FILE_COL]: doc.name };
      const odd = columns.filter((c) => cellText(raw[c]) === undefined);
      if (odd.length) blanked.push({ path, columns: odd });
      const cells = columns.map((c): [string, string] => [c, unescapeAnswer(cellText(raw[c], ', ') ?? '')]);
      for (const [i, c] of columns.entries()) {
        // 가린 꼴이 같은 두 사람의 값은 다른 항목(성명)까지 보아야 안다
        row[c] = r.restore(cells[i][1], cells[i][1].includes('●') ? besideCells(cells, i) : undefined).trim();
        if (r.unresolved?.(row[c]) && !masked.includes(path)) masked.push(path);
      }
      rows.push(row);
      if (doc.unseen) unseen.push(path);
    } catch (err) {
      if (signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) throw err;
      logger.warn(`[ai_extract] ${basename(path)}: ${err instanceof Error ? err.message : String(err)}`);
      // 파일 오류(ENOENT·EBUSY …)는 영어 원문 대신 할 일을 적은 한국어로. AI 서버 연결 실패("fetch failed")도
      failed.push({ path, ok: false, error: aiErrorText(err) });
    }
  }
  if (!rows.length) throw new Error(`어느 문서에서도 뽑지 못했습니다: ${failed[0]?.error ?? '알 수 없는 오류'}`);

  const header = columns.includes(FILE_COL) ? columns : [FILE_COL, ...columns];
  const first = stemOf(params.paths[0]);
  const name = `${first}${params.paths.length > 1 ? ` 외 ${params.paths.length - 1}건` : ''} 추출표.xlsx`;
  const table = rows.map((r) => header.map((h) => r[h] ?? ''));
  // 표를 다 만든 뒤 이름을 빈 파일로 잡고 쓴다: 고르기만 하면 같은 이름을 고른 다른 작업과 겹칠 때 뒤 작업이 앞 결과를 덮었다
  const csv = extname(params.output_path ?? name).toLowerCase() === '.csv';
  const data = csv ? writeCsv(header, table) : await writeXlsx(header, table);
  const outPath = await resolveOutputPath(params.output_path, name, params.paths[0]);
  await writeClaimed(outPath, data);
  sendProgress({ current: params.paths.length, total: params.paths.length, message: `${rows.length}건 저장 완료` });
  const read = partial.filter((p) => !failed.some((f) => f.path === p));
  return { rows, output_path: outPath, failed, ...(read.length ? { partial: read } : {}), ...(masked.length ? { masked } : {}), ...(blanked.length ? { blanked } : {}), ...(unseen.length ? { unseen } : {}) };
}
