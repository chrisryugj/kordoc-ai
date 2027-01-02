/** 변수 서식: 한글에서 글자로 적어 둔 "{{성명}}"·"{{#명단}} … {{/명단}}" 을 칸 목록으로 바꾸고 채운다 (읽기와 채우기는 kordoc)
 *
 * 이름표 칸을 먼저 채우고 변수는 맨 뒤에 채운다: 목록은 표의 줄을 늘려서, 먼저 채우면 칸 목록의 자리(표·행)와 어긋난다.
 * 변수가 적힌 칸("연락처 | {{연락처}}")과 목록 줄의 칸은 이름표로 채우지 않는다(locked): 표기를 지우면 그 변수·목록을 채울 수 없다.
 */

import { extractVars, type VarField } from 'kordoc';
import { fillRaw } from './worker.js';

/** 줄마다 반복하는 목록과 그 항목 이름 */
export interface VarList { name: string; fields: string[] }
export type VarRows = Record<string, Array<Record<string, string>>>;
/** value 글 하나 · lines 한 줄에 하나씩 적는 목록("{{#붙임}}{{@번호}}. {{.}}{{/붙임}}") ·
 *  condition 값을 적으면 나오고 비우면 빠지는 글 · check 켜면 나오고 끄면 빠지는 글(값이 글에 나오지 않는다) */
export type VarKind = 'value' | 'lines' | 'condition' | 'check';
export interface DocVars { names: Array<{ name: string; kind: VarKind }>; lists: VarList[] }

/** kordoc 과 같은 이름 맞추기: "성 명" 과 "성명" 은 같은 변수 */
export const varKey = (name: string) => name.normalize('NFC').replace(/\s+/g, '');
const TOKEN = /\{\{\s*[#^/]?\s*([^{}\n]{1,100}?)\s*\}\}/g;
export const hasVar = (text: string) => text.includes('{{') && text.search(TOKEN) >= 0;
export const anyVar = (v: DocVars) => v.names.length + v.lists.length > 0;

/** 구획 안에서 제 항목으로 쓰는 이름 (차례·자기 값·제 이름은 뺀다). 안쪽 조건도 항목의 값이고, 안쪽 목록은 여기서 채우지 못해 뺀다 */
const columnsOf = (f: VarField): string[] => (f.fields ?? [])
  .filter((x) => x.name !== '.' && x.name !== '@번호' && varKey(x.name) !== varKey(f.name) && (x.kind === 'value' || !columnsOf(x).length))
  .map((x) => x.name);

export async function docVars(buf: ArrayBuffer): Promise<DocVars> {
  const out: DocVars = { names: [], lists: [] };
  const seen = new Map<string, { name: string; kind: VarKind }>();
  for (const f of await extractVars(buf)) {
    const fields = f.kind === 'section' ? [...new Map(columnsOf(f).map((n) => [varKey(n), n])).values()] : [];
    if (fields.length) { out.lists.push({ name: f.name, fields }); continue; }
    const uses = (name: string) => !!f.fields?.some((x) => varKey(x.name) === varKey(name));
    const kind: VarKind = f.kind === 'value' ? 'value' : uses('@번호') ? 'lines' : uses('.') || uses(f.name) ? 'condition' : 'check';
    const had = seen.get(varKey(f.name));
    // 같은 이름을 글 자리와 조건에 함께 쓰면("{{비고}}" 와 "{{#비고}}") 값을 적는 조건으로 본다
    if (had) { had.kind = had.kind === 'lines' || kind === 'lines' ? 'lines' : 'condition'; continue; }
    const one = { name: f.name, kind };
    seen.set(varKey(f.name), one);
    out.names.push(one);
  }
  return { names: out.names.filter((n) => !out.lists.some((l) => varKey(l.name) === varKey(n.name))), lists: out.lists };
}

/** 변수에 넣을 값(mine, 열쇠는 변수 이름)과 이름표 칸에 넣을 값(rest) */
export function splitValues(vars: DocVars, values: Record<string, string>): { mine: Record<string, string>; rest: Record<string, string> } {
  const names = new Map(vars.names.map((n) => [varKey(n.name), n.name]));
  const mine: Record<string, string> = {}, rest: Record<string, string> = {};
  for (const [k, v] of Object.entries(values)) {
    const name = names.get(varKey(k));
    if (name !== undefined) mine[name] = v;
    else rest[k] = v;
  }
  return { mine, rest };
}

/** 표마다 구획("{{#명단}} … {{/명단}}")에 든 줄: 여러 줄에 걸친 구획의 가운데 줄도 */
function sectionRows(table: string[][]): Set<number> {
  const out = new Set<number>();
  let open = 0;
  table.forEach((row, i) => {
    const marks = row.flatMap((c) => [...c.matchAll(/\{\{\s*([#^/])/g)].map((m) => m[1]));
    if (open > 0 || marks.length) out.add(i);
    for (const m of marks) open = Math.max(0, open + (m === '/' ? -1 : 1));
  });
  return out;
}

/** 이름표로 채우지 않을 칸 이름(정규화): 변수가 적힌 칸, 구획에 든 줄의 칸(빈칸을 채우면 늘어난 줄마다 그 값이 들어간다),
 *  목록 항목 이름(명단 머리 칸 "성명" 의 아래 칸이 "{{성명}}" 이다. 따로 "성명 | (빈칸)" 이 있으면 막지 않는다) */
export function lockedLabels(read: { fields: Array<{ label: string; value: string; row: number; table?: number }>; tables: string[][][] }, vars: DocVars, norm: (label: string) => string): Set<string> {
  const rows = read.tables.map(sectionRows);
  const touched = (f: (typeof read.fields)[number]) => hasVar(f.value) || hasVar(f.label) || (f.table !== undefined && !!rows[f.table]?.has(f.row));
  const own = new Set(read.fields.filter((f) => !touched(f)).map((f) => norm(f.label)));
  return new Set([
    ...read.fields.filter(touched).map((f) => norm(f.label)),
    ...[...vars.names.map((n) => n.name), ...vars.lists.flatMap((l) => l.fields)].map(norm).filter((n) => !own.has(n)),
  ]);
}

/** 이름표 칸 목록에서 변수가 적힌 칸을 빼고 그 자리에 변수를 넣는다 (칸 밖의 변수는 문서 차례로 그 앞뒤에) */
export function placeVars<T extends { label: string; value: string }>(fields: T[], vars: DocVars, locked: (f: T) => boolean, make: (v: DocVars['names'][number]) => T): T[] {
  const at = new Map(vars.names.map((n, i) => [varKey(n.name), i]));
  const inside = (f: T) => [...f.value.matchAll(TOKEN)].flatMap((m) => at.get(varKey(m[1])) ?? []);
  const out: T[] = [];
  let i = 0;
  const upTo = (n: number) => { while (i < n) out.push(make(vars.names[i++])); };
  const first = Math.min(...fields.flatMap(inside), vars.names.length);
  upTo(first);
  for (const f of fields) {
    const own = inside(f);
    if (own.length) upTo(Math.max(...own) + 1);
    if (!hasVar(f.value) && !locked(f)) out.push(f);
  }
  upTo(vars.names.length);
  return out;
}

/** RPC 로 받은 목록 줄: 글·숫자 값만 (다른 꼴은 빈 글) */
export function toRows(x: unknown): VarRows | undefined {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return undefined;
  const text = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
  return Object.fromEntries(Object.entries(x).filter(([, list]) => Array.isArray(list)).map(([name, list]) => [name, (list as unknown[])
    .filter((r): r is object => !!r && typeof r === 'object' && !Array.isArray(r))
    .map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, text(v)])))]));
}

/** 켜고 끄는 자리에 명부·AI 가 적은 "아니오"·"X"·"없음" 은 끔 */
const OFF = /^(?:아니오|아니요|아님|안\s?함|없음|무|해당\s?없음|해당\s?사항\s?없음|미해당|비해당|x|×|n|no|false|0|-|□|☐)$/i;
const blank = (v: string | undefined) => !v?.trim();

export interface VarFill {
  buffer: ArrayBuffer;
  /** 넣은 변수 (같은 이름이 여러 곳이면 하나로) */
  filled: Array<{ label: string; value: string }>;
  /** 넣은 목록과 줄 수 (0 은 넣을 줄이 없다고 준 목록: 그 줄을 문서에서 지웠다) */
  lists: Array<{ name: string; rows: number }>;
  /** 문서에 적은 글 (목록 줄의 값 포함) */
  written: string[];
  /** 서식을 고쳐야 하는 표기 문제 (짝이 없는 구획 등) */
  notes: string[];
}

/** 변수를 채운다. 값을 받지 않은 글 변수·목록은 표기를 그대로 두고(무엇이 남았는지 보이게), 조건은 비운 것으로 보아 그 글을 뺀다 */
export async function fillDocVars(buf: ArrayBuffer, vars: DocVars, values: Record<string, string>, rows: VarRows = {}, signal?: AbortSignal): Promise<VarFill> {
  const input: Record<string, unknown> = {};
  const filled: VarFill['filled'] = [], lists: VarFill['lists'] = [];
  for (const { name, kind } of vars.names) {
    const v = Object.hasOwn(values, name) ? values[name] : undefined;
    if (kind === 'check') input[name] = !blank(v) && !OFF.test(v!.trim());
    else if (kind === 'condition') input[name] = blank(v) ? '' : v;
    else if (v === undefined) continue;
    else input[name] = kind === 'lines' ? v.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : v;
    if (input[name] && !blank(v)) filled.push({ label: name, value: v! });
  }
  for (const list of vars.lists) {
    const given = Object.entries(rows).find(([k]) => varKey(k) === varKey(list.name))?.[1];
    if (!given) continue;
    const items = given.map((r) => Object.fromEntries(list.fields.map((f) => [f, Object.entries(r).find(([k]) => varKey(k) === varKey(f))?.[1] ?? ''])))
      .filter((r) => Object.values(r).some((v) => !blank(v)));
    // 줄마다 비운 항목인데 목록 밖에 같은 이름의 값이 있으면 그 값을 쓰게 뺀다
    const outer = list.fields.filter((f) => vars.names.some((n) => varKey(n.name) === varKey(f)) && items.every((r) => blank(r[f])));
    input[list.name] = items.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !outer.includes(k)).map(([k, v]) => [k, blank(v) ? '' : v])));
    if (items.length || !given.length) lists.push({ name: list.name, rows: items.length });
  }
  if (!Object.keys(input).length) return { buffer: buf, filled, lists, written: [], notes: [] };
  const r = await fillRaw(buf, input as Parameters<typeof fillRaw>[1], undefined, signal);
  return {
    buffer: r.buffer, filled, lists,
    written: r.filled.map((f) => f.value).filter((v) => !blank(v)),
    // 남은 변수는 leftVars 가 알리고, 미리보기 그림은 서식에서 고칠 곳이 아니다
    notes: (r.warnings ?? []).filter((w) => !/^(?:값이 없어 그대로 둔 변수|미리보기 그림\(PrvImage\))/.test(w)),
  };
}

/** 채운 문서에 표기 그대로 남은 변수와 목록 이름 */
export async function leftVars(buf: ArrayBuffer): Promise<string[]> {
  const names = (list: VarField[]): string[] => list.flatMap((f) => (f.name === '.' || f.name === '@번호' ? [] : [f.name]));
  return [...new Set(names(await extractVars(buf)))];
}
