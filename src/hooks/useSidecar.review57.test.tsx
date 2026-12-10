/** 57차 리뷰 M1: 엔진이 0.3초에 켜져도 화면은 3초 주기 확인을 기다려 최대 3초 늦게 준비됐다(Rust 는 첫 Ready 때 이벤트를 보내지 않는다).
 *  켜는 중이면 0.2초마다 본다. 빠른 동작(waitReady)·카드 창도 같은 useSidecar 의 ready 를 본다 */
import { hasDom } from "../test/dom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const engine = { readyAt: 300, t0: 0, calls: 0 };
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string) => {
    if (cmd === "sidecar_status") { engine.calls++; return Date.now() - engine.t0 >= engine.readyAt ? "ready" : "starting"; }
    return undefined;
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

if (hasDom) (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
const { useSidecar } = await import("./useSidecar");
const { resetEngineRestarts } = await import("../lib/engine-restarts");

let unmount: (() => void) | null = null;
let seen: { status: string; at: number } | null = null;
async function mount() {
  function Probe() {
    const { status } = useSidecar();
    if (status === "ready" && !seen) seen = { status, at: Date.now() - engine.t0 };
    return null;
  }
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(createElement(Probe)));
  unmount = () => act(() => root.unmount());
}
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  resetEngineRestarts();
  seen = null;
  engine.t0 = Date.now();
  engine.calls = 0;
});
afterEach(() => { unmount?.(); unmount = null; vi.useRealTimers(); });

describe.skipIf(!hasDom)("57차: 엔진이 켜지면 바로 준비", () => {
  it("0.3초에 켜진 엔진을 0.5초 안에 준비로 본다 (예전: 3초 주기를 기다림)", async () => {
    await mount();
    for (let i = 0; i < 30 && !seen; i++) await tick(100);
    expect(seen, "준비를 보지 못했다").not.toBeNull();
    expect(seen!.at).toBeLessThanOrEqual(500);
  });

  it("준비된 뒤에는 3초 주기로 돌아간다 (0.2초마다 계속 묻지 않는다)", async () => {
    await mount();
    await tick(1000);
    const before = engine.calls;
    await tick(9000);
    expect(engine.calls - before).toBeLessThanOrEqual(4);
  });
});
