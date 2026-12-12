/** 칸 자리: 칸 목록(form_schema)의 행·열(0부터)과, 엔진이 알면 표 번호 */
export interface Place { row: number; col: number; table?: number }

/** 엔진(kordoc)이 칸을 찾는 이름: 띄어쓰기·쌍점·괄호를 지운다 (node-sidecar core/fill normLabel 과 같다) */
export const fillKey = (l: string) => l.trim().replace(/<\/?su[bp]>/g, "").replace(/[:：\s()（）·]/g, "");

/** 칸 이름마다 입력 칸이 가리키는 자리: 같은 이름 칸이 여러 곳이면 입력 칸 하나가 앞 칸을 가리킨다(기존 값도 앞 칸 것).
 *  채우기에 같이 넘겨 엔진이 다른 표·줄 칸에 넣으면 넣지 않게 한다 */
export function placesByLabel(fields: Array<{ label: string } & Place>): Record<string, Place[]> {
  const out: Record<string, Place[]> = {};
  for (const f of fields) out[f.label] ??= [f.table === undefined ? { row: f.row, col: f.col } : { row: f.row, col: f.col, table: f.table }];
  return out;
}

/** 엔진이 찾는 이름이 같은데 화면 이름은 다른 칸("성 명"·"성명", "구 분"·"구분") → 그 묶음의 이름들.
 *  엔진은 어느 칸인지 모르고 앞 칸에 넣어서(신고인 "성 명" 값이 사망자 "성명" 칸에), 이 칸들은 묶어 하나로 보이고 값을 넣지 않는다 */
export function clashGroups(fields: Array<{ label: string }>): Map<string, string[]> {
  const by = new Map<string, string[]>();
  for (const f of fields) {
    const k = fillKey(f.label);
    const names = by.get(k) ?? [];
    if (!names.includes(f.label)) by.set(k, [...names, f.label]);
  }
  const out = new Map<string, string[]>();
  for (const names of by.values()) if (names.length > 1) for (const l of names) out.set(l, names);
  return out;
}
