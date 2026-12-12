/** 효과 화면 기준 시간 — 다시 읽어도 저장 안 한 칸은 사람이 친 값을 지킨다 */

import { describe, it, expect } from "vitest";
import { editedBaselines, keepEdits } from "./baselines";

const items = (convert: number, merge: number) => [{ key: "convert", baseline_min: convert }, { key: "merge", baseline_min: merge }];

describe("keepEdits", () => {
  it("처음 읽으면 집계의 기준 시간으로 채운다", () => {
    expect(keepEdits(undefined, items(10, 30), {})).toEqual({ convert: "10", merge: "30" });
  });

  it("기간을 바꿔 다시 읽어도 저장 안 한 칸은 그대로 둔다", () => {
    expect(keepEdits(items(10, 30), items(10, 30), { convert: "15", merge: "30" })).toEqual({ convert: "15", merge: "30" });
  });

  it("저장한 뒤 다시 읽으면 새 기준 시간으로 (고친 칸과 같은 값)", () => {
    expect(keepEdits(items(10, 30), items(15, 30), { convert: "15", merge: "30" })).toEqual({ convert: "15", merge: "30" });
  });

  it("고치지 않은 칸은 새로 읽은 값을 따른다", () => {
    expect(keepEdits(items(10, 30), items(12, 40), { convert: "10", merge: "30" })).toEqual({ convert: "12", merge: "40" });
  });
});

describe("editedBaselines (51차 UI-10)", () => {
  const rows = [{ key: "convert", label: "문서를 글로 바꾸기", baseline_min: 10 }, { key: "merge", label: "문서 합치기", baseline_min: 30 }];

  it("고친 칸만 돌려준다 (안 고친 칸·같은 값으로 친 칸은 빼고)", () => {
    expect(editedBaselines(rows, { convert: "10", merge: "45" })).toEqual({ values: { merge: 45 } });
    expect(editedBaselines(rows, {})).toEqual({ values: {} });
  });

  it("비운 칸은 0분이 아니라 저장을 막는 칸으로", () => {
    expect(editedBaselines(rows, { convert: "", merge: "45" })).toEqual({ bad: { key: "convert", label: "문서를 글로 바꾸기", empty: true } });
  });

  it("숫자가 아닌 칸(점만·점 둘)도 막는다. 일부러 친 0 은 받는다", () => {
    expect(editedBaselines(rows, { merge: "1.2.3" })).toEqual({ bad: { key: "merge", label: "문서 합치기", empty: false } });
    expect(editedBaselines(rows, { merge: "." })).toEqual({ bad: { key: "merge", label: "문서 합치기", empty: false } });
    expect(editedBaselines(rows, { merge: "0" })).toEqual({ values: { merge: 0 } });
  });

  it("63차 L7: 소수·하루(1440분) 넘는 값은 엔진이 버려 저장 뒤 되돌아가므로 저장 전에 막는다", () => {
    const bad = { bad: { key: "merge", label: "문서 합치기", empty: false } };
    expect(editedBaselines(rows, { merge: "2.5" })).toEqual(bad);
    expect(editedBaselines(rows, { merge: "1441" })).toEqual(bad);
    expect(editedBaselines(rows, { merge: "99999999" })).toEqual(bad);
    expect(editedBaselines(rows, { merge: "1440" })).toEqual({ values: { merge: 1440 } });
  });
});
