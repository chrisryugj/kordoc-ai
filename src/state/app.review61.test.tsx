/** 61차 L: 엔진이 한 번 다시 켜지면 세 길(상태 확인의 ready·죽은 엔진에 보낸 읽기 호출의 다시 켜기·Rust 의 sidecar:restarted)로
 *  다시 걸기가 와서, 편집기에 연 문서의 저장 표를 세 번 다시 받았다. 엔진 세대로 묶어 한 엔진에 한 번만 건다 */
import { hasDom } from "../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const engine = { gen: 1, status: "ready" as string };
const handlers = new Map<string, (p: unknown) => void>();
vi.mock("../lib/rpc", () => ({
  rpc: vi.fn(async (method: string) => (method === "get_settings" ? { org: { name: "가온시", person: "김가온" } } : method === "watch_list" ? [] : {})),
  errorText: (e: unknown) => String(e), isEngineDead: () => false, isAbort: () => false, onNotify: () => () => {},
  invokeCmd: vi.fn(async (cmd: string) => (cmd === "sidecar_generation" ? engine.gen : null)),
  listenEvent: (name: string, fn: (p: unknown) => void) => { handlers.set(name, fn); return () => handlers.delete(name); },
}));
vi.mock("../lib/native", () => ({ notifySystem: vi.fn() }));
vi.mock("../hooks/useSidecar", () => ({ useSidecar: () => ({ status: engine.status, errorMessage: "", restart: () => {} }) }));
const { AppProvider } = await import("./app");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; handlers.clear(); });
const flush = async () => { for (let i = 0; i < 20; i++) await act(async () => { await Promise.resolve(); }); };

describe.skipIf(!hasDom)("엔진 다시 켜짐 알림 묶기", () => {
  it("한 번 다시 켜짐에 세 길로 와도 한 번만, 새 엔진(세대)이면 다시", async () => {
    window.matchMedia = (() => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
    let rearmed = 0;
    const count = () => { rearmed++; };
    window.addEventListener("kordoc:engine-rearmed", count);
    const toast = vi.fn();
    const render = () => act(async () => root!.render(<AppProvider toast={toast}><span /></AppProvider>));
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await render();
    await flush();
    expect(rearmed).toBe(0);

    // 엔진 다시 켜짐(세대 2): Rust 이벤트 · 읽기 호출의 다시 켜기 · 상태 확인의 켜는 중 → ready
    engine.gen = 2;
    await act(async () => { handlers.get("sidecar:restarted")?.(2); });
    await act(async () => { window.dispatchEvent(new Event("kordoc:engine-restarted")); });
    engine.status = "starting";
    await render();
    engine.status = "ready";
    await render();
    await flush();
    expect(rearmed).toBe(1);

    // 또 다시 켜짐(세대 3): 다시 건다
    engine.gen = 3;
    await act(async () => { window.dispatchEvent(new Event("kordoc:engine-restarted")); });
    await act(async () => { handlers.get("sidecar:restarted")?.(3); });
    await flush();
    expect(rearmed).toBe(2);
    window.removeEventListener("kordoc:engine-rearmed", count);
  });
});
