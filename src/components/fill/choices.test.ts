import { describe, it, expect } from "vitest";
import { choicesOf, isChoiceCell, marksOf, pickChoice, toggleChoice } from "./choices";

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
    expect(isChoiceCell("[ ] 적합")).toBe(true);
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

/** 63차: 위첨자로 적은 선택지(약물운전자 정황진술보고서 "□<sup>예</sup> □<sup>아니오</sup>")의 첨자 표시가 체크 옆 글로 보였다 */
describe("63차 위첨자 선택지", () => {
  it("선택지 글에서 첨자 표시를 빼고, 보내는 값(칸 글)은 그대로", () => {
    const v = "∘과도한 흥분 □<sup>예</sup> □<sup>아니오</sup>";
    expect(choicesOf(v)).toEqual(["예", "아니오"]);
    expect(toggleChoice(v, 1, true)).toBe("∘과도한 흥분 □<sup>예</sup> ☑<sup>아니오</sup>");
  });
});

/** 65차: 상자가 하나뿐인 "□ 위 내용에 동의합니다" 칸에 "☑" 만 보내 동의 문구가 사라졌다 */
describe("65차 상자 하나와 글이 든 칸", () => {
  it("글이 있으면 선택지 칸, 상자 글자뿐이면 체크 하나", () => {
    expect(isChoiceCell("□ 위 내용에 동의합니다")).toBe(true);
    expect(isChoiceCell("위 내용에 동의합니다 □")).toBe(true);
    expect(isChoiceCell("□")).toBe(false);
    expect(isChoiceCell("")).toBe(false);
    expect(toggleChoice("□ 위 내용에 동의합니다", 0, true)).toBe("☑ 위 내용에 동의합니다");
  });
  it("명부 값과 글이 같은 선택지를 고른다", () => {
    expect(pickChoice("□ 남 □ 여", "여")).toBe("□ 남 ☑ 여");
    expect(pickChoice("[ ] 개인 [ ] 법인", "법 인")).toBe("[ ] 개인 [√] 법인");
    expect(pickChoice("□ 남 □ 여", "여성")).toBeNull();
    // 앞 사람 표시가 남은 양식: 둘 다 표시된 칸("☑ 남 ☑ 여")이 되지 않게 고르지 않는다
    expect(pickChoice("☑ 남 □ 여", "여")).toBeNull();
    expect(pickChoice("□ 남 ☑ 여", "여")).toBe("□ 남 ☑ 여");
    expect(pickChoice("본인 □예 □아니오 대리인 □예 □아니오", "아니오")).toBeNull();
  });
});
