/** 바뀐 값 맞추기 (values_scan·values_replace) — 여러 문서에 되풀이되는 날짜·시각·금액·장소를 새 값으로 고친 사본
 *
 * 한글 문서는 서식 그대로(kordoc 패치), 글 파일은 글자만 바꾼다. 원본은 두고 `이름_수정` 사본을 만든다.
 * 다른 형식(PDF·워드·엑셀)은 고치지 않고 옛 값이 든 자리만 알린다.
 * 시작하기 전에 바뀔 자리를 모두 보이고(dry_run), 사람이 뺀 자리(except)는 두고 바꾼다.
 */

import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { parse, type IRBlock } from 'kordoc';
import type { CommonValue, ValueDoc, ValueHit } from '../../types/rpc-contract.js';
import { sendProgress } from '../../infra/progress.js';
import { decodeText } from '../converter/index.js';
import { isHtmlRow } from '../converter/marks.js';
import { errorText, parseFailure } from '../errors.js';
import { writeClaimed } from '../files/io.js';
import { formatOf } from '../files/format.js';
import { sumFindings, weekdayFindings } from '../gongmun/consistency.js';
import { plainText } from '../gongmun/lint.js';
import { ratioFindings, tableRatioFindings } from '../gongmun/ratio.js';
import { headerFlags, isHwp5 } from '../hwp-save/hwp5.js';
import { patchedBytes } from '../hwpx-tools/index.js';
import { outputDir, outputFile, safeFileName, stemOf } from '../output/index.js';
import { textOf } from '../search/index.js';
import { applyEdits, changeProblem, planChanges, readValue, showValue, soleYear, valueSpots, type Change, type Edit, type Value } from './notation.js';

const TEXT = new Set(['md', 'txt', 'csv']);
/** 화면에 보일 자리 수 (문서마다). 바꾸기는 모두 한다 */
const MAX_HITS = 200;

/** why: 고치지 못하는 이유 (kind other) */
interface Doc { text: string; blocks: IRBlock[]; kind: 'hangul' | 'text' | 'other'; why?: string }

const NOT_HANGUL = '한글 문서와 글 파일만 고칩니다';
const OLD_HWP = '예전 판(HWP 3) 문서는 바로 고치지 못합니다. 한글에서 HWPX로 저장한 뒤 다시 하세요';
const LOCKED = '암호가 걸렸거나 배포용으로 저장한 문서는 고치지 못합니다. 한글에서 일반 문서로 저장한 뒤 다시 하세요';

async function readHangul(data: Uint8Array): Promise<{ text: string; blocks: IRBlock[] }> {
  // 패치할 글은 keep 출력이어야 한다 (lintFix 와 같다)
  const r = await parse(Buffer.from(data), { layoutTables: 'keep', reflowPages: false });
  if (!r.success) throw parseFailure(r, false);
  return { text: r.markdown, blocks: r.blocks };
}

/** 암호(0x02)·배포용(0x04)·DRM(0x10) HWP: 읽히더라도 고쳐 쓰지는 못한다. 잘린 파일은 읽기가 이유를 낸다 */
function isLocked(data: Uint8Array): boolean {
  try { return isHwp5(data) && (headerFlags(data) & 0x16) !== 0; } catch { return false; }
}

async function readDoc(path: string, signal?: AbortSignal): Promise<Doc> {
  const fmt = formatOf(path);
  const plain = async () => (await textOf(path, signal)).chunks.map((c) => c.text).join('\n');
  if (fmt === 'hwpx' || fmt === 'hwp') {
    const data = await readFile(path);
    if (isLocked(data)) return { text: await plain().catch((err) => { throw signal?.aborted ? err : new Error(`${LOCKED}.`); }), blocks: [], kind: 'other', why: LOCKED };
    return { ...(await readHangul(data)), kind: 'hangul' };
  }
  if (TEXT.has(fmt)) return { text: decodeText(await readFile(path)), blocks: [], kind: 'text' };
  return { text: await plain(), blocks: [], kind: 'other', why: fmt === 'hwp3' ? OLD_HWP : NOT_HANGUL };
}

/** 새 낱말의 문장부호를 그 자리의 표기로: 병합 칸 표는 엔티티, 문단·표 칸은 역슬래시 */
function escapeFor(text: string): (s: string, at: number) => string {
  return (s, at) => (isHtmlRow(text.slice(text.lastIndexOf('\n', at - 1) + 1, at + 1))
    ? s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\$/g, '\\$')
    : s.replace(/[\\*_~|<>$`]/g, '\\$&'));
}

/** 자리 앞뒤의 글 (같은 줄 안, 표는 칸 사이를 가운뎃점으로) */
function around(text: string, start: number, end: number): { left: string; right: string } {
  const head = text.lastIndexOf('\n', start - 1) + 1;
  const stop = text.indexOf('\n', end);
  const line = text.slice(head, stop < 0 ? text.length : stop);
  const html = isHtmlRow(line);
  const clean = (s: string) => plainText(html ? s.replace(/<\/t[dh]>(?=.)/gi, ' · ') : s, html);
  const before = clean(line.slice(0, start - head));
  const after = clean(line.slice(end - head));
  // 표 칸 하나짜리 값은 앞 칸(항목 이름)이 있어야 무엇인지 안다
  return { left: before.length > 40 ? `…${before.slice(-40)}` : before, right: after.length > 30 ? `${after.slice(0, 30)}…` : after };
}

function readChanges(list: Array<{ from: string; to: string }>): Change[] {
  if (!list.length) throw new Error('바꿀 값을 적으세요.');
  return list.map(({ from, to }) => {
    const problem = changeProblem(from, to);
    if (problem) throw new Error(problem);
    const a = readValue(from)!;
    return { from: a, to: a.kind === 'text' ? { kind: 'text' as const, text: to.trim() } : readValue(to)! };
  });
}

/** 바꾼 뒤 새로 생긴 어긋남 (합계·비율·요일). 전부터 있던 것은 알리지 않는다 */
function newMismatches(before: { text: string; blocks: IRBlock[] }, after: { text: string; blocks: IRBlock[] }): string[] {
  const find = (d: { text: string; blocks: IRBlock[] }) => [...sumFindings(d.blocks, d.text), ...ratioFindings(d.text), ...tableRatioFindings(d.blocks, d.text), ...weekdayFindings(d.text)].map((f) => f.message);
  const had = new Set(find(before));
  return [...new Set(find(after))].filter((m) => !had.has(m));
}

const KIND_ORDER = { date: 0, time: 1, money: 2, text: 3 };

/** 여러 문서에 함께 나오는 값 (문서 수가 많은 것부터) */
export async function valuesScan(p: { paths: string[] }, signal: AbortSignal): Promise<{ values: CommonValue[]; failed: number }> {
  const found = new Map<string, { value: Value; docs: Set<string>; count: number }>();
  let failed = 0;
  for (const [i, path] of p.paths.entries()) {
    signal.throwIfAborted();
    sendProgress({ current: i, total: p.paths.length, message: `${basename(path)} 읽는 중 (${i + 1}/${p.paths.length})` });
    try {
      const spots = valueSpots((await readDoc(path, signal)).text);
      const year = soleYear(spots);
      for (const { value: v } of spots) {
        const value = v.kind === 'date' && !v.y && year ? { ...v, y: year } : v;
        const key = JSON.stringify(value.kind === 'date' ? ['date', value.y ?? 0, value.m, value.d] : value);
        const e = found.get(key) ?? { value, docs: new Set<string>(), count: 0 };
        e.docs.add(path);
        e.count++;
        found.set(key, e);
      }
    } catch (err) {
      if (signal.aborted) throw err;
      failed++;
    }
  }
  const least = p.paths.length - failed > 1 ? 2 : 1;
  const values = [...found.values()].filter((e) => e.docs.size >= least)
    .sort((a, b) => b.docs.size - a.docs.size || b.count - a.count || KIND_ORDER[a.value.kind] - KIND_ORDER[b.value.kind])
    .slice(0, 30)
    .map((e) => ({ value: showValue(e.value), kind: e.value.kind as CommonValue['kind'], docs: e.docs.size, count: e.count }));
  return { values, failed };
}

export async function valuesReplace(
  p: { paths: string[]; changes: Array<{ from: string; to: string }>; dry_run?: boolean; except?: Array<{ path: string; at: number; before: string }>; output_dir?: string },
  signal: AbortSignal,
): Promise<{ results: ValueDoc[]; output_dir: string }> {
  const changes = readChanges(p.changes);
  const results: ValueDoc[] = [];
  for (const [i, path] of p.paths.entries()) {
    signal.throwIfAborted();
    const step = { current: i, total: p.paths.length, message: `${basename(path)} ${p.dry_run ? '찾는' : '바꾸는'} 중 (${i + 1}/${p.paths.length})` };
    sendProgress(step);
    try {
      results.push(await one(path, changes, p, signal));
    } catch (err) {
      if (signal.aborted) throw err;
      results.push({ path, ok: false, error: errorText(err), found: 0, hits: [], manual: [] });
    }
    sendProgress({ ...step, current: i + 1, item: results[results.length - 1] });
  }
  return { results, output_dir: outputDir({ output_dir: p.output_dir, source: p.paths[0] }) };
}

/** 정말 바뀌었는지 결과를 다시 읽어 센다: 바꿔 넣은 줄이 결과에 없으면 그 줄의 자리는 못 바꾼 것이다.
 *  표기는 읽을 때마다 다를 수 있어 글자로 풀어 비교하고, 같은 줄이 여럿이면 개수까지 본다 */
function unwritten(next: string, after: string, edits: Edit[]): Edit[] {
  const plain = (l: string) => plainText(l, isHtmlRow(l));
  const left = new Map<string, number>();
  for (const l of after.split('\n').map(plain)) left.set(l, (left.get(l) ?? 0) + 1);
  const missed: Edit[] = [];
  let i = 0, at = 0, shift = 0;
  for (const l of next.split('\n')) {
    const key = plain(l);
    const n = left.get(key) ?? 0;
    left.set(key, n - 1);
    for (; i < edits.length && edits[i].start + shift <= at + l.length; i++) {
      if (n <= 0) missed.push(edits[i]);
      shift += edits[i].after.length - (edits[i].end - edits[i].start);
    }
    at += l.length + 1;
  }
  return missed;
}

async function one(path: string, changes: Change[], p: Parameters<typeof valuesReplace>[0], signal: AbortSignal): Promise<ValueDoc> {
  const doc = await readDoc(path, signal);
  const { edits, unfit } = planChanges(doc.text, changes, doc.kind === 'hangul' ? escapeFor(doc.text) : undefined);
  const hits: ValueHit[] = edits.map((e, at) => ({ at, before: plainText(e.before), after: plainText(e.after), ...around(doc.text, e.start, e.end), ...(e.note ? { note: e.note } : {}) }));
  const manual: ValueDoc['manual'] = unfit.map((u) => {
    const { left, right } = around(doc.text, u.start, u.end);
    return { text: `${left} ${plainText(doc.text.slice(u.start, u.end))} ${right}`.trim(), reason: '이 단위로는 새 금액이 딱 떨어지지 않습니다' };
  });
  if (doc.kind === 'other') {
    return { path, ok: true, found: 0, hits: [], manual: [...hits.slice(0, MAX_HITS).map((h) => ({ text: `${h.left} ${h.before} ${h.right}`.trim(), reason: doc.why ?? NOT_HANGUL })), ...manual] };
  }
  const base = { path, ok: true, found: hits.length, hits: hits.slice(0, MAX_HITS), manual };
  if (p.dry_run) return base;
  const except = (p.except ?? []).filter((x) => x.path === path);
  for (const x of except) if (hits[x.at]?.before !== x.before) throw new Error('바뀔 곳을 본 뒤 문서가 바뀌었습니다. 바뀔 곳을 다시 보고 시작하세요.');
  const skip = new Set(except.map((x) => x.at));
  const chosen = edits.filter((_, at) => !skip.has(at));
  if (!chosen.length) return base;
  const next = applyEdits(doc.text, chosen);
  const fmt = formatOf(path);
  let bytes: Uint8Array;
  let after = { text: next, blocks: [] as IRBlock[] };
  if (doc.kind === 'hangul') {
    bytes = await patchedBytes(path, next).then((r) => r.data);
    after = await readHangul(bytes);
  } else {
    // 엑셀은 BOM 이 없는 UTF-8 CSV 의 한글을 깨뜨린다
    bytes = Buffer.from((fmt === 'csv' ? '\ufeff' : '') + next, 'utf-8');
  }
  const missed = unwritten(next, after.text, chosen);
  if (missed.length === chosen.length) throw new Error('찾은 곳이 서식을 지키며 고칠 수 없는 자리입니다. 편집기에서 직접 고치세요.');
  signal.throwIfAborted();
  const out = outputFile({ output_dir: p.output_dir, source: path, name: `${safeFileName(stemOf(path))}_수정.${fmt}`, claim: true });
  await writeClaimed(out, bytes);
  const warnings = [
    ...(missed.length ? [`${missed.length}곳은 서식을 지키며 고칠 수 없어 두었습니다: ${missed.slice(0, 3).map((e) => `"${plainText(e.before)}"`).join(', ')}`] : []),
    ...newMismatches(doc, after).slice(0, 3),
  ];
  return { ...base, output_path: out, replaced: chosen.length - missed.length, ...(warnings.length ? { warnings } : {}) };
}
