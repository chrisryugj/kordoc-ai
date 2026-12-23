/** 97차 k30: 양식 채우기의 "꼭 채울 칸 n곳이 남았습니다" 줄과 서명·날인 칸 안내는 채움 결과 상자 안에 있어,
 *  값을 하나도 넣지 않았을 때(와 넣은 값을 모두 지웠을 때)는 보이지 않았다: 무엇을 꼭 채워야 하는지는 값을 하나 넣고 미리보기가 돌아야 알 수 있었다.
 *  → 채움 결과가 없을 때도 남은 칸 줄을 보인다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/kordoc-preview", () => ({
  KordocPreview: class {
    async open() { return { pageCount: 1 }; }
    async render() { return { text: async () => `<svg xmlns="http://www.w3.org/2000/svg"><text>쪽</text></svg>` }; }
    dispose() {}
  },
}));
vi.mock("../../lib/rhwp", () => ({ b64ToBytes: () => new Uint8Array(1) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: async () => null }));
vi.mock("../../lib/native", () => ({ pickSavePath: async () => null }));
const { FillWizard } = await import("./FillWizard");

const field = (label: string, row: number, required = false) => ({ label, value: "", type: "text", empty: true, row, col: 0, table: 0, ...(required ? { required: true } : {}) });
const answers: Record<string, (p?: Record<string, unknown>) => unknown> = {
  form_schema: () => ({ success: true, fillable: true, confidence: 1, doc_b64: "ONE", fields: [field("성명", 1, true), field("연락처", 2, true), field("비고", 3), field("신청인 서명", 4)] }),
  form_fill: (p) => ({ success: true, filled: Object.entries(p!.values as Record<string, string>).map(([label, value]) => ({ label, value })), unmatched: [], output_path: "", verification: { reparse_ok: true, changed_blocks: 1 }, doc_b64: "ONE" }),
};
const sidecarCall = vi.fn(async (m: string, p?: Record<string, unknown>) => answers[m]?.(p));

let root: Root | null = null;
beforeAll(() => { if (hasDom) Element.prototype.scrollIntoView = () => {}; });
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; sidecarCall.mockClear(); });

const open = async () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(
    <FillWizard file={{ name: "신청서.hwpx", path: "/가온시/신청서.hwpx" } as never} sidecarCall={sidecarCall} outputDir="" saveDir="" showToast={() => {}} onClose={() => {}} onOpenFolder={() => {}} />,
  ));
  for (let i = 0; i < 10 && !document.querySelector("[data-kd-field]"); i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};
const type = (input: HTMLInputElement, v: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, v);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 900)); });
const left = () => document.querySelector("[data-kd-left]")?.textContent ?? "";

describe.skipIf(!hasDom)("양식 채우기: 남은 칸 줄", () => {
  it("값을 하나도 넣지 않았을 때도 꼭 채울 칸과 서명 칸을 알린다", async () => {
    await open();
    expect(sidecarCall.mock.calls.filter((c) => c[0] === "form_fill")).toEqual([]);
    expect(left()).toContain("꼭 채울 칸 2곳 · 빈칸 1곳이 남았습니다");
    expect(left()).toContain("성명, 연락처, 비고");
    expect(document.body.textContent).toContain("직접 서명하거나 도장을 찍을 칸: 신청인 서명");
  });

  it("남은 칸 줄은 한 번만 보이고, 값을 넣으면 줄어든다", async () => {
    await open();
    type(document.querySelector<HTMLInputElement>('input[data-kd-field="성명"]')!, "김가온");
    await settle();
    expect(document.querySelectorAll("[data-kd-left]")).toHaveLength(1);
    expect(left()).toContain("꼭 채울 칸 1곳 · 빈칸 1곳이 남았습니다");
    // 값을 모두 지우면 채움 결과가 사라져도 줄은 남는다
    type(document.querySelector<HTMLInputElement>('input[data-kd-field="성명"]')!, "");
    await settle();
    expect(left()).toContain("꼭 채울 칸 2곳");
  });
});
