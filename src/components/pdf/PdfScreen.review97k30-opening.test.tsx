/** 97차 k30: PDF 작업은 넣은 파일을 하나씩 연다. 여는 중에도 저장 단추와 Ctrl+S 가 살아 있어,
 *  파일 여럿을 놓고 바로 저장하면 그때까지 열린 파일의 쪽만 든 PDF 가 알림 없이 "저장했습니다"로 나왔다.
 *  → 다 열 때까지 책상 저장(하나로·나눠·그림으로)은 받지 않고 그렇게 알린다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const st = { toasts: [] as string[], release: () => {}, gated: false, calls: [] as Array<[string, Record<string, unknown>]> };
  const gate = new Promise<void>((r) => { st.release = r; });
  return { st, gate };
});
const app = {
  registerDrop: () => () => {}, dragTarget: null, toast: (m: string) => { h.st.toasts.push(m); }, pdfIntent: { nonce: 1, value: { paths: ["/가온/가.pdf", "/가온/나.pdf"] } },
  settings: null as unknown, setBadge: () => {}, uiMode: "full",
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
vi.mock("../common/file-menu", () => ({ useFileMenu: () => ({ items: () => [] }) }));
vi.mock("../../lib/native", () => ({ DOC_EXTENSIONS: ["pdf"], notifySystem: async () => {}, pickFiles: async () => [], pickFolder: async () => null }));
vi.mock("../../lib/quit", () => ({ markWork: () => () => {}, onQuitGuard: () => () => {}, askQuit: async () => true }));
vi.mock("../../lib/rpc", () => ({
  errorText: (e: unknown) => String(e),
  isAbort: (e: unknown) => (e as { name?: string })?.name === "AbortError",
  rpc: vi.fn(async (method: string, params: Record<string, unknown>) => {
    h.st.calls.push([method, params]);
    if (method === "scan_paths") return { files: [{ path: "/가온/가.pdf", name: "가.pdf", format: "pdf" }, { path: "/가온/나.pdf", name: "나.pdf", format: "pdf" }] };
    if (method === "pdf_open") {
      // 둘째 파일은 문을 열어 줄 때까지 여는 중
      if (h.st.gated && params.path === "/가온/나.pdf") await h.gate;
      return { source: params.path, converted: false, secured: false, page_count: 2, pages: [{ width: 595, height: 842 }, { width: 595, height: 842 }] };
    }
    if (method === "pdf_thumbs") return { page_count: 2, pages: [] };
    if (method === "pdf_compose") return { outputs: [{ output_path: "/가온/결과.pdf", page_count: 1, bytes: 10 }], secured: [] };
    return {};
  }),
}));

beforeAll(() => {
  const g = globalThis as Record<string, unknown>;
  class Nothing { observe() {} unobserve() {} disconnect() {} }
  g.ResizeObserver ??= Nothing;
  g.IntersectionObserver ??= Nothing;
  (HTMLElement.prototype as unknown as Record<string, unknown>).scrollIntoView ??= () => {};
  (Element.prototype as unknown as Record<string, unknown>).getClientRects = () => [{ width: 1, height: 1 }];
});

const { PdfScreen } = await import("./PdfScreen");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; h.st.calls.length = 0; h.st.toasts.length = 0; });
const settle = () => act(async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0)); });
const mount = async () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root!.render(<PdfScreen active />));
  await settle();
};
const composed = () => h.st.calls.filter((c) => c[0] === "pdf_compose").map((c) => c[1]);

const ctrlS = () => act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyS", key: "s", ctrlKey: true, bubbles: true })); });

describe.skipIf(!hasDom)("파일을 여는 중의 저장", () => {
  it("다 열기 전에는 저장하지 않고 알린다. 다 열면 모든 쪽을 저장한다", async () => {
    h.st.gated = true;
    await mount();
    expect(document.querySelector(".kd-pdf-count")?.textContent).toBe("2쪽 · 파일 1개");
    expect(document.body.textContent).toContain("여는 중");
    const main = document.querySelector<HTMLButtonElement>('.kd-pdf-save[data-main="true"]')!;
    expect(main.disabled).toBe(true);
    expect(main.textContent).toContain("파일을 다 연 뒤 저장할 수 있습니다");
    await ctrlS();
    await settle();
    expect(composed()).toEqual([]);
    expect(h.st.toasts.join(" ")).toContain("파일을 여는 중입니다. 다 연 뒤 저장하세요.");

    h.st.release();
    await settle();
    expect(document.querySelector(".kd-pdf-count")?.textContent).toBe("4쪽 · 파일 2개");
    expect(document.querySelector<HTMLButtonElement>('.kd-pdf-save[data-main="true"]')!.disabled).toBe(false);
    await ctrlS();
    await settle();
    expect(composed()).toHaveLength(1);
    expect((composed()[0].outputs as Array<{ pages: unknown[] }>)[0].pages).toHaveLength(4);
  });
});
