/** 57차 리뷰 L1: 양식 채우기 미리보기(form_fill dry_run)는 멈출 수 없어, 칸을 고칠 때마다 쌓여 저장이 그 뒤에 밀렸다.
 *  새 미리보기·저장·닫기 때 앞 미리보기를 멈춘다(엔진에 cancel) */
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

const schema = { success: true, fillable: true, confidence: 1, doc_b64: "AA==", fields: [{ label: "성명", value: "", type: "text", empty: true }] };
/** 미리보기 호출마다 받은 신호. 호출은 끝나지 않고(엔진이 오래 걸림) 멈추면 거절한다 */
const signals: AbortSignal[] = [];
const sidecarCall = vi.fn((m: string, _p?: unknown, o?: { signal?: AbortSignal }) => {
  if (m === "form_schema") return Promise.resolve(schema);
  return new Promise((_, reject) => {
    if (o?.signal) { signals.push(o.signal); o.signal.addEventListener("abort", () => reject(Object.assign(new Error("취소했습니다"), { name: "AbortError" }))); }
  });
});

let root: Root | null = null;
beforeAll(() => { if (hasDom) Element.prototype.scrollIntoView = () => {}; });
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

const type = (v: string) => act(() => {
  const input = document.querySelector<HTMLInputElement>('input[data-kd-field="성명"]')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, v);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

describe.skipIf(!hasDom)("57차 양식 채우기 미리보기 멈추기", () => {
  it("새 미리보기를 부르면 앞 미리보기를 멈추고, 닫으면 돌던 것도 멈춘다", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(
      <FillWizard file={{ name: "신청서.hwpx", path: "/가온시/신청서.hwpx" } as never} sidecarCall={sidecarCall} outputDir="" saveDir=""
        showToast={() => {}} onClose={() => {}} onOpenFolder={() => {}} />,
    ));
    for (let i = 0; i < 10 && !document.querySelector('input[data-kd-field="성명"]'); i++) await wait(0);
    type("가온이");
    await wait(900);
    type("나래");
    await wait(900);
    expect(signals.length).toBe(2);
    expect(signals[0].aborted, "앞 미리보기가 엔진에서 계속 돈다").toBe(true);
    expect(signals[1].aborted).toBe(false);
    // 멈춘 미리보기는 오류로 보이지 않는다
    expect(document.body.textContent).not.toContain("미리보기에 반영하지 못했습니다");
    act(() => root!.unmount());
    root = null;
    expect(signals[1].aborted).toBe(true);
  });
});
