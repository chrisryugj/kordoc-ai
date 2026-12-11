/** 60차 리뷰 L8: PDF 작업에서 넣은 파일의 빼기(X)를 키보드로 누르면 단추가 사라져 초점이 본문(body)으로 빠졌다.
 *  다음 파일의 빼기로, 마지막이었으면 앞 파일로, 다 빼면 "파일 고르기"로 */
import { hasDom, focusName } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const PATHS = ["/가온/가.pdf", "/가온/나.pdf", "/가온/다.pdf"];
const app = {
  registerDrop: () => () => {}, dragTarget: null, toast: () => {}, pdfIntent: { nonce: 1, value: { paths: PATHS } },
  settings: null, setBadge: () => {}, uiMode: "full",
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
vi.mock("../common/file-menu", () => ({ useFileMenu: () => ({ items: () => [] }) }));
vi.mock("../../lib/native", () => ({ DOC_EXTENSIONS: ["pdf"], notifySystem: async () => {}, pickFiles: async () => [] }));
vi.mock("../../lib/rpc", () => ({
  errorText: (e: unknown) => String(e),
  isAbort: (e: unknown) => (e as { name?: string })?.name === "AbortError",
  rpc: vi.fn(async (method: string, params: Record<string, unknown>) => {
    if (method === "scan_paths") return { files: PATHS.map((path) => ({ path, name: path.split("/").pop(), format: "pdf" })) };
    if (method === "pdf_open") return { source: params.path, converted: false, secured: false, page_count: 1, pages: [{ width: 595, height: 842 }] };
    if (method === "pdf_thumbs") return { page_count: 1, pages: [] };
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
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); });
const byLabel = (label: string) => [...document.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === label || b.textContent?.trim() === label) as HTMLButtonElement;
const press = async (label: string) => { const b = byLabel(label); act(() => b.focus()); await act(async () => b.click()); await settle(); };

describe.skipIf(!hasDom)("60차: PDF 작업에서 파일을 뺀 뒤 초점", () => {
  it("다음 파일의 빼기, 마지막이면 앞 파일, 다 빼면 파일 고르기", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    act(() => root!.render(<PdfScreen active />));
    await settle();
    expect(document.querySelectorAll(".kd-pdf-chip").length).toBe(3);
    await press("나.pdf 빼기");
    expect(focusName()).toBe("다.pdf 빼기");
    await press("다.pdf 빼기");
    expect(focusName()).toBe("가.pdf 빼기");
    await press("가.pdf 빼기");
    expect(document.querySelectorAll(".kd-pdf-chip").length).toBe(0);
    expect(focusName()).toContain("파일 고르기");
  });
});
