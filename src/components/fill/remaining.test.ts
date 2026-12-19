import { describe, it, expect } from "vitest";
import { remainingOf } from "./remaining";

const f = (label: string, o: { empty?: boolean; required?: boolean; type?: string } = {}) =>
  ({ label, empty: o.empty ?? true, required: o.required, type: o.type ?? "text" });

describe("66차 채운 뒤 남은 칸", () => {
  it("값이 없는 필수 칸·빈칸을 나누고, 값을 넣은 칸·원래 값이 있는 칸은 뺀다", () => {
    const r = remainingOf([f("성명", { required: true }), f("주소"), f("전화"), f("소속", { empty: false }), f("생년월일", { required: true })], { 성명: "홍길순", 전화: " " });
    expect(r).toEqual({ required: ["생년월일"], empty: ["주소", "전화"], sign: [] });
  });

  it("서명·날인 칸은 따로, 체크 칸은 비워도 남은 칸으로 보지 않는다", () => {
    const r = remainingOf([f("신청인 서명"), f("(인)"), f("날 인"), f("동의 여부", { type: "checkbox" }), f("도장")], {});
    expect(r).toEqual({ required: [], empty: [], sign: ["신청인 서명", "(인)", "날 인", "도장"] });
  });

  it("같은 이름 칸은 한 번만, 묶어 넣지 않는 칸은 뺀다", () => {
    const r = remainingOf([f("구분"), f("구분"), f("성 명"), f("성명")], {}, (l) => l === "성 명" || l === "성명");
    expect(r.empty).toEqual(["구분"]);
  });
});
