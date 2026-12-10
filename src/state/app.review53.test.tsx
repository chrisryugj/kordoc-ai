/** 53차 리뷰 W3: 폴더 지켜보기를 다시 거는 도중 엔진이 또 다시 켜지면, 화면이 그 신호를 버리고 다시 켜진 엔진의 목록으로 기억을 덮어
 *  지켜보기 목록을 잊었고(다음 다시 켜짐에 아무것도 안 걸림) 엔진이 죽어 못 건 곳을 멈춘 폴더로 셌다 */
import { hasDom } from "../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

type W = { id: string; dir: string; out_dir: string; format: string; processed: number; started_at: string };
const engine = { list: [] as W[], onStart: null as null | ((p: { dir: string }) => void), failDir: "" };
const rpc = vi.fn(async (method: string, params: Record<string, unknown>) => {
  if (method === "get_settings") return { org: { name: "가온시", person: "김가온" } };
  if (method === "watch_list") return engine.list.map((w) => ({ ...w }));
  if (method === "watch_start") {
    const p = params as { dir: string; out_dir: string; format: string; since?: string };
    if (p.dir === engine.failDir) {
      engine.failDir = "";
      throw new Error("Sidecar process closed");
    }
    // 엔진이 알려 주는 시각은 다시 건 시각(옛 엔진): 화면은 기억한 처음 시각을 지켜야 한다
    engine.list.push({ id: p.dir, dir: p.dir, out_dir: p.out_dir, format: p.format, processed: 0, started_at: "2026-12-10T09:00:00.000Z" });
    const hook = engine.onStart;
    engine.onStart = null;
    hook?.(p);
    return { id: p.dir };
  }
  return {};
});
vi.mock("../lib/rpc", () => ({
  rpc, errorText: (e: unknown) => String(e), isEngineDead: (e: unknown) => /Sidecar process closed/.test(String(e)),
  listenEvent: () => () => {}, onNotify: () => () => {},
}));
vi.mock("../lib/native", () => ({ notifySystem: vi.fn(async () => {}) }));
vi.mock("../hooks/useSidecar", () => ({ useSidecar: () => ({ status: "ready", errorMessage: "", restart: () => {} }) }));
const { AppProvider, useApp } = await import("./app");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; rpc.mockClear(); });

const T0 = "2026-12-10T01:00:00.000Z";
const flush = async () => { for (let i = 0; i < 20; i++) await act(async () => { await Promise.resolve(); }); };
const restarted = async () => { await act(async () => { window.dispatchEvent(new Event("kordoc:engine-restarted")); }); await flush(); };
const starts = () => rpc.mock.calls.filter(([m]) => m === "watch_start").map(([, p]) => p as { dir: string; since?: string });

describe.skipIf(!hasDom)("엔진이 다시 켜질 때 폴더 지켜보기 다시 걸기", () => {
  it("다시 거는 도중 또 다시 켜지면 한 번 더 돌아 모두 걸고, 기억(처음 건 시각 포함)을 지킨다", async () => {
    window.matchMedia = (() => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
    const toast = vi.fn();
    let note: ((l: Array<{ dir: string; out_dir: string; format: string; started_at?: string }>) => void) | null = null;
    const Grab = () => { note = useApp().noteWatches; return null; };
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<AppProvider toast={toast}><Grab /></AppProvider>));
    await flush();
    // 화면이 기억한 두 곳 (처음 건 시각 T0)
    act(() => note!([{ dir: "/가", out_dir: "/가/결과", format: "md", started_at: T0 }, { dir: "/나", out_dir: "/나/결과", format: "md", started_at: T0 }]));

    // 엔진이 다시 켜짐: "/가" 를 건 직후 엔진이 또 죽었다 다시 켜지고, 그 사이 보낸 "/나" 는 엔진이 죽어 실패한다
    engine.list = [];
    engine.onStart = () => { engine.list = []; engine.failDir = "/나"; window.dispatchEvent(new Event("kordoc:engine-restarted")); };
    await restarted();
    // 세 번째 엔진에 두 곳 모두 다시 걸었다
    expect(engine.list.map((w) => w.dir).sort()).toEqual(["/가", "/나"]);
    expect(toast).toHaveBeenLastCalledWith("문서 엔진이 다시 켜져 폴더 지켜보기 2곳을 다시 시작했습니다.", "info");
    expect(toast.mock.calls.some(([m]) => /멈췄습니다/.test(m))).toBe(false);

    // 또 다시 켜져도 기억한 두 곳을 처음 건 시각 그대로 다시 건다
    engine.list = [];
    rpc.mockClear();
    await restarted();
    expect(starts().map((p) => [p.dir, p.since]).sort()).toEqual([["/가", T0], ["/나", T0]]);
  });

  it("걸지 못한 곳(폴더 없음)만 기억에서 빼고, 처음 건 시각은 엔진이 알려 준 값이 아니라 기억한 값 그대로", async () => {
    window.matchMedia = (() => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
    const toast = vi.fn();
    let note: ((l: Array<{ dir: string; out_dir: string; format: string; started_at?: string }>) => void) | null = null;
    const Grab = () => { note = useApp().noteWatches; return null; };
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<AppProvider toast={toast}><Grab /></AppProvider>));
    await flush();
    act(() => note!([{ dir: "/가", out_dir: "/가/결과", format: "md", started_at: T0 }, { dir: "/없음", out_dir: "/없음/결과", format: "md", started_at: T0 }]));
    engine.list = [];
    const real = rpc.getMockImplementation()!;
    rpc.mockImplementation(async (m: string, p: Record<string, unknown>) => {
      if (m === "watch_start" && (p as { dir: string }).dir === "/없음") throw new Error("지켜볼 폴더를 찾을 수 없습니다. 폴더를 다시 고르세요.");
      return real(m, p);
    });
    await restarted();
    expect(toast).toHaveBeenLastCalledWith("문서 엔진이 다시 켜지면서 폴더 지켜보기 1곳이 멈췄습니다. 여러 파일 화면의 폴더 지켜보기에서 다시 시작하세요.", "error");
    engine.list = [];
    rpc.mockClear();
    await restarted();
    expect(starts().map((p) => [p.dir, p.since])).toEqual([["/가", T0]]);
    rpc.mockImplementation(real);
  });
});
