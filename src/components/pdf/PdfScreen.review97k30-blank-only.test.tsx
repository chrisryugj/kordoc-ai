/** 97차 k30: PDF 작업에서 파일을 넣고 빈 쪽을 넣은 뒤 파일을 빼면 책상에 빈 쪽만 남는다.
 *  저장 단추에 "1쪽 · .pdf"(이름 없음)가 보이고 이름 칸의 흐린 안내도 비었는데, 실제로는 "PDF.pdf" 로 저장됐다.
 *  저장 위치도 설정의 저장 위치가 비어 있으면 "첫 파일이 있는 폴더"라고 했지만 파일이 없어 문서 폴더에 저장됐다.
 *  → 빈 쪽만 남은 책상도 저장될 이름("PDF_정리")과 자리(문서 폴더)를 보이고 그 이름으로 저장한다 */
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

describe.skipIf(!hasDom)("빈 쪽만 남은 책상의 저장 안내", () => {
  it("보이는 이름으로 저장하고, 저장 위치를 문서 폴더로 알린다", async () => {
    await mount();
    act(() => document.querySelector<HTMLButtonElement>('button[aria-label="빈 쪽"]')!.click());
    act(() => document.querySelector<HTMLButtonElement>('button[aria-label="가.pdf 빼기"]')!.click());
    act(() => document.querySelector<HTMLButtonElement>('button[aria-label="나.pdf 빼기"]')!.click());
    await settle();
    const main = document.querySelector<HTMLButtonElement>('.kd-pdf-save[data-main="true"]')!;
    expect(main.textContent).toContain("1쪽 · PDF_정리.pdf");
    expect(document.querySelector<HTMLInputElement>('input[aria-describedby="pdf-name-hint"]')!.placeholder).toBe("PDF_정리");
    expect(document.querySelector(".kd-pdf-where")!.textContent).toBe("문서 폴더");
    act(() => main.click());
    await settle();
    expect(composed()).toHaveLength(1);
    expect((composed()[0].outputs as Array<{ name: string }>)[0].name).toBe("PDF_정리");
  });
});
