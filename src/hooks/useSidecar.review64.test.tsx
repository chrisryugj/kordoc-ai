/** 64차 리뷰: 멈춤 안내는 스스로 다시 켜는 동안 그대로 두고(EngineNote), 사용자가 누른 다시 켜기는 앞 오류 글을 비워
 *  그 결과(또 멈춤)를 새로 알린다 */
import { hasDom } from "../test/dom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string) => (cmd === "sidecar_status" ? { error: "프로세스 종료됨" } : undefined)),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

if (hasDom) (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
const { useSidecar } = await import("./useSidecar");

let unmount: (() => void) | null = null;
afterEach(() => { unmount?.(); unmount = null; vi.useRealTimers(); });

describe.skipIf(!hasDom)("64차: 사용자가 누른 다시 켜기", () => {
  it("앞 오류 글을 비운다 (스스로 다시 켜기는 비우지 않는다)", async () => {
    vi.useFakeTimers();
    let last: ReturnType<typeof useSidecar> | null = null;
    function Probe() { last = useSidecar(); return null; }
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root.render(createElement(Probe)));
    unmount = () => act(() => root.unmount());
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(last!.errorMessage).toBe("문서 엔진이 멈췄습니다");
    await act(async () => last!.restart());
    expect(last!.status).toBe("starting");
    expect(last!.errorMessage).toBe("");
  });
});
