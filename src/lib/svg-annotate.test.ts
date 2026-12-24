/** 쪽 SVG 글 표시 (svg-annotate.ts markText·annotateValues) — kordoc 글 조각(textLength)·rhwp 글자 하나·<g transform> 안 글 */
import { describe, expect, it } from "vitest";
import { annotateBlocks, annotateValues, markText } from "./svg-annotate";

const KORDOC = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 595 842"><g transform="translate(10,20)">`
  + `<text x="50" y="100" font-size="10" textLength="60">금번 행사를 엽니다</text>`
  + `<text x="50" y="114" font-size="10" textLength="40">둘째 줄 글</text></g></svg>`;

describe("markText", () => {
  it("글 조각 안의 낱말만큼 상자를 그 <text> 바로 앞(같은 묶음)에 깐다", () => {
    const out = markText(KORDOC, "금번");
    const rect = /<rect data-kd-mark="1" x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"/.exec(out);
    expect(rect).not.toBeNull();
    // 10글자(띄어쓰기 포함) 60pt → 글자당 6pt, 두 글자 + 앞뒤 1pt
    expect(Number(rect![1])).toBeCloseTo(49, 0);
    expect(Number(rect![3])).toBeCloseTo(14, 1);
    expect(out.indexOf("<rect")).toBeLessThan(out.indexOf("금번"));
    expect(out.indexOf("<rect")).toBeGreaterThan(out.indexOf("<g transform"));
  });

  it("줄이 바뀌어도 이어 찾고 줄마다 상자 하나", () => {
    const out = markText(KORDOC, "엽니다 둘째");
    expect(out.match(/data-kd-mark/g)).toHaveLength(2);
  });

  it("발췌가 길어 다 못 찾으면 앞부분으로, 그래도 없으면 그대로", () => {
    expect(markText(KORDOC, "금번 행사를 엽니다 둘째 줄 글 그리고 문서에 없는 뒷말")).toContain("data-kd-mark");
    expect(markText(KORDOC, "없는 글")).toBe(KORDOC);
  });

  it("rhwp 꼴(글자마다 <text>)도 찾는다", () => {
    const svg = `<svg>${[..."이번에"].map((c, i) => `<text x="${10 + i * 10}" y="50" font-size="10">${c}</text>`).join("")}</svg>`;
    expect(markText(svg, "이번").match(/data-kd-mark/g)).toHaveLength(2);
  });
});

describe("annotateValues", () => {
  it("값이 든 글 조각에 data-kd-value 를 붙인다", () => {
    expect(annotateValues(KORDOC, [{ label: "행사", value: "행사를" }])).toContain('data-kd-value="행사"');
  });

  it("같은 값이 두 칸에 있으면 칸마다 하나씩, 짧은 값은 홀로 선 칸 글에만 붙인다", () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 595 842">`
      + `<text x="40" y="80" font-size="10" textLength="70">1. 신청 내용</text>`
      + `<text x="200" y="120" font-size="10" textLength="30">홍길동</text>`
      + `<text x="200" y="160" font-size="10" textLength="30">홍길동</text>`
      + `<text x="300" y="200" font-size="10" textLength="6">1</text></svg>`;
    const out = annotateValues(svg, [{ label: "신청인", value: "홍길동" }, { label: "수령인", value: "홍길동" }, { label: "수량", value: "1" }]);
    expect(out).toMatch(/data-kd-value="신청인" x="200" y="120"/);
    expect(out).toMatch(/data-kd-value="수령인" x="200" y="160"/);
    expect(out).toMatch(/data-kd-value="수량" x="300" y="200"/);
    expect(out).not.toMatch(/data-kd-value="[^"]*" x="40"/);
  });
});

describe("글자마다 자리를 적은 kordoc 조각 (x 목록은 글자 가운데, 장평은 matrix 배율)", () => {
  const LIST = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 595 842">`
    + `<text x="10" y="50" font-size="10" textLength="20">성명</text>`
    + `<text x="65 72.75 80.5" y="50" font-size="10" text-anchor="middle">가1나</text>`
    + `<text x="5 14 23" y="0" transform="matrix(0.8 0 0 1 100 200)" font-size="10" text-anchor="middle">홍길동</text></svg>`;
  const box = (out: string) => /<rect data-kd-mark="1" x="([\d.]+)" y="([\d.]+)" width="([\d.]+)"/.exec(out)!.slice(1).map(Number);

  it("찾은 글자만큼 상자를 깐다", () => {
    expect(box(markText(LIST, "1나"))).toEqual([69, 41, 17.5]);
    expect(box(markText(LIST, "홍길동"))).toEqual([99, 191, 24.4]);
  });
  it("값과 고칠 칸도 찾는다. 자리를 못 읽어 그 글을 통째로 건너뛰었다", () => {
    expect(annotateValues(LIST, [{ label: "성명", value: "홍길동" }])).toContain(`data-kd-value="성명" x="5 14 23"`);
    expect(annotateBlocks(LIST, [{ block: 3, text: "성명 가1나", locked: false }]).match(/data-kd-block="3"/g)).toHaveLength(2);
  });
});

describe("annotateBlocks 키보드 자리 (51차 UI-3)", () => {
  // 문단 하나(두 조각)와 표 한 줄(고칠 수 있는 칸 · 잠긴 칸)
  const SVG = `<svg xmlns="http://www.w3.org/2000/svg">`
    + `<text x="10" y="20" font-size="10" textLength="27">가온시</text><text x="40" y="20" font-size="10" textLength="18">보고</text>`
    + `<text x="10" y="40" font-size="10" textLength="18">이름</text><text x="60" y="40" font-size="10" textLength="27">홍길동</text></svg>`;
  const out = annotateBlocks(SVG, [
    { block: 0, text: "가온시 보고", locked: false },
    { block: 1, cell: { row: 0, col: 0 }, text: "이름", locked: false },
    { block: 1, cell: { row: 0, col: 1 }, text: "홍길동", locked: true },
  ]);
  const texts = [...out.matchAll(/<text ([^>]*)>([^<]*)<\/text>/g)].map((m) => ({ attrs: m[1], body: m[2] }));

  it("고칠 수 있는 문단·칸마다 첫 조각 하나에만 Tab 자리·단추 역할·이름을 단다", () => {
    const focusable = texts.filter((t) => /tabindex="0"/.test(t.attrs));
    expect(focusable.map((t) => t.body)).toEqual(["가온시", "이름"]);
    for (const t of focusable) expect(t.attrs).toContain('role="button"');
    expect(focusable[0].attrs).toContain('aria-label="문단 고치기: 가온시 보고"');
    expect(focusable[1].attrs).toContain('aria-label="표 칸 1행 1열 고치기: 이름"');
  });

  it("잠긴 칸과 같은 단위의 나머지 조각은 Tab 자리가 아니다", () => {
    expect(texts.find((t) => t.body === "보고")?.attrs).not.toContain("tabindex");
    expect(texts.find((t) => t.body === "홍길동")?.attrs).not.toContain("tabindex");
    expect(texts.find((t) => t.body === "홍길동")?.attrs).toContain('data-kd-locked="1"');
  });
});
