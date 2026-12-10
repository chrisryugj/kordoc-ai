/** 우리 기관 문서 모음의 문서마다 글: 줄 지문(같은 문서 가르기)·표현 후보(자주 쓰는 표현)를 목록(index.json) 밖
 *  org-corpus/text/<id>.json 에 둔다. 목록에 두면 4,000건에서 index.json 이 173MB 라 목록을 읽고 쓸 때마다(열 건 넣을 때마다·갈래 바꾸기)
 *  수백 ms 와 2GB 를 썼다. 같은 문서 견주기는 지문 색인으로(새 문서의 지문만 찾아 겹친 수를 센다) */

import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { dataDir } from '../../infra/config.js';
import { atomicWriteFile } from '../files/io.js';

export interface DocText {
  /** 줄 지문 (같은 문서의 HWP·HWPX 를 둘 다 넣지 않게) */
  prints: string[];
  /** 표현 후보: 짧은 줄, 숫자는 ○ (같은 갈래 여러 문서에 나온 것이 자주 쓰는 표현) */
  lines: string[];
}

export const textDir = () => join(dataDir(), 'org-corpus', 'text');
export const textFile = (id: string) => join(textDir(), `${id}.json`);
export const strs = (x: unknown) => (Array.isArray(x) ? x.filter((v): v is string => typeof v === 'string') : []);

/** 옛 판이 목록에 적은 지문·표현 (빈 배열은 없는 것으로: 새 판 목록을 읽은 옛 판은 빈 배열을 적는다) */
export function legacyOf(prints: unknown, lines: unknown): Partial<DocText> | undefined {
  const p = strs(prints);
  const l = strs(lines);
  if (!p.length && !l.length) return undefined;
  return { ...(p.length ? { prints: p } : {}), ...(l.length ? { lines: l } : {}) };
}

/** 문서 글 (파일이 없거나 깨졌으면 빈 것). legacy: 아직 옮기지 못한 옛 판 목록의 값이 앞선다 */
export async function readText(id: string, legacy?: Partial<DocText>): Promise<DocText> {
  let t: DocText = { prints: [], lines: [] };
  if (!legacy?.prints || !legacy.lines) {
    try {
      const j = JSON.parse(await readFile(textFile(id), 'utf8')) as Record<string, unknown>;
      t = { prints: strs(j?.prints), lines: strs(j?.lines) };
    } catch { /* 없는 파일·깨진 파일은 빈 것 */ }
  }
  return { prints: legacy?.prints ?? t.prints, lines: legacy?.lines ?? t.lines };
}

export async function writeText(id: string, t: DocText): Promise<void> {
  mkdirSync(textDir(), { recursive: true });
  await atomicWriteFile(textFile(id), JSON.stringify(t));
}

/** 여럿을 한 번에 n 개씩 (4,000건 파일을 한꺼번에 열면 열린 파일 수 한도에 걸린다) */
export async function inChunks<T, R>(list: T[], fn: (x: T) => Promise<R>, n = 32): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < list.length; i += n) out.push(...await Promise.all(list.slice(i, i + n).map(fn)));
  return out;
}

/** 줄 지문 색인: 지문 앞 7자리(28비트 수) → 그 지문이 든 문서 (하나면 id, 여럿이면 목록).
 *  수 열쇠라 글자 열쇠보다 가볍다(4,000건 160만 지문). 앞 7자리가 겹치는 다른 지문은 겹친 수를 조금 늘릴 뿐 95% 에 닿지 않는다 */
export interface PrintIndex {
  ids: Set<string>;
  size: Map<string, number>;
  whole: Map<string, string[]>;
  post: Map<number, string | string[]>;
}

export const newIndex = (): PrintIndex => ({ ids: new Set(), size: new Map(), whole: new Map(), post: new Map() });
const keyOf = (p: string) => parseInt(p.slice(0, 7), 16);

export function indexDoc(ix: PrintIndex, id: string, prints: string[], whole?: string): void {
  if (ix.ids.has(id)) return;
  ix.ids.add(id);
  ix.size.set(id, prints.length);
  if (whole) ix.whole.set(whole, [...(ix.whole.get(whole) ?? []), id]);
  for (const p of prints) {
    const k = keyOf(p);
    const at = ix.post.get(k);
    if (at === undefined) ix.post.set(k, id);
    else if (typeof at === 'string') { if (at !== id) ix.post.set(k, [at, id]); } else if (at.at(-1) !== id) at.push(id);
  }
}

/** 같은 문서(self 빼고)의 id. 글 전체 지문이 같거나(줄 지문이 셋도 안 되는 짧은 문서), 줄 지문이 95% 넘게 겹치면 같은 문서
 *  (같은 문서의 HWP·HWPX 는 0.99 넘게 겹친다. 틀이 같은 정기 보고는 표·본문의 숫자가 갈린다. 제목으로는 가르지 않는다:
 *  HWP·HWPX 를 다시 읽은 첫 줄이 서로 다를 때가 있다) */
export function findSame(ix: PrintIndex, prints: string[], whole: string, self?: string): string | undefined {
  const w = ix.whole.get(whole)?.find((id) => id !== self);
  if (w !== undefined) return w;
  const hits = new Map<string, number>();
  for (const k of new Set(prints.map(keyOf))) {
    const at = ix.post.get(k);
    if (at === undefined) continue;
    for (const id of typeof at === 'string' ? [at] : at) if (id !== self) hits.set(id, (hits.get(id) ?? 0) + 1);
  }
  for (const [id, n] of hits) {
    const m = Math.min(ix.size.get(id) ?? 0, prints.length);
    if (m >= 3 && n / m >= 0.95) return id;
  }
  return undefined;
}
