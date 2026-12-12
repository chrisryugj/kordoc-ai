/** 기준 시간 칸 — 집계를 다시 읽을 때(화면에 다시 들어옴·기간 바꿈·기록 지우기) 저장 안 한 칸은 사람이 친 값을 지킨다.
 *  prev: 지금 칸을 채운 앞 집계, next: 새로 읽은 집계, base: 지금 칸 값 */
export function keepEdits(
  prev: Array<{ key: string; baseline_min: number }> | undefined,
  next: Array<{ key: string; baseline_min: number }>,
  base: Record<string, string>,
): Record<string, string> {
  const was = new Map((prev ?? []).map((i) => [i.key, String(i.baseline_min)]));
  return Object.fromEntries(next.map((i) => {
    const typed = base[i.key];
    const edited = typed !== undefined && was.has(i.key) && typed !== was.get(i.key);
    return [i.key, edited ? typed : String(i.baseline_min)];
  }));
}

/** 한 건 기준 시간의 상한(분): 하루. 엔진(policy checkValue)과 같은 범위 */
export const BASELINE_MAX = 1440;

/** 저장할 기준 시간: 고친 칸만 (안 고친 칸까지 쓰면 기본 가정치가 기관이 정한 값으로 굳었다).
 *  비었거나 0~1440 의 정수가 아닌 칸이 있으면 저장하지 않고 그 칸을 돌려준다 (빈 칸이 Number("") 로 0분이 됐고,
 *  소수·아주 큰 수를 저장하면 엔진이 버려 "저장했습니다" 뒤 값이 되돌아갔다) */
export function editedBaselines(
  items: Array<{ key: string; label: string; baseline_min: number }>,
  base: Record<string, string>,
): { values: Record<string, number> } | { bad: { key: string; label: string; empty: boolean } } {
  const values: Record<string, number> = {};
  for (const i of items) {
    const typed = base[i.key];
    if (typed === undefined || typed === String(i.baseline_min)) continue;
    const v = typed.trim();
    if (!/^\d{1,4}$/.test(v) || Number(v) > BASELINE_MAX) return { bad: { key: i.key, label: i.label, empty: !v } };
    values[i.key] = Number(v);
  }
  return { values };
}
