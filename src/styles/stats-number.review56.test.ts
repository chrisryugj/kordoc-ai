/** 56차 리뷰 L1: 정보 탭 글자 수(공백 포함·공백 제외·원고지)의 큰 숫자가 좁은 칸에서 중간에 끊겼다("1,234,5" / "67자").
 *  본문은 낱말 단위 줄바꿈(keep-all)에 넘치면 아무 데서나 끊는 규칙(overflow-wrap: break-word)이라, 3등분 칸보다 긴 숫자가 쪼개졌다.
 *  → 숫자는 한 줄로 두고, 칸이 좁으면 숫자를 끊지 않고 칸을 다음 줄로 내린다 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const css = readFileSync(join(__dirname, "screens.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const rule = (sel: string) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((m) => m[1].trim() === sel)?.[2] ?? "";

describe("정보 탭 글자 수 숫자", () => {
  it("숫자 칸은 줄바꿈하지 않는다", () => {
    expect(rule(".kd-stats dd")).toMatch(/white-space:\s*nowrap/);
  });
  it("칸은 숫자 폭 아래로 줄지 않고, 모자라면 다음 줄로 내려간다", () => {
    expect(rule(".kd-stats")).toMatch(/flex-wrap:\s*wrap/);
    expect(rule(".kd-stats > div")).toMatch(/min-width:\s*max-content/);
  });
});
