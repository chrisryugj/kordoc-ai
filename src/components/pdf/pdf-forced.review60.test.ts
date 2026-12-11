/** 60차 리뷰 L9: 고대비(Windows 강제 색)에서 PDF 작업의 고른 쪽이 거의 안 보였다. 고른 표시가 종이의 그림자(box-shadow)뿐이라
 *  강제 색이 그림자를 지우면 구석의 작은 체크 표시만 남았다 → 강제 색에서는 종이에 시스템 강조색 3px 윤곽선 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const css = readFileSync(join(__dirname, "pdf.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** @media (forced-colors: active) { … } 안의 글 (중괄호 짝을 맞춰 자른다) */
function forcedBlocks(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/@media\s*\(\s*forced-colors\s*:\s*active\s*\)\s*\{/g)) {
    let depth = 1;
    let i = m.index! + m[0].length;
    const start = i;
    for (; i < text.length && depth; i++) depth += text[i] === "{" ? 1 : text[i] === "}" ? -1 : 0;
    out.push(text.slice(start, i - 1));
  }
  return out;
}

describe("고대비에서 PDF 작업의 고른 쪽", () => {
  it("강제 색에서 고른 쪽 종이에 3px 강조색 윤곽선", () => {
    const rules = forcedBlocks(css).flatMap((b) => [...b.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].split(",").map((s) => s.trim()), body: m[2] })));
    const hit = rules.find((r) => r.sel.includes('.kd-pg[data-sel="true"] .kd-pg-sheet'));
    expect(hit?.body).toMatch(/outline:\s*3px\s+solid\s+Highlight/);
  });
});
