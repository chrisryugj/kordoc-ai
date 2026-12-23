/** 97차 k26: 양식 채우기 날짜 칸 옆 달력은 연도를 여섯 자리까지 받는다(상한이 없으면 연도 칸이 네 자리에서 월 칸으로 넘어가지 않는다).
 *  날짜가 든 달력에 연도를 이어 치면 "20261-11-20" 같은 글이 값 칸에 그대로 들어가 문서에 그 글이 찍혔다
 *  → 달력에 상한을 두고, 연-월-일 꼴이 아닌 값은 값 칸에 넣지 않는다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/kordoc-preview", () => ({
  KordocPreview: class {
    async open() { return { pageCount: 1 }; }
    async render() { return { text: async () => "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>" }; }
    dispose() {}
  },
}));
vi.mock("../../lib/rhwp", () => ({ b64ToBytes: () => new Uint8Array() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: async () => null }));
vi.mock("../../lib/native", () => ({ pickSavePath: async () => null }));
const { FillWizard } = await import("./FillWizard");

const answers: Record<string, () => unknown> = {
  form_schema: () => ({ success: true, fillable: true, confidence: 1, doc_b64: "AA==", fields: [{ label: "신청일", value: "", type: "date", empty: true, row: 1, col: 0, table: 0 }] }),
  form_fill: () => ({ success: true, filled: [], unmatched: [], output_path: "", verification: { reparse_ok: true, changed_blocks: 0 } }),
};
const sidecarCall = vi.fn(async (m: string) => answers[m]?.());

let root: Root | null = null;
beforeAll(() => { if (hasDom) Element.prototype.scrollIntoView = () => {}; });
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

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

describe.skipIf(!hasDom)("달력에서 고른 날짜", () => {
  it("연도는 네 자리까지만 받고, 날짜 꼴이 아닌 값은 값 칸에 넣지 않는다", async () => {
    await open();
    const text = document.querySelector<HTMLInputElement>('input[data-kd-field="신청일"]')!;
    const picker = document.querySelector<HTMLInputElement>('input[type="date"]')!;
    expect(picker.max).toBe("9999-12-31");
    type(picker, "2026-11-20");
    expect(text.value).toBe("2026. 11. 20.");
    // 연도 칸에 한 자를 더 친 순간
    type(picker, "20261-11-20");
    expect(text.value).toBe("2026. 11. 20.");
  });
});
