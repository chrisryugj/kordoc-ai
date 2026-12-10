/** 56차 리뷰 M2 화면: 표 뽑기가 진행·멈추기 없이 "표를 찾는 중"만 보였다 (40,000행 엑셀은 1분 넘게 걸린다).
 *  → 엔진 진행 글을 보이고, 멈추기를 누르면 엔진에 보낸 호출을 끊는다 */
import { hasDom } from "../../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

type Opts = { signal?: AbortSignal; onProgress?: (p: { current: number; total: number; message: string }) => void };
const calls = vi.hoisted(() => [] as Array<{ method: string; opts?: Opts }>);
vi.mock("../../../lib/rpc", () => ({
  rpc: vi.fn((method: string, _p: unknown, opts?: Opts) => {
    calls.push({ method, opts });
    // 멈추기 전까지 끝나지 않는다
    return new Promise((_, reject) => opts?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("취소했습니다"), { name: "AbortError" }))));
  }),
  errorText: (e: unknown) => String(e),
  isAbort: (e: unknown) => (e as Error)?.name === "AbortError",
}));
vi.mock("../../../state/app", () => ({ useApp: () => ({ openDocs: () => {}, toast: () => {} }) }));
const { TablesTool } = await import("./TablesTool");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; calls.length = 0; });

const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(label));

describe.skipIf(!hasDom)("표 뽑기 진행·멈추기", () => {
  it("돌리는 동안 진행 글과 멈추기가 보이고, 멈추기는 엔진 호출을 끊는다", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    const doc = { path: "/가온시/명부.xlsx", name: "명부.xlsx" } as never;
    const info = { format: "xlsx", page_count: 1 } as never;
    await act(async () => root!.render(<TablesTool doc={doc} info={info} />));
    await act(async () => button("표 뽑기")!.click());
    expect(calls.map((c) => c.method)).toEqual(["tables_extract"]);
    const { signal, onProgress } = calls[0].opts ?? {};
    expect(signal).toBeInstanceOf(AbortSignal);
    await act(async () => onProgress?.({ current: 0, total: 2, message: "표 찾는 중" }));
    expect(document.body.textContent).toContain("표 찾는 중");
    await act(async () => button("멈추기")!.click());
    expect(signal!.aborted).toBe(true);
    expect(document.body.textContent).toContain("멈췄습니다");
  });
});
