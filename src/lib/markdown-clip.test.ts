/** 56차 리뷰 H1: 글 보기에 그릴 양의 상한 (clipMarkdown) */
import { describe, expect, it } from "vitest";
import { clipMarkdown, VIEW_LIMITS } from "./markdown-clip";

const gfm = (rows: number, cols: number) => [
  `| ${Array.from({ length: cols }, (_, c) => `항목${c}`).join(" | ")} |`,
  `| ${Array.from({ length: cols }, () => "---").join(" | ")} |`,
  ...Array.from({ length: rows }, (_, r) => `| ${Array.from({ length: cols }, (_, c) => `${r}-${c}`).join(" | ")} |`),
].join("\n");
const html = (rows: number, cols: number) => [
  "<table>",
  ...Array.from({ length: rows }, (_, r) => `<tr>${Array.from({ length: cols }, (_, c) => `<td>${r}-${c}</td>`).join("")}</tr>`),
  "</table>",
].join("\n");

describe("글 보기 상한", () => {
  it("상한 아래 문서는 글을 그대로 둔다 (같은 글자열)", () => {
    const md = `# 제목\n\n본문 문단\n\n${gfm(100, 12)}\n\n${html(50, 10)}\n\n끝 문단`;
    const r = clipMarkdown(md);
    expect(r.cut).toBe(false);
    expect(r.markdown).toBe(md);
    expect(r.hiddenRows).toBe(0);
  });

  it("큰 표는 칸 상한까지의 행만 남기고, 남은 행 수를 센다", () => {
    const md = `# 명부\n\n${gfm(5000, 12)}\n\n뒤 문단`;
    const r = clipMarkdown(md);
    expect(r.cut).toBe(true);
    const lines = r.markdown.split("\n");
    // 머리·구분 줄은 그대로, 본문 행은 칸 상한 안
    expect(lines[2]).toMatch(/^\| 항목0/);
    expect(lines[3]).toMatch(/^\| ---/);
    const shownRows = lines.filter((l) => l.startsWith("|") && !l.startsWith("| ---")).length;
    expect(shownRows * 12).toBeLessThanOrEqual(VIEW_LIMITS.cells);
    expect(shownRows).toBeGreaterThan(100);
    // 머리 줄 포함 5,001행 가운데 보인 것을 뺀 나머지
    expect(r.hiddenRows).toBe(5001 - shownRows);
    expect(r.markdown).not.toContain("뒤 문단");
  });

  it("HTML 표(합친 칸)를 자르면 표를 닫는다", () => {
    const r = clipMarkdown(`앞 문단\n\n${html(3000, 12)}`);
    expect(r.cut).toBe(true);
    expect(r.markdown.trimEnd().endsWith("</table>")).toBe(true);
    const shown = (r.markdown.match(/<tr>/g) ?? []).length;
    expect(shown * 12).toBeLessThanOrEqual(VIEW_LIMITS.cells);
    expect(r.hiddenRows).toBe(3000 - shown);
  });

  it("상한이 표 머리에서 걸리면 그 표는 통째로 뒤로 (머리만 남은 빈 표를 그리지 않는다)", () => {
    // 앞 표 332행×12칸 = 3,984칸, 뒤 표 머리 12칸 = 3,996칸, 뒤 표 첫 행에서 4,000칸을 넘는다
    const r = clipMarkdown(`${gfm(331, 12)}\n\n사이 문단\n\n${gfm(10, 12)}`);
    expect(r.cut).toBe(true);
    expect(r.markdown.trimEnd().endsWith("사이 문단")).toBe(true);
    expect(r.hiddenRows).toBe(11);
  });

  it("글만 긴 문서는 글자 상한에서 자르고 남은 행은 0", () => {
    const para = "가온시 공문 본문 문단입니다. ".repeat(20);
    const md = Array.from({ length: Math.ceil((VIEW_LIMITS.chars * 1.5) / (para.length + 2)) }, () => para).join("\n\n");
    const r = clipMarkdown(md);
    expect(r.cut).toBe(true);
    expect(r.markdown.length).toBeLessThanOrEqual(VIEW_LIMITS.chars);
    expect(r.markdown.length).toBeGreaterThan(VIEW_LIMITS.chars * 0.9);
    expect(r.hiddenRows).toBe(0);
  });
});
