/** 63차 약점: 고대비(Windows 강제 색)에서 꺼진 아이콘 단추가 켜진 것과 같아 보였고(흐린 글자색이 단추 글자색으로 바뀜),
 *  눌린 아이콘 단추와 진행 막대(채움이 배경색뿐)가 보이지 않았다 → 강제 색 규칙에서 GrayText·Highlight */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const css = readFileSync(join(__dirname, "app.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** @media (forced-colors: active) { … } 안의 규칙들 (중괄호 짝을 맞춰 자른다) */
function forcedRules(text: string): Array<{ sel: string[]; body: string }> {
  const out: Array<{ sel: string[]; body: string }> = [];
  for (const m of text.matchAll(/@media\s*\(\s*forced-colors\s*:\s*active\s*\)\s*\{/g)) {
    let depth = 1;
    let i = m.index! + m[0].length;
    const start = i;
    for (; i < text.length && depth; i++) depth += text[i] === "{" ? 1 : text[i] === "}" ? -1 : 0;
    for (const r of text.slice(start, i - 1).matchAll(/([^{}]+)\{([^{}]*)\}/g)) out.push({ sel: r[1].split(",").map((s) => s.trim()), body: r[2] });
  }
  return out;
}
const bodyOf = (sel: string) => forcedRules(css).filter((r) => r.sel.includes(sel)).map((r) => r.body).join(";");

describe("강제 색(고대비)", () => {
  it("꺼진 단추는 GrayText", () => {
    for (const sel of [".kd-icon-btn:disabled", ".kd-btn:disabled", ".kd-seg button:disabled"]) expect(bodyOf(sel)).toMatch(/color:\s*GrayText/);
  });

  it("눌린 단추는 Highlight 윤곽선", () => {
    expect(bodyOf('button[aria-pressed="true"]')).toMatch(/outline:\s*2px\s+solid\s+Highlight/);
  });

  it("진행 막대 채움은 강제 색이 지우지 않는 Highlight, 틀은 글자색", () => {
    expect(bodyOf(".kd-progress > div")).toMatch(/forced-color-adjust:\s*none/);
    expect(bodyOf(".kd-progress > div")).toMatch(/background:\s*Highlight/);
    expect(bodyOf(".kd-progress")).toMatch(/border:\s*1px\s+solid\s+CanvasText/);
  });
});
