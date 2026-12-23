/** 긴 글 줄이기 (map-reduce) — 예산보다 긴 글을 조각별 요점으로 줄이고, 요점도 넘치면 한 번 더 줄인다
 *
 * 요약·한 장 보고·회의록처럼 "전체를 다 봐야 하는" 일에 쓴다. 특정 내용만 찾으면 되는 일은 selectPassages(검색)가 싸다.
 */

import { ask, contextCharBudget, dotRuns } from '../../infra/llm/index.js';
import { sendProgress } from '../../infra/progress.js';
import { outOfNumber } from '../redact/cut.js';
import { splitByBudget } from './docs.js';
import { FIDELITY_RULES } from './prompts.js';

const NOTE_TOKENS = 700;
/** 첫 바퀴에 읽는 조각 상한. 내장 모델(문맥 8천 토큰)로 300쪽 편람을 다 읽으면 40번 넘게 묻고 CPU 에서 몇 시간 걸린다 */
const MAX_PIECES = 8;
/** 조각을 읽는 데 쓰는 시간 상한. 앱은 ai_summarize·ai_draft 의 답을 1시간까지만 기다린다: 조각마다 묻는 호출이 8번에서 24번
 *  (첫 바퀴 8조각, 요점이 길이 한도에서 끊기면 조각마다 한 번 더, 요점이 아직 길면 다시 줄이는 바퀴: 가짜 서버 실측)이라 호출 하나가 3분인 내장 모델(CPU)이면
 *  줄여 읽기만으로 1시간을 넘겨 하던 일이 통째로 버려졌다. 상한을 넘으면 그때까지 읽은 요점으로 넘어간다(뒤의 최종 호출 몫을 남긴다) */
const READ_BUDGET_MS = 25 * 60_000;

/** 조각이 너무 많으면 처음과 끝을 넣어 고르게 고른다 */
function spread<T>(items: T[], n: number): T[] {
  if (items.length <= n) return items;
  return Array.from({ length: n }, (_, i) => items[Math.round((i * (items.length - 1)) / (n - 1))]);
}

const SYSTEM = [
  '당신은 긴 한국어 문서를 빠짐없이 요점으로 줄이는 정리 담당입니다.',
  FIDELITY_RULES,
  '- 불릿(-)으로만 쓰고, 머리말·맺음말은 쓰지 마세요.',
].join('\n');

/** 글에 남은 ● 덩이 가운데 runs 에 든 것이 있는지 (줄여 읽기에서 되돌리지 못한 가림 꼴이 최종 글에 남았나) */
export const hasLeftMasks = (text: string, runs?: string[]): boolean => Boolean(runs?.length) && dotRuns(text).some((r) => runs!.includes(r));

/** text 가 budgetChars 를 넘으면 요점으로 줄여 돌려준다. focus = 무엇을 중심으로 남길지 (예: "결정 사항과 할 일").
 *  partial = 너무 길어 일부 조각만 읽었을 때 (읽은 수·전체 수). late = 읽는 시간이 상한을 넘어 앞에서부터 그만큼만 읽었다.
 *  unresolved = 요점에 남은, 원래 값으로 되돌리지 못한 가림 꼴(● 덩이. 끝 4자리가 같은 전화 둘 등): 요점은 다음 질문에 사용자 글처럼
 *  실려 그 질문의 "되돌리지 못함" 판정에서 빠지므로, 부른 쪽이 최종 글에 이 덩이가 남았는지 보고 알린다 */
export async function condense(
  text: string,
  budgetChars: number,
  signal: AbortSignal,
  focus = '핵심 내용, 숫자·날짜·고유명사, 결정·요청 사항',
  budgetMs = READ_BUDGET_MS,
): Promise<{ text: string; redacted: number; partial?: { read: number; total: number }; late?: boolean; cut?: boolean; unresolved?: string[] }> {
  let redacted = 0;
  let cur = text;
  let partial: { read: number; total: number } | undefined;
  const pieceBudget = Math.max(1500, (await contextCharBudget({ reserveTokens: NOTE_TOKENS, signal })) - SYSTEM.length - 300);
  const startedAt = Date.now();
  let late = false;
  for (let round = 0; round < 3 && cur.length > budgetChars && !late; round++) {
    let pieces = splitByBudget(cur, pieceBudget);
    if (round === 0 && pieces.length > MAX_PIECES) {
      partial = { read: MAX_PIECES, total: pieces.length };
      pieces = spread(pieces, MAX_PIECES);
    }
    const notes: string[] = [];
    for (let i = 0; i < pieces.length; i++) {
      signal.throwIfAborted();
      // 읽는 시간이 상한을 넘으면 남은 조각은 읽지 않는다 (하나는 읽은 뒤에만)
      if (notes.length && Date.now() - startedAt > budgetMs) { late = true; break; }
      sendProgress({ current: i, total: pieces.length, message: `긴 글 나눠 읽는 중 (${i + 1}/${pieces.length})` });
      const note = (maxTokens: number) => ask({
        system: SYSTEM,
        messages: [{ role: 'user', content: `다음은 긴 문서의 ${i + 1}/${pieces.length} 부분입니다. ${focus}을(를) 중심으로 요점만 불릿으로 정리하세요.\n\n---\n\n${pieces[i]}` }],
        maxTokens,
        signal,
        stream: false,
      });
      let r = await note(NOTE_TOKENS);
      // 요점이 길이 한도에서 끊기면 그 조각의 뒷부분이 빠진 채 다음 단계의 근거가 된다 — 한도를 올려 한 번 다시 받는다
      if (r.truncated) r = await note(NOTE_TOKENS * 2);
      redacted += r.redacted;
      // 요점은 다음 질문에 다시 실려 그때 또 가려진다 — 여기서 되돌려 두어야 마지막 답의 가린 값도 되돌릴 수 있다
      notes.push(r.restore(r.text).trim());
    }
    // 첫 바퀴에서 그쳤으면 읽은 조각의 요점만(일부만 읽음으로 알린다), 요점을 다시 줄이던 바퀴면 아직 못 줄인 요점을 그대로 이어 붙인다
    if (late && round === 0) partial = { read: notes.length, total: partial?.total ?? pieces.length };
    cur = [...notes, ...(late && round > 0 ? pieces.slice(notes.length) : [])].join('\n\n');
  }
  // 세 번 줄여도 넘치면 뒤를 자른다 — 말없이 자르면 요약이 문서 끝을 본 것처럼 보였다(cut 으로 알린다)
  const cut = cur.length > budgetChars;
  if (cut) cur = cur.slice(0, outOfNumber(cur, budgetChars, -1));
  // 원문에 없던 ● 덩이 = 가려 보냈다가 되돌리지 못한 꼴 (원문에 사용자가 가려 둔 ● 는 뺀다)
  const own = new Set(text.match(/●+/g) ?? []);
  const unresolved = redacted ? [...new Set(dotRuns(cur))].filter((r) => !own.has(r)) : [];
  return { text: cur, redacted, ...(partial ? { partial } : {}), ...(late ? { late } : {}), ...(cut ? { cut } : {}), ...(unresolved.length ? { unresolved } : {}) };
}
