/** 62차 리뷰 L: 화면 "같은 영수증" 알림이 결제와 그 취소 전표를 같은 영수증으로 묶었다 (금액의 부호를 버리고 견줬다) */

import { describe, expect, it } from "vitest";
import type { ReceiptRow } from "../../lib/contract";
import { twinGroups } from "./twins";

const row = (amount: string, extra: Partial<ReceiptRow> = {}): ReceiptRow => ({
  date: "2026-11-04", vendor: "가온문구", brn: "317-04-00528", purpose: "사무용품", amount, payment: "카드", note: "",
  supply: "", vat: "", approval: "12345678", owner: "", address: "", ...extra,
});

describe("같은 영수증으로 보이는 줄", () => {
  it("결제와 그 취소 전표(-45,000)는 묶지 않는다", () => {
    expect(twinGroups([row("45000"), row("-45000")])).toEqual([]);
  });

  it("같은 결제 두 장은 묶는다 (부호 있는 취소 두 장도)", () => {
    expect(twinGroups([row("45000"), row("-45000"), row("45000"), row("-45000")])).toEqual([[1, 3], [2, 4]]);
  });

  it("승인번호가 없으면 사업자번호로, 날짜·금액이 없으면 보지 않는다", () => {
    expect(twinGroups([row("9000", { approval: "" }), row("9000", { approval: "" })])).toEqual([[1, 2]]);
    expect(twinGroups([row("", {}), row("", {})])).toEqual([]);
  });
});
