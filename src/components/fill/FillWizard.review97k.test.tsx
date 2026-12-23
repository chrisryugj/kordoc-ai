/** 97차 k26: 양식 채우기 미리보기
 *  긴 값을 넣어 쪽이 늘어난 문서의 둘째 쪽을 보다가 값을 지우거나 줄이면 문서는 한 쪽으로 돌아가는데 보던 쪽 번호는 그대로였다:
 *  미리보기 자리에 "미리보기를 그리지 못했습니다"가 뜨고 쪽 표시는 "2 / 1"로 남았다 → 쪽 수가 줄면 마지막 쪽으로 옮긴다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// 문서 바이트 길이가 곧 쪽 수인 가짜 미리보기: 없는 쪽을 청하면 실제 엔진처럼 실패한다
vi.mock("../../lib/kordoc-preview", () => ({
  KordocPreview: class {
    pages = 0;
    async open(bytes: Uint8Array) { this.pages = bytes.length; return { pageCount: this.pages }; }
    async render(page: number) {
      if (page >= this.pages) throw new Error("쪽을 그리지 못했습니다.");
      return { text: async () => `<svg xmlns="http://www.w3.org/2000/svg"><text>쪽${page + 1}/${this.pages}</text></svg>` };
    }
    dispose() {}
  },
}));
vi.mock("../../lib/rhwp", () => ({ b64ToBytes: (b: string) => new Uint8Array(b === "TWO" ? 2 : 1) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: async () => null }));
vi.mock("../../lib/native", () => ({ pickSavePath: async () => null }));
const { FillWizard } = await import("./FillWizard");

const field = (label: string, type: string, row: number) => ({ label, value: "", type, empty: true, row, col: 0, table: 0 });
const answers: Record<string, (p?: Record<string, unknown>) => unknown> = {
  form_schema: () => ({ success: true, fillable: true, confidence: 1, doc_b64: "ONE", fields: [field("사유", "text", 1)] }),
  // 값을 넣으면 줄이 늘어 둘째 쪽이 생긴다
  form_fill: (p) => ({ success: true, filled: Object.entries(p!.values as Record<string, string>).map(([label, value]) => ({ label, value })), unmatched: [], output_path: "", verification: { reparse_ok: true, changed_blocks: 1 }, doc_b64: "TWO" }),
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
const pageText = () => document.querySelector(".kd-num.kd-muted")?.textContent ?? "";

describe.skipIf(!hasDom)("값을 지워 쪽이 줄어든 미리보기", () => {
  it("보던 쪽이 없어지면 마지막 쪽을 그린다", async () => {
    await open();
    const reason = document.querySelector<HTMLInputElement>('input[data-kd-field="사유"]')!;
    type(reason, "아주 긴 사유 ".repeat(200));
    await settle();
    expect(pageText()).toBe("1 / 2");
    await act(async () => { document.querySelector<HTMLButtonElement>('button[aria-label="다음 쪽"]')!.click(); await new Promise((r) => setTimeout(r, 20)); });
    expect(pageText()).toBe("2 / 2");
    expect(document.querySelector(".kd-preview")?.textContent).toBe("쪽2/2");

    type(reason, "");
    await settle();
    // 옛 코드: "2 / 1" 과 "미리보기를 그리지 못했습니다(쪽을 그리지 못했습니다.)"
    expect(document.body.textContent).not.toContain("미리보기를 그리지 못했습니다");
    expect(pageText()).toBe("1 / 1");
    expect(document.querySelector(".kd-preview")?.textContent).toBe("쪽1/1");
  });
});
