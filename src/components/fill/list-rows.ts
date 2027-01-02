/** 서식의 목록("{{#명단}} … {{/명단}}") 입력 값: 줄을 더하고, 명부의 같은 이름 열에서 한꺼번에 가져온다 (채우기는 엔진 core/fill/vars.ts) */

export interface ListSpec { name: string; fields: string[] }
export type ListRow = Record<string, string>;
/** none: 넣을 줄이 없다고 고른 목록 (문서에서 그 줄을 지운다). 손대지 않은 목록은 표기를 그대로 둔다 */
export interface ListValue { rows: ListRow[]; none?: boolean }
export type ListValues = Record<string, ListValue>;

/** 엔진과 같은 이름 맞추기: "성 명" 과 "성명" 은 같은 항목 */
const key = (s: string) => s.normalize("NFC").replace(/\s+/g, "");
const filled = (r: ListRow) => Object.values(r).some((v) => v.trim());
export const filledRows = (v?: ListValue): ListRow[] => (v?.rows ?? []).filter(filled);

/** 엔진에 보낼 줄: 빈 줄은 빼고, 손대지 않은 목록은 보내지 않는다 */
export function rowsToSend(lists: ListSpec[], values: ListValues): Record<string, ListRow[]> {
  const out: Record<string, ListRow[]> = {};
  for (const { name } of lists) {
    const rows = filledRows(values[name]);
    if (rows.length || values[name]?.none) out[name] = rows;
  }
  return out;
}

/** 명부에서 목록 항목과 같은 이름의 열만 옮긴다. 같은 열이 하나도 없으면 null */
export function rowsFromRoster(list: ListSpec, roster: { header: string[]; rows: Array<{ cells: string[] }> }): { rows: ListRow[]; missing: string[] } | null {
  const at = list.fields.map((f) => roster.header.findIndex((h) => key(h) === key(f)));
  if (at.every((c) => c < 0)) return null;
  const rows = roster.rows.map((r) => Object.fromEntries(list.fields.map((f, i) => [f, at[i] < 0 ? "" : r.cells[at[i]]?.trim() ?? ""]))).filter(filled);
  return { rows, missing: list.fields.filter((_, i) => at[i] < 0) };
}
