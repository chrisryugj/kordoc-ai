/** 56차 리뷰 L2 화면: 글 보기의 "글을 뽑는 중"이 진행·멈추기 없이 떠 있었고, 엔진 호출에 멈춤 신호도 넘기지 않았다
 *  (큰 엑셀은 글을 뽑는 데 수십 초). → 진행 글·멈추기를 보이고, 멈추면 엔진 호출을 끊고 다시 읽기를 준다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

type Opts = { signal?: AbortSignal; onProgress?: (p: { current: number; total: number; message: string }) => void };
const calls = vi.hoisted(() => [] as Array<{ method: string; opts?: Opts }>);
vi.mock("../../lib/rpc", () => ({
  rpc: vi.fn((method: string, _p: unknown, opts?: Opts) => {
    calls.push({ method, opts });
    return new Promise((_, reject) => opts?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("취소했습니다"), { name: "AbortError" }))));
  }),
  errorText: (e: unknown) => String(e),
  isAbort: (e: unknown) => (e as Error)?.name === "AbortError",
}));
vi.mock("../../state/app", () => ({ useApp: () => ({ openDocs: () => {} }) }));
vi.mock("../common/usePagePreview", () => ({ usePagePreview: () => ({ open: async () => false, close: () => {}, mark: () => {}, need: () => {}, pageCount: 0, sizes: [], pages: {}, error: "" }) }));
vi.mock("../../lib/rhwp-preview", () => ({ RhwpPreview: class {}, rhwpWorth: () => false }));
vi.mock("../common/PageStack", () => ({ PageStack: () => null }));
const { DocViewer } = await import("./DocViewer");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; calls.length = 0; });

const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(label));

describe.skipIf(!hasDom)("글 보기: 글을 뽑는 동안", () => {
  it("진행 글과 멈추기가 보이고, 멈추면 엔진 호출을 끊고 다시 읽기를 준다", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    const doc = { path: "/가온시/명부.xlsx", name: "명부.xlsx" } as never;
    const info = { format: "xlsx", has_layout: false, page_count: 1, warnings: [] } as never;
    await act(async () => root!.render(<DocViewer doc={doc} info={info} scrollTo={null} live onPageCount={() => {}} />));
    expect(calls.map((c) => c.method)).toEqual(["convert"]);
    const { signal, onProgress } = calls[0].opts ?? {};
    expect(signal).toBeInstanceOf(AbortSignal);
    await act(async () => onProgress?.({ current: 1, total: 3, message: "명부.xlsx 읽는 중 1/3쪽" }));
    expect(document.body.textContent).toContain("명부.xlsx 읽는 중 1/3쪽");
    await act(async () => button("멈추기")!.click());
    expect(signal!.aborted).toBe(true);
    expect(document.body.textContent).toContain("멈췄습니다");
    expect(button("다시 읽기")).toBeTruthy();
  });
});
