import { describe, it, expect } from "vitest";
import { choicesOf, marksOf, toggleChoice } from "./choices";

describe("선택지 체크 칸", () => {
  it("상자 뒤 글을 선택지로", () => {
    expect(choicesOf("□예 □아니오")).toEqual(["예", "아니오"]);
    expect(choicesOf("□ 개인  □ 법인 □ 단체")).toEqual(["개인", "법인", "단체"]);
    expect(choicesOf("□")).toEqual([""]);
  });
  it("고른 것만 ☑ 로 바꾸고 선택지 글은 지킨다", () => {
    expect(toggleChoice("□예 □아니오", 1, true)).toBe("□예 ☑아니오");
    expect(toggleChoice("☑ 개인 □ 법인 ■ 단체", 0, false)).toBe("□ 개인 □ 법인 ☑ 단체");
    expect(marksOf(toggleChoice("□예 □아니오", 0, true))).toEqual([true, false]);
  });
});
