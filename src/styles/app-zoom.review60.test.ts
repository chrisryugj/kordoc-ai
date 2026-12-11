/** 60차 리뷰 L10: 앱은 가장 좁은 폭 960 을 지키고(.kd-app min-width) html·body·#root 는 넘치는 것을 숨겨, 화면을 키워 CSS 폭이 960 아래가 되면
 *  오른쪽이 잘리고 가로 스크롤도 없었다(640×400 에서 설정의 저장 단추·PDF 작업의 저장 단추에 닿지 못함).
 *  → 창이 앱의 가장 작은 크기(960×560)보다 좁거나 낮으면 앱 상자가 스크롤한다. 넓은 창의 규칙은 그대로 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const css = readFileSync(join(__dirname, "app.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** @media 머리 → 안의 규칙들 (중괄호 짝을 맞춰 자른다) */
function mediaRules(text: string): Array<{ media: string; sel: string[]; body: string }> {
  const out: Array<{ media: string; sel: string[]; body: string }> = [];
  for (const m of text.matchAll(/@media([^{]+)\{/g)) {
    let depth = 1;
    let i = m.index! + m[0].length;
    const start = i;
    for (; i < text.length && depth; i++) depth += text[i] === "{" ? 1 : text[i] === "}" ? -1 : 0;
    for (const r of text.slice(start, i - 1).matchAll(/([^{}]+)\{([^{}]*)\}/g)) out.push({ media: m[1].trim(), sel: r[1].split(",").map((s) => s.trim()), body: r[2] });
  }
  return out;
}

describe("확대해 창보다 커진 앱", () => {
  const narrow = mediaRules(css).filter((r) => /max-width:\s*959\.98px/.test(r.media) && /max-height:\s*559\.98px/.test(r.media));
  const rule = (sel: string) => narrow.filter((r) => r.sel.includes(sel)).map((r) => r.body).join(";");

  it("좁거나 낮은 창에서는 앱 상자가 가로·세로로 스크롤하고, 안쪽은 가장 작은 크기(960×560)를 지킨다", () => {
    expect(rule(".kd-app")).toMatch(/overflow:\s*auto/);
    expect(rule(".kd-app")).toMatch(/min-width:\s*0/);
    expect(rule(".kd-app > .kd-main")).toMatch(/min-width:\s*calc\(960px - var\(--nav-width\)\)/);
    expect(rule(".kd-app > .kd-nav")).toMatch(/min-height:\s*560px/);
    expect(rule(".kd-app > .kd-main")).toMatch(/min-height:\s*560px/);
  });

  it("넓은 창의 앱 규칙은 그대로 (가장 좁은 폭 960, 높이 100vh)", () => {
    const base = [...css.replace(/@media[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((m) => m[1].trim() === ".kd-app")?.[2] ?? "";
    expect(base).toMatch(/min-width:\s*960px/);
    expect(base).toMatch(/height:\s*100vh/);
    expect(base).not.toMatch(/overflow/);
  });
});
