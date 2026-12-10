/** 59차 PDF 작업 화면 키보드·빈 쪽 찾기: 크게 보기를 닫으면 그 쪽 카드로 초점(L2) */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// jsdom 은 화면 배치가 없어 격자가 앞 몇 줄만 그린다: 쪽을 적게
const N = 3;
const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
const toasts: string[] = [];
const hang = { on: false };
const app = {
  registerDrop: () => () => {}, dragTarget: null, toast: (m: string) => { toasts.push(m); }, pdfIntent: { nonce: 1, value: { paths: ["/가.pdf"] } },
  settings: null, setBadge: () => {}, uiMode: "full",
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
vi.mock("../common/file-menu", () => ({ useFileMenu: () => ({ items: () => [] }) }));
vi.mock("../../lib/native", () => ({ DOC_EXTENSIONS: ["pdf"], notifySystem: async () => {}, pickFiles: async () => [] }));
vi.mock("../../lib/rpc", () => ({
  errorText: (e: unknown) => String(e),
  isAbort: (e: unknown) => (e as { name?: string })?.name === "AbortError",
  rpc: vi.fn(async (method: string, params: Record<string, unknown>, opts?: { signal?: AbortSignal }) => {
    calls.push({ method, params });
    if (method === "pdf_thumbs" && hang.on) {
      // 멈추기를 누를 때까지 끝나지 않는 쪽 그림
      return new Promise((_, reject) => opts?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("멈춤"), { name: "AbortError" }))));
    }
    if (method === "scan_paths") return { files: [{ path: "/가.pdf", name: "가.pdf", format: "pdf" }] };
    if (method === "pdf_open") return { source: "/가.pdf", converted: false, secured: false, page_count: N, pages: Array.from({ length: N }, () => ({ width: 595, height: 842 })) };
    if (method === "pdf_thumbs") return { page_count: N, pages: [] };
    return {};
  }),
}));

beforeAll(() => {
  const g = globalThis as Record<string, unknown>;
  class Nothing { observe() {} unobserve() {} disconnect() {} }
  g.ResizeObserver ??= Nothing;
  g.IntersectionObserver ??= Nothing;
  (HTMLElement.prototype as unknown as Record<string, unknown>).scrollIntoView ??= () => {};
  // 보이는 상자만 키를 받는다(useDialogKeys): jsdom 은 배치가 없어 모두 안 보이는 것으로 친다
  (Element.prototype as unknown as Record<string, unknown>).getClientRects = () => [{ width: 1, height: 1 }];
});

const { PdfScreen } = await import("./PdfScreen");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; calls.length = 0; toasts.length = 0; });
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); });
const card = (n: number) => document.querySelectorAll<HTMLElement>(".kd-pg")[n - 1];
const press = (el: Element, key: string, code = key) => act(() => { el.dispatchEvent(new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true })); });
const frame = () => act(async () => { await new Promise((r) => requestAnimationFrame(() => r(null))); });

async function open() {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root!.render(<PdfScreen active />));
  await settle();
  expect(document.querySelectorAll(".kd-pg").length).toBe(N);
}

describe.skipIf(!hasDom)("59차: PDF 작업 키보드", () => {
  it("L2: 크게 보기를 Esc 로 닫으면 보던 쪽 카드로 초점이 돌아온다", async () => {
    await open();
    act(() => card(2).focus());
    press(card(2), "Enter");
    await settle();
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    // 크게 보기 안에서 다음 쪽으로 넘긴 뒤 닫는다
    press(document.activeElement!, "ArrowRight");
    await settle();
    press(document.activeElement!, "Escape");
    await settle();
    await frame();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement?.getAttribute("data-key")).toBe(card(3).dataset.key);
  });

  it("L3: X 키로 초점 쪽 앞에서 나누고 다시 누르면 푼다, 첫 쪽은 안내만. 단축키 목록에 있다", async () => {
    await open();
    act(() => card(2).focus());
    press(card(2), "x", "KeyX");
    await settle();
    expect(card(2).dataset.cut).toBe("true");
    expect(card(2).getAttribute("aria-label")).toContain("이 쪽부터 새 파일");
    press(card(2), "x", "KeyX");
    await settle();
    expect(card(2).dataset.cut).toBe("false");
    act(() => card(1).focus());
    press(card(1), "x", "KeyX");
    await settle();
    expect(card(1).dataset.cut).toBe("false");
    expect(toasts.join(" ")).toMatch(/첫 쪽 앞에서는 나눌 수 없습니다/);
    act(() => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("단축키"))!.click());
    expect(document.getElementById("pdf-keys")?.textContent).toMatch(/X.*나누기/);
  });

  const findBlank = async () => {
    act(() => document.querySelector<HTMLButtonElement>('button[aria-label="고르기"]')!.click());
    await settle();
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((e) => e.textContent?.includes("빈 쪽 찾아 고르기"))!;
    act(() => item.click());
    await settle();
  };

  it("L4: 빈 쪽 찾기는 판정용 작은 그림(80px)만 받고, 진행을 보이며 멈출 수 있다", async () => {
    await open();
    calls.length = 0;
    await findBlank();
    const asked = calls.filter((c) => c.method === "pdf_thumbs" && String(c.params.pages).includes("-"));
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((c) => c.params.width === 80), JSON.stringify(asked.map((c) => c.params.width))).toBe(true);
    expect(toasts.join(" ")).toMatch(/빈 쪽이 없습니다/);

    hang.on = true;
    try {
      await findBlank();
      expect(document.body.textContent).toMatch(/빈 쪽 찾는 중 0\/3/);
      const stop = [...document.querySelectorAll("button")].find((b) => b.textContent === "멈추기")!;
      act(() => stop.click());
      await settle();
      expect(toasts.join(" ")).toMatch(/빈 쪽 찾기를 멈췄습니다/);
      expect(document.body.textContent).not.toMatch(/빈 쪽 찾는 중/);
    } finally {
      hang.on = false;
    }
  });
});
