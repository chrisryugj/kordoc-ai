/** 51차 리뷰 UI-3 을 고치다 찾은 같은 원인: React 19 는 dangerouslySetInnerHTML 에 새 객체가 오면 글이 같아도 쪽 그림을 다시 넣는다.
 *  서식 채우기는 칸을 고르면 미리보기의 칸 이름을 초록으로 칠하는데, 그 칸에 글자를 치면(다시 그림) 칠한 것이 바로 사라졌다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const SVG = `<svg xmlns="http://www.w3.org/2000/svg"><text x="10" y="20" font-size="10" textLength="18">성명</text><text x="10" y="40" font-size="10" textLength="18">주소</text></svg>`;
vi.mock("../../lib/kordoc-preview", () => ({
  KordocPreview: class {
    async open() { return { pageCount: 1 }; }
    async render() { return { text: async () => SVG }; }
    dispose() {}
  },
}));
vi.mock("../../lib/rhwp", () => ({ b64ToBytes: () => new Uint8Array() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: async () => null }));
vi.mock("../../lib/native", () => ({ pickSavePath: async () => null }));
const { FillWizard } = await import("./FillWizard");

const schema = {
  success: true, fillable: true, confidence: 1, doc_b64: "AA==",
  fields: [{ label: "성명", value: "", type: "text", empty: true }, { label: "주소", value: "", type: "text", empty: true }],
};
const sidecarCall = vi.fn(async (m: string) => (m === "form_schema" ? schema : { success: true, filled: [], unmatched: [] }));

let root: Root | null = null;
beforeAll(() => { if (hasDom) Element.prototype.scrollIntoView = () => {}; });
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

describe.skipIf(!hasDom)("서식 채우기 미리보기 칸 표시", () => {
  it("칸을 골라 글자를 쳐도 미리보기의 칸 이름 표시가 남는다", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(
      <FillWizard file={{ name: "신청서.hwpx", path: "/가온시/신청서.hwpx" } as never} sidecarCall={sidecarCall} outputDir="" saveDir=""
        showToast={() => {}} onClose={() => {}} onOpenFolder={() => {}} />,
    ));
    for (let i = 0; i < 5 && !document.querySelector('text[data-kd-label="성명"]'); i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const input = document.querySelector<HTMLInputElement>('input[data-kd-field="성명"]')!;
    act(() => input.focus());
    const label = () => document.querySelector<SVGTextElement>('text[data-kd-label="성명"]')!;
    expect(label().style.fill).toBe("var(--color-accent)");
    const shown = label();
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "홍");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(shown.isConnected).toBe(true);
    expect(label().style.fill).toBe("var(--color-accent)");
  });
});
