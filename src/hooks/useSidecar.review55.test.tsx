/** 55차 리뷰 중간1: 엔진이 켜진 뒤(ready) 곧 다시 죽는 고리에서 화면이 엔진을 끝없이 다시 켰다(2분에 21번, 주석은 "세 번까지").
 *  상태 확인(useSidecar)이 ready 를 볼 때마다 셈을 0 으로 돌렸고, 죽은 엔진에 보낸 읽기 호출(lib/rpc)은 셈 없이 다시 켰다 */
import { hasDom } from "../test/dom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** 엔진: 켜면 ready, dieAfterReady 면 ready 를 한 번 보인 뒤 죽는다 */
const engine = { state: "dead" as "ready" | "dead", dieAfterReady: true, starts: [] as number[] };
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string) => {
    if (cmd === "sidecar_start") { engine.starts.push(Date.now()); engine.state = "ready"; return undefined; }
    if (cmd === "sidecar_status") {
      const now = engine.state;
      if (now === "ready" && engine.dieAfterReady) engine.state = "dead";
      return now === "ready" ? "ready" : { error: "프로세스 종료됨" };
    }
    if (cmd === "sidecar_call") {
      if (engine.state === "dead") throw new Error("문서 엔진이 멈췄습니다(프로세스 종료). 잠시 뒤 다시 시도하세요. 계속되면 앱을 다시 켜세요.");
      return [];
    }
    return undefined;
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

// rpc.ts 는 불러올 때 Tauri 창인지 본다
if (hasDom) (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
const { useSidecar } = await import("./useSidecar");
const { rpc } = await import("../lib/rpc");
const { resetEngineRestarts } = await import("../lib/engine-restarts");

let unmount: (() => void) | null = null;
async function mount() {
  function Probe() { useSidecar(); return null; }
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(createElement(Probe)));
  unmount = () => act(() => root.unmount());
}
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  resetEngineRestarts();
  Object.assign(engine, { state: "dead", dieAfterReady: true, starts: [] });
});
afterEach(() => { unmount?.(); unmount = null; vi.useRealTimers(); });

describe.skipIf(!hasDom)("55차: 엔진 다시 켜기 셈", () => {
  it("켜진 뒤 곧 죽는 고리에서 2분 동안 세 번까지만, 갈수록 늦게 다시 켠다", async () => {
    await mount();
    for (let i = 0; i < 40; i++) await tick(3000);
    expect(engine.starts.length, "ready 를 볼 때마다 셈이 0 이 되어 끝없이 다시 켠다").toBe(3);
    const gaps = engine.starts.slice(1).map((t, i) => t - engine.starts[i]);
    expect(gaps[0]).toBeGreaterThanOrEqual(10_000);
    expect(gaps[1]).toBeGreaterThanOrEqual(30_000);
  });

  it("죽은 엔진에 보낸 읽기 호출의 다시 켜기도 같은 셈으로 센다 (다시 건 폴더 지켜보기의 목록 읽기)", async () => {
    await mount();
    for (let i = 0; i < 60; i++) {
      const call = rpc("watch_list", {}).catch(() => null);
      await tick(2000);
      await call;
    }
    expect(engine.starts.length).toBeLessThanOrEqual(3);
  }, 60_000);

  it("ready 가 1분 넘게 이어진 뒤 멈추면 다시 처음부터 센다", async () => {
    engine.dieAfterReady = false;
    await mount();
    await tick(3000);
    expect(engine.starts.length).toBe(1);
    // 켜진 채로 70초 → 멈춤: 또 다시 켠다 (앞 셈이 남아 기다리게 하지 않는다)
    for (let round = 0; round < 3; round++) {
      await tick(70_000);
      engine.state = "dead";
      await tick(3000);
      expect(engine.starts.length).toBe(2 + round);
    }
  });
});
