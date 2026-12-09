/** 화면 말 사전(terms.ts): src/components 의 화면 글과 앱 안 도움말(docs/manual)에 쓰지 않는 말이 없는지 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { BANNED_TERMS } from "./terms";

const ROOT = join(__dirname, "..", "components");
/** 도움말 화면이 그대로 보이는 설명서 (51차 리뷰 UI-5: 화면에서 바꾼 이름이 여기 남아 "내 프롬프트" 등 없는 단추를 찾게 했다) */
const MANUAL = join(__dirname, "..", "..", "docs", "manual");
const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) && !/\.test\.tsx?$/.test(n) ? [p] : [];
});

/** 화면에 보일 글: 주석·console 줄을 뺀 뒤, 한글이 든 글자열과 JSX 글 */
function screenTexts(src: string): string[] {
  const code = src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1")
    .replace(/^.*console\.(?:log|warn|error|info|debug)\(.*$/gm, "");
  const out: string[] = [];
  for (const m of code.matchAll(/"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g)) {
    // 틀 글자열의 ${…} 는 코드다 (preview.rhwp 같은 이름). 틀 안 틀은 안쪽 ` 에서 끊겨 닫는 } 가 없을 수 있다
    const s = m[1] ?? m[2] ?? (m[3] ?? "").replace(/\$\{[^}]*(?:\}|$)/g, " ");
    if (/[가-힣]/.test(s)) out.push(s);
  }
  for (const m of code.matchAll(/>([^<>{}]*[가-힣][^<>{}]*)</g)) out.push(m[1]);
  return out;
}

describe("화면 말 사전", () => {
  it("검사기는 화면 글만 본다: 글자열·JSX 글은 잡고 주석·console·코드 이름은 뺀다", () => {
    const src = [
      'import { RhwpPreview } from "../../lib/rhwp-preview";',
      '// K팀장 은 옛 이름 (주석)',
      'console.warn("[x] rhwp 열기 실패 — 대체");',
      'const a = <p>K팀장이 봅니다</p>;',
      'toast(`${preview.rhwp ? "a" : "b"} 미리보기 — 끝`);',
    ].join("\n");
    const texts = screenTexts(src);
    expect(texts.some((t) => t.includes("K팀장이 봅니다"))).toBe(true);
    expect(texts.some((t) => /—/.test(t))).toBe(true);
    expect(texts.some((t) => /rhwp|주석/.test(t))).toBe(false);
  });

  it("화면 글에 쓰지 않는 말이 없다", () => {
    const hits: string[] = [];
    for (const f of files(ROOT)) {
      for (const t of screenTexts(readFileSync(f, "utf8"))) {
        for (const b of BANNED_TERMS) if (b.word.test(t)) hits.push(`${f.slice(ROOT.length + 1)}: "${t.slice(0, 60)}" → ${b.use} (${b.why})`);
      }
    }
    expect(hits).toEqual([]);
  });

  it("도움말 설명서(docs/manual)에도 쓰지 않는 말이 없다", () => {
    const hits: string[] = [];
    const docs = readdirSync(MANUAL).filter((n) => n.endsWith(".md"));
    expect(docs.length).toBeGreaterThan(0);
    for (const f of docs) {
      readFileSync(join(MANUAL, f), "utf8").split("\n").forEach((line, i) => {
        for (const b of BANNED_TERMS) if (b.word.test(line)) hits.push(`${f}:${i + 1}: "${line.trim().slice(0, 60)}" → ${b.use} (${b.why})`);
      });
    }
    expect(hits).toEqual([]);
  });
});
