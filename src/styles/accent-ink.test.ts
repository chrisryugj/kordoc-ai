/** 51차 리뷰 UI-1: 초록 단추 위 글자색(--color-accent-ink, 밝은 화면 흰색)을 흰 면 글자에 써서 문서 화면 "폭 맞춤"과
 *  점검 카드 "N쪽에서 보기"가 안 보였다(대비 1:1, 어두운 화면 1.09:1). accent-ink 는 초록 바탕을 깐 규칙에서만 쓴다 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const SRC = join(__dirname, "..");
const cssFiles = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? cssFiles(p) : n.endsWith(".css") ? [p] : [];
});

/** 규칙마다 고르개·본문 (주석을 빼고 가장 안쪽 { } 만: @media 안 규칙도 따로 잡힌다) */
const rules = (css: string) => [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));

describe("강조 글자색(accent-ink)", () => {
  it("초록 바탕(accent·accent-hover·accent-active)을 깐 규칙에서만 글자색으로 쓴다", () => {
    const bad: string[] = [];
    for (const f of cssFiles(SRC)) {
      for (const r of rules(readFileSync(f, "utf8"))) {
        if (/(?:^|[;\s])color:\s*var\(--color-accent-ink\b/.test(r.body) && !/background(?:-color)?:\s*var\(--color-accent(?:-hover|-active)?\)/.test(r.body)) {
          bad.push(`${f.slice(SRC.length + 1)}: ${r.sel}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it("흰 면 글자로 바꿔 쓴 강조색(accent)은 밝은·어두운 화면 바탕에서 4.5:1 이상", () => {
    const css = readFileSync(join(SRC, "styles", "variables.css"), "utf8");
    const block = (at: number) => css.slice(at, css.indexOf("}", at));
    const vars = (b: string) => Object.fromEntries([...b.matchAll(/(--color-[a-z-]+):\s*(#[0-9a-fA-F]{6})/g)].map((m) => [m[1], m[2]]));
    const lum = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    for (const v of [vars(block(css.indexOf(":root"))), vars(block(css.search(/\.dark\s*\{/)))]) {
      expect(ratio(v["--color-accent"], v["--color-bg-secondary"])).toBeGreaterThanOrEqual(4.5);
    }
  });
});
