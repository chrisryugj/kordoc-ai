/** 57차 리뷰 M8(앱 전체): 아무 곳도 받지 않은 실패는 말없이 사라졌다 → 한국어로 알리고 기록한다. 멈춤(취소)은 알리지 않는다 */
import { hasDom } from "../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/rpc", () => ({
  rpc: vi.fn(async () => ({})), errorText: (e: unknown) => (e instanceof Error ? e.message : String(e)), isEngineDead: () => false,
  isAbort: (e: unknown) => e instanceof Error && e.name === "AbortError",
  listenEvent: () => () => {}, onNotify: () => () => {},
}));
vi.mock("../lib/native", () => ({ notifySystem: vi.fn() }));
vi.mock("../hooks/useSidecar", () => ({ useSidecar: () => ({ status: "ready", errorMessage: "", restart: () => {} }) }));
const { AppProvider } = await import("./app");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

/** 받지 않은 거절 알림 (jsdom 에는 PromiseRejectionEvent 가 없어 같은 꼴로 만든다) */
const reject = (reason: unknown) => {
  const e = Object.assign(new Event("unhandledrejection", { cancelable: true }), { reason });
  window.dispatchEvent(e);
  return e;
};

describe.skipIf(!hasDom)("받지 않은 실패", () => {
  it("한국어로 알리고 기본 처리(영어 콘솔 오류)는 막는다, 멈춤은 알리지 않는다", async () => {
    window.matchMedia = (() => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
    const toast = vi.fn();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<AppProvider toast={toast}><span /></AppProvider>));
    const e = reject(new Error("저장 창을 열지 못했습니다"));
    expect(e.defaultPrevented).toBe(true);
    expect(toast).toHaveBeenCalledWith("하던 일을 끝내지 못했습니다: 저장 창을 열지 못했습니다. 다시 해 보고, 계속되면 앱을 다시 켜세요.", "error");
    expect(err).toHaveBeenCalled();
    toast.mockClear();
    reject(Object.assign(new Error("취소했습니다"), { name: "AbortError" }));
    expect(toast).not.toHaveBeenCalled();
    err.mockRestore();
  });
});
