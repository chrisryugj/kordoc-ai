import { describe, it, expect } from "vitest";
import { choicesOf, hasBracketBox, marksOf, toggleChoice } from "./choices";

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

describe("62차 H2 대괄호 꼴 상자([ ] 책임 [ ] 참여)", () => {
  it("[ ]·[√]·[V]·[v]·[○] 를 상자로 읽는다", () => {
    expect(choicesOf("[ ] 책임 [ ] 참여")).toEqual(["책임", "참여"]);
    expect(choicesOf("[  ]단독감리     [  ]통합감리")).toEqual(["단독감리", "통합감리"]);
    expect(choicesOf("[ ] 지정\n[ ] 기재사항 변경")).toEqual(["지정", "기재사항 변경"]);
    expect(marksOf("[√] 가 [V] 나 [v] 다 [○] 라 [ ] 마")).toEqual([true, true, true, true, false]);
    expect(choicesOf("[ ] 적합")).toEqual(["적합"]);
    expect(hasBracketBox("[ ] 적합")).toBe(true);
    expect(hasBracketBox("□ 적합")).toBe(false);
  });
  it("상자가 글 뒤에 붙은 꼴은 상자 앞 글이 선택지", () => {
    expect(choicesOf("생태계교란 생물[ ]")).toEqual(["생태계교란 생물"]);
    expect(choicesOf("휴대전화 문자 수신 여부\n[ ] 예 [ ] 아니요")).toEqual(["예", "아니요"]);
  });
  it("고른 상자만 [√] 로 바꾸고 나머지 칸 글(띄어쓰기 포함)은 그대로 둔다", () => {
    expect(toggleChoice("[ ] 책임 [ ] 참여", 1, true)).toBe("[ ] 책임 [√] 참여");
    expect(toggleChoice("[  ]단독감리     [  ]통합감리", 0, true)).toBe("[√]단독감리     [  ]통합감리");
    expect(toggleChoice("[V] 책임 [ ] 참여", 0, false)).toBe("[ ] 책임 [ ] 참여");
  });
});
