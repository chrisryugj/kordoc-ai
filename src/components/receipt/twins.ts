/** 같은 구매를 두 번 넣은 것 같은 줄 (카드 전표와 간이영수증, 같은 영수증 사진 두 장): 일자·금액·승인번호(없으면 사업자번호)가 같다.
 *  그대로 두면 지출조서 합계에 두 번 들어갔다. 금액은 부호까지 본다: 결제와 그 취소 전표(-45,000)는 같은 영수증이 아니다 */

import type { ReceiptRow } from "../../lib/contract";

/** 같은 영수증으로 보이는 줄 번호(1부터) 묶음 */
export function twinGroups(rows: ReceiptRow[]): number[][] {
  const seen = new Map<string, number[]>();
  rows.forEach((r, i) => {
    const id = (r.approval || r.brn).replace(/\D/g, "");
    const amount = r.amount.replace(/[^\d-]/g, "");
    if (!r.date || !/\d/.test(amount) || !id) return;
    const k = `${r.date}|${amount}|${id}`;
    seen.set(k, [...(seen.get(k) ?? []), i + 1]);
  });
  return [...seen.values()].filter((g) => g.length > 1);
}
