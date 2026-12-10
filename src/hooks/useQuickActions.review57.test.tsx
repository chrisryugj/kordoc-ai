/** 57차 리뷰 L3: 빠른 동작은 늘 새 AbortController 의 신호로 돌아 멈출 길이 없었다(잘못 고른 폴더의 수백 개 가리기).
 *  도는 동안 진행(doing)과 멈추기(stop)를 내고, 멈추면 기다리던 동작도 버리고 알린다 */
import { hasDom } from "../test/dom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const app = vi.hoisted(() => ({ ready: true, settings: { org: {}, convert: { output_dir: "" } }, startBatch: vi.fn(), startPdf: vi.fn(), go: vi.fn(), toast: vi.fn() }));
vi.mock("../state/app", () => ({ useApp: () => app }));
vi.mock("../lib/rpc", () => ({ errorText: (e: { message?: string }) => String(e?.message ?? e), invokeCmd: vi.fn(async () => undefined), isAbort: (e: unknown) => e instanceof Error && e.name === "AbortError", rpc: vi.fn() }));
vi.mock("../lib/native", () => ({ notifyQuick: vi.fn(async () => true) }));
vi.mock("../components/workbench/tools/ReviewTool", () => ({ keepFromSettings: () => [] }));
vi.mock("../components/ui/useAsk", () => ({ askQuit: vi.fn(), useAsk: () => ({ ask: vi.fn(), dialog: null }) }));
vi.mock("../lib/quit", () => ({ onQuitGuard: () => () => undefined }));
const signals: AbortSignal[] = [];
const runQuick = vi.hoisted(() => vi.fn());
vi.mock("../lib/quick-actions", async (orig) => ({ ...(await orig<typeof import("../lib/quick-actions")>()), runQuick }));
runQuick.mockImplementation((_a: string, _p: string[], env: { signal: AbortSignal }) => {
  signals.push(env.signal);
  return new Promise((_, reject) => env.signal.addEventListener("abort", () => reject(Object.assign(new Error("취소했습니다"), { name: "AbortError" }))));
});
const { useQuickActions } = await import("./useQuickActions");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

describe.skipIf(!hasDom)("빠른 동작 멈추기", () => {
  it("도는 동안 진행을 내고, 멈추면 도는 것·기다리는 것을 멈추고 알린다", async () => {
    let hook: ReturnType<typeof useQuickActions> | null = null;
    function Probe() { hook = useQuickActions(); return null; }
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(createElement(Probe)));
    await act(async () => { hook!.run("redact", ["/d/a.hwpx", "/d/b.hwpx"]); hook!.run("pagenum", ["/d/c.pdf"]); });
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(hook!.doing).toEqual({ label: expect.any(String), count: 2 });
    await act(async () => { hook!.stop(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(signals.length).toBe(1);
    expect(signals[0].aborted).toBe(true);
    expect(hook!.doing).toBeNull();
    expect(app.toast).toHaveBeenCalledWith(expect.stringContaining("멈췄습니다"), "info");
    // 멈춘 동작은 실패로 창에 넘기지 않는다
    expect(app.startBatch).not.toHaveBeenCalled();
  });
});
