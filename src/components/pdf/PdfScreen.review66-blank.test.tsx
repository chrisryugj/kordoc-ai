/** 66차: PDF 작업 "빈 쪽 찾아 고르기"가 찾는 사이 바뀐 책상(뺀 파일)의 없는 쪽까지 골랐다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const st = { toasts: [] as string[], release: () => {} };
  const gate = new Promise<void>((r) => { st.release = r; });
  return { st, gate };
});
const toasts = h.st.toasts;
const app = {
  registerDrop: () => () => {}, dragTarget: null, toast: (m: string) => { h.st.toasts.push(m); }, pdfIntent: { nonce: 1, value: { paths: ["/가.pdf", "/나.pdf"] } },
  settings: null, setBadge: () => {}, uiMode: "full",
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
vi.mock("../common/file-menu", () => ({ useFileMenu: () => ({ items: () => [] }) }));
vi.mock("../../lib/native", () => ({ DOC_EXTENSIONS: ["pdf"], notifySystem: async () => {}, pickFiles: async () => [] }));
vi.mock("../../lib/rpc", () => ({
  errorText: (e: unknown) => String(e),
  isAbort: (e: unknown) => (e as { name?: string })?.name === "AbortError",
  rpc: vi.fn(async (method: string, params: Record<string, unknown>) => {
    if (method === "scan_paths") return { files: [{ path: "/가.pdf", name: "가.pdf", format: "pdf" }, { path: "/나.pdf", name: "나.pdf", format: "pdf" }] };
    if (method === "pdf_open") return { source: params.path, converted: false, secured: false, page_count: 2, pages: [{ width: 595, height: 842 }, { width: 595, height: 842 }] };
    if (method === "pdf_thumbs" && params.width === 80) {
      await h.gate;
      const pages = String(params.pages).split(/[,-]/).map(Number);
      const list = [];
      for (let p = Math.min(...pages); p <= Math.max(...pages); p++) list.push({ page: p, data_url: "data:image/jpeg;base64,AAAA" });
      return { page_count: 2, pages: list };
    }
    if (method === "pdf_thumbs") return { page_count: 2, pages: [] };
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
  // 쪽 그림: 하얀 쪽 (blankImage 가 빈 쪽으로 판정)
  g.Image = class { onload: (() => void) | null = null; onerror: (() => void) | null = null; naturalWidth = 80; naturalHeight = 113; set src(_v: string) { setTimeout(() => this.onload?.(), 0); } };
  (HTMLCanvasElement.prototype as unknown as Record<string, unknown>).getContext = () => ({
    drawImage() {}, getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4).fill(255) }),
  });
});

const { PdfScreen } = await import("./PdfScreen");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });
const settle = () => act(async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0)); });

describe.skipIf(!hasDom)("빈 쪽 찾기", () => {
it("찾는 사이 뺀 파일의 쪽은 고르지 않는다", async () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root!.render(<PdfScreen active />));
  await settle();
  expect(document.querySelector(".kd-pdf-count")?.textContent).toBe("4쪽 · 파일 2개");
  // 빈 쪽 찾기 시작
  act(() => document.querySelector<HTMLButtonElement>('button[aria-label="고르기"]')!.click());
  await settle();
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((e) => e.textContent?.includes("빈 쪽 찾아 고르기"))!;
  act(() => item.click());
  await settle();
  expect(document.body.textContent).toMatch(/빈 쪽 찾는 중 0\/4/);
  // 찾는 사이 둘째 파일을 책상에서 뺀다
  act(() => document.querySelector<HTMLButtonElement>('button[aria-label="나.pdf 빼기"]')!.click());
  await settle();
  expect(document.querySelector(".kd-pdf-count")?.textContent).toBe("2쪽 · 파일 1개");
  h.st.release();
  await settle();
  const count = document.querySelector(".kd-pdf-count")?.textContent;
  const save = [...document.querySelectorAll(".kd-pdf-save")].map((b) => b.textContent).join(" | ");
  expect(count).toBe("2 / 2쪽 고름");
  expect(toasts.join(" ")).toMatch(/빈 쪽 2개를 골랐습니다/);
  expect(save).not.toBe("");
});
});
