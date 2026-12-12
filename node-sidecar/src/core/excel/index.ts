/** 표 뽑기 (tables_extract) — kordoc extractTables 분류(데이터표·레이아웃·불확실) → XLSX·CSV·MD
 *
 * 레이아웃 표(조직도·비상연락망처럼 표를 그림판으로 쓴 것)는 only_data 로 거를 수 있다.
 */

import { readFile } from 'node:fs/promises';
import { atomicWriteFile } from '../files/io.js';
import { blocksToMarkdown, collectTableBlocks, extractTables, type IRTable } from 'kordoc';
import { parseBytes } from '../converter/index.js';
import type { TablesResult } from '../../types/rpc-contract.js';
import { sendProgress } from '../../infra/progress.js';
import { registerJob, runJob } from '../../infra/worker.js';
import { outputFile, stemOf } from '../output/index.js';
import { assertPageSpec, kordocPages, parsePageSpec } from '../render/index.js';
import { toCsv } from './csv.js';
import { buildXlsx, type Sheet } from './xlsx.js';

type Kind = TablesResult['tables'][number]['kind'];

const KIND: Record<string, Kind> = { 'semantic-table': 'data', 'non-tabular-layout': 'layout', uncertain: 'uncertain' };
const KIND_LABEL: Record<Kind, string> = { data: '자료표', layout: '배치용 표', uncertain: '판단 보류' };

/** 칸 글의 마크다운 링크 [글](주소) 를 사람이 읽는 꼴로 (kordoc 4.25.35 부터 XLSX 칸에도 링크가 실린다: 엑셀로 내보내면 기호가 그대로 찍혔다).
 *  메일 주소·주소 그대로인 링크는 글만, 그 밖은 "글 (주소)" */
export function plainLinks(text: string): string {
  return text.replace(/\[([^\]]*)\]\(([^)\s]+)\)/g, (_, label: string, url: string) => {
    const bare = url.replace(/^mailto:/i, '');
    return !label || label === url || label === bare ? (label || bare) : `${label} (${url})`;
  });
}

/** 표 → 칸 글 격자 (병합으로 덮인 칸은 빈 글, 링크는 글로) */
export function tableGrid(t: IRTable): string[][] {
  return Array.from({ length: t.rows }, (_, r) => Array.from({ length: t.cols }, (_, c) => plainLinks(t.cells[r]?.[c]?.text ?? '')));
}

/** hi 번째 줄부터의 머리: 머리 줄에 합친 칸이 있으면 두 줄 (성명 | 연락처 > 전화·이메일, 부서 | 희망인원 > 남·여).
 *  아랫줄 이름을 열 이름으로, 같은 아랫줄 이름이 여럿이면 윗줄을 앞에 (1학기 점수·2학기 점수). 세 줄 이상이면 null */
export function headerNames(grid: string[][], merges: NonNullable<Sheet['merges']>, hi: number): { names: string[]; depth: 1 | 2 } | null {
  const clean = (s: string | undefined) => (s ?? '').replace(/\s*\n\s*/g, ' ').trim();
  const headMerges = merges.filter((m) => m.r === hi && (m.rs > 1 || m.cs > 1));
  const cover = (c: number, m: { c: number; cs: number }) => c >= m.c && c < m.c + m.cs;
  // 두 줄 머리면 가로로 합친 칸 밖의 열은 위아래로 합쳤거나 아랫줄이 비었다. 아랫줄에 값이 있으면 그 줄은 자료다
  // (가로로 합친 칸 하나만 있는 한 줄 머리를 두 줄로 보면 첫 자료 줄이 열 이름이 됐다)
  const twoRow = headMerges.length > 0 && grid[hi].every((_, c) => headMerges.some((x) => (x.cs > 1 || x.rs > 1) && cover(c, x)) || !clean(grid[hi + 1]?.[c]));
  if (!twoRow) return { names: grid[hi].map((c) => clean(c)), depth: 1 };
  if (headMerges.some((m) => m.rs > 2) || merges.some((m) => m.r === hi + 1 && m.cs > 1)) return null;
  const pairs = grid[hi].map((_, c) => {
    const m = headMerges.find((x) => cover(c, x));
    const top = clean(m ? grid[hi][m.c] : grid[hi][c]);
    // 위아래로 합친 머리 칸은 아랫줄이 없다
    const under = headMerges.some((x) => x.rs > 1 && cover(c, x)) ? '' : clean(grid[hi + 1]?.[c]);
    return [top, under] as const;
  });
  return { names: pairs.map(([top, under]) => (!under ? top : top && top !== under && pairs.filter(([, u]) => u === under).length > 1 ? `${top} ${under}` : under)), depth: 2 };
}

export function tableMerges(t: IRTable): Sheet['merges'] {
  const out: NonNullable<Sheet['merges']> = [];
  t.cells.forEach((row, r) => row.forEach((cell, c) => {
    if (cell && (cell.rowSpan > 1 || cell.colSpan > 1)) out.push({ r, c, rs: Math.max(1, cell.rowSpan), cs: Math.max(1, cell.colSpan) });
  }));
  return out;
}

/** 작업자 일: 한글·엑셀·워드 문서의 표 (쪽·분류만 돌려준다. 그림 자르기는 하지 않는다) */
registerJob('tables', async ({ buf }: { buf: Uint8Array }) =>
  (await extractTables(Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength), { policy: 'none' }))
    .map((t) => ({ page: t.page, table: t.table, kind: t.classification.kind })));

export async function tablesExtract(
  p: { path: string; format: 'xlsx' | 'csv' | 'md'; pages?: string; only_data?: boolean; output_path?: string; allow_empty?: boolean },
  signal?: AbortSignal,
): Promise<TablesResult> {
  assertPageSpec(p.pages);
  sendProgress({ current: 0, total: 2, message: '표 찾는 중' });
  const buf = await readFile(p.path);
  const pdf = buf.subarray(0, 5).toString('latin1') === '%PDF-';
  let found: Array<{ page: number; table: IRTable; kind?: string }>;
  if (pdf) {
    // PDF 는 다른 변환과 같은 읽기 경로: 큰 문서는 작업자 스레드에서(엔진이 멈추지 않고 멈추기가 먹는다), 적은 쪽만 읽는다.
    // kordoc extractTables 는 문서 전체를 주 스레드에서 읽어 156쪽 PDF 의 3쪽 표 하나에 118초·1.9GB 를 썼다(쪽 범위 무시)
    const parsed = await parseBytes(buf, { filePath: p.path, classifyTables: true, layoutTables: 'keep', ...(p.pages?.trim() ? { pages: kordocPages(p.pages) } : {}) },
      (current, total) => sendProgress({ current, total, message: '표 찾는 중' }), signal);
    signal?.throwIfAborted();
    if (!parsed.success) throw new Error(`문서를 읽지 못했습니다: ${parsed.error}`);
    found = collectTableBlocks(parsed.blocks).flatMap((b) => (b.table ? [{ page: b.pageNumber ?? 1, table: b.table, kind: b.table.classification?.kind }] : []));
  } else {
    // 한글·워드 문서의 쪽 번호는 조판(렌더)해야 맞다: 읽기만 하면 구역·쪽 나누기만 세어 482쪽 문서가 12쪽으로 나왔다.
    // kordoc extractTables 는 멈춤 신호를 받지 않고 문서 통째로 돈다(40,000행 엑셀 하나에 엔진 주 스레드가 72초 멈췄다):
    // 작업자에서 돌려 엔진이 계속 요청을 받게 하고, 멈추면 작업자를 끝낸다
    found = await runJob<typeof found>('tables', { buf: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) }, { signal }).result;
    signal?.throwIfAborted();
  }
  // "5-"(끝까지)는 표가 나온 가장 뒤 쪽까지
  const pages = new Set(parsePageSpec(p.pages, found.reduce((m, t) => Math.max(m, t.page ?? 0), 0) || undefined));
  const picked = found
    .map((t, i) => ({ ...t, index: i, kind: (t.kind && KIND[t.kind]) || 'uncertain' }))
    // 쪽을 적었으면 그 쪽만: 적은 쪽이 표가 나온 쪽보다 뒤라 목록이 비어도 "제한 없음"으로 읽지 않는다
    .filter((t) => (!p.pages?.trim() || pages.has(t.page)) && (!p.only_data || t.kind === 'data'));
  if (!picked.length) {
    if (p.allow_empty) return { tables: [] };
    throw new Error(p.only_data && found.length ? '자료표가 없습니다. "자료가 든 표만"을 끄고 다시 시도하세요.' : '문서에서 표를 찾지 못했습니다.');
  }

  sendProgress({ current: 1, total: 2, message: `표 ${picked.length}개 저장 중` });
  const title = (t: (typeof picked)[number], n: number) => `표 ${n + 1}${t.page ? ` (${t.page}쪽, ${KIND_LABEL[t.kind]})` : ` (${KIND_LABEL[t.kind]})`}`;
  let data: Buffer | string;
  if (p.format === 'xlsx') {
    data = await buildXlsx(picked.map((t, n) => ({
      name: `표${n + 1}${t.page ? `_${t.page}쪽` : ''}`,
      rows: tableGrid(t.table),
      merges: tableMerges(t.table),
      header: t.table.hasHeader && t.kind === 'data',
    })));
  } else if (p.format === 'csv') {
    const rows: string[][] = [];
    picked.forEach((t, n) => {
      if (picked.length > 1) {
        if (n) rows.push([]);
        rows.push([`[${title(t, n)}]`]);
      }
      // 펼쳐 넣으면(push(...)) 약 12.5만 줄 넘는 표에서 RangeError
      for (const row of tableGrid(t.table)) rows.push(row);
    });
    data = toCsv(rows);
  } else {
    data = picked.map((t, n) => `## ${title(t, n)}\n\n${blocksToMarkdown([{ type: 'table', table: t.table }]).trim()}\n`).join('\n');
  }
  const outPath = outputFile({ output_path: p.output_path, source: p.path, name: `${stemOf(p.path)}_표.${p.format}` });
  await atomicWriteFile(outPath, data);
  sendProgress({ current: 2, total: 2, message: `표 ${picked.length}개 저장함` });

  return {
    tables: picked.map((t) => ({
      index: t.index,
      page: t.page || undefined,
      kind: t.kind,
      rows: t.table.rows,
      cols: t.table.cols,
      preview: tableGrid(t.table).slice(0, 5).map((r) => r.slice(0, 12).map((c) => (c.length > 40 ? `${c.slice(0, 40)}…` : c))),
    })),
    output_path: outPath,
  };
}
