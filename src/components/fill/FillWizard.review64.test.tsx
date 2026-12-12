/** 64차 리뷰: 고대비(강제 색)에서 서식 채우기 미리보기의 칸 이름 초점·짚은 표시가 보이지 않았다.
 *  짚은 칸 이름은 글자색(fill)·굵기로만 칠해 강제 색이 글자색을 지우면 굵기만 남았고, 강제 색 규칙에 칸 이름 자리가 없었다.
 *  → 짚은 칸 이름에 data-kd-on 을 달고, 강제 색 규칙에서 칸 이름 초점·짚은 칸 이름을 Highlight 윤곽선으로 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const SVG = vi.hoisted(() => ({ text: "<svg xmlns=\"http://www.w3.org/2000/svg\"><text x=\"10\" y=\"20\">부서명</text><text x=\"10\" y=\"40\">담당자</text></svg>" }));
vi.mock("../../lib/kordoc-preview", () => ({
  KordocPreview: class {
    async open() { return { pageCount: 1 }; }
    async render() { return { text: async () => SVG.text }; }
    dispose() {}
  },
}));
vi.mock("../../lib/rhwp", () => ({ b64ToBytes: () => new Uint8Array() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: async () => null }));
vi.mock("../../lib/native", () => ({ pickSavePath: async () => null }));
const { FillWizard } = await import("./FillWizard");

const schema = {
  success: true, fillable: true, confidence: 1, doc_b64: "AA==",
  fields: [
    { label: "부서명", value: "", type: "text", empty: true, row: 1, col: 1, table: 0 },
    { label: "담당자", value: "", type: "text", empty: true, row: 2, col: 1, table: 0 },
  ],
};
const sidecarCall = vi.fn(async (m: string) => (m === "form_schema" ? schema : { success: true, filled: [], unmatched: [], output_path: "", verification: { reparse_ok: true, changed_blocks: 0 } }));

let root: Root | null = null;
beforeAll(() => { if (hasDom) Element.prototype.scrollIntoView = () => {}; });
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

describe.skipIf(!hasDom)("미리보기 칸 이름 짚기", () => {
  it("입력 칸에 초점이 가면 그 칸 이름에만 data-kd-on 이 붙는다", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(
      <FillWizard file={{ name: "수요조사서.hwpx", path: "/가온시/수요조사서.hwpx" } as never} sidecarCall={sidecarCall} outputDir="" saveDir=""
        showToast={() => {}} onClose={() => {}} onOpenFolder={() => {}} />,
    ));
    for (let i = 0; i < 20 && !document.querySelector(".kd-preview text[data-kd-label]"); i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    const input = document.querySelector<HTMLInputElement>('input[data-kd-field="담당자"]')!;
    await act(async () => input.focus());
    const on = [...document.querySelectorAll(".kd-preview text[data-kd-on]")].map((e) => e.getAttribute("data-kd-label"));
    expect(on).toEqual(["담당자"]);
  });
});

describe("강제 색(고대비) 규칙", () => {
  it("칸 이름 초점과 짚은 칸 이름에 Highlight 윤곽선", () => {
    const css = readFileSync(join(__dirname, "../../styles/app.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const block = css.slice(css.search(/@media\s*\(\s*forced-colors\s*:\s*active\s*\)/));
    const rule = [...block.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((m) => m[1].includes(".kd-preview text[data-kd-label]:focus") && m[1].includes(".kd-preview text[data-kd-on]"));
    expect(rule, "강제 색 규칙에 칸 이름 자리가 없다").toBeTruthy();
    expect(rule![2]).toMatch(/outline:\s*2px\s+solid\s+Highlight/);
  });
});
