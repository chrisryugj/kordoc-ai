/** 60차 리뷰 L10: 화면 크기를 200%로 키울 수 없었다. 단계가 150%까지였고, 그마저 키운 뒤 CSS 폭 960·높이 560 안에 들어가는 단계까지만 걸어
 *  1280×800 창은 125%, 1920×1080 창도 150%에서 멈췄다(넘으면 오른쪽이 잘리고 가로 스크롤이 없어서).
 *  → 단계를 200%까지 두고, 본창은 창 크기로 막지 않는다(작아지면 앱 전체를 스크롤: app.css). 문서 카드 창은 그대로 카드 폭에 맞는 단계까지 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const win = vi.hoisted(() => ({ innerWidth: 1280, innerHeight: 800, addEventListener: () => {} }));
vi.stubGlobal("window", win);
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ setZoom: async () => {} }) }));
vi.mock("./rpc", () => ({ isTauri: true }));
const prefs = vi.hoisted(() => new Map<string, unknown>());
vi.mock("./recent", () => ({ readPref: (k: string, d: unknown) => (prefs.has(k) ? prefs.get(k) : d), writePref: (k: string, v: unknown) => prefs.set(k, v) }));

const fresh = async () => { vi.resetModules(); return import("./zoom"); };
beforeEach(() => { prefs.clear(); win.innerWidth = 1280; win.innerHeight = 800; });

describe("화면 크기 200%", () => {
  it("단계는 200%까지 (175% 포함)", async () => {
    const z = await fresh();
    expect(Math.max(...z.ZOOM_STEPS)).toBe(2);
    expect(z.ZOOM_STEPS).toContain(1.75);
  });

  it("본창은 1280×800·1366×768 창에서도 200%까지 고른다 (작아진 화면은 스크롤로 본다)", async () => {
    const z = await fresh();
    expect(z.maxZoom()).toBe(2);
    expect(z.nextZoom(1.5, 1)).toBe(1.75);
    expect(z.nextZoom(1.75, 1)).toBe(2);
    expect(z.nextZoom(2, 1)).toBe(2);
    win.innerWidth = 1366; win.innerHeight = 768;
    await z.applyZoom(2);
    expect(z.currentZoom()).toBe(2);
  });

  it("문서 카드 창(최소 420×520)은 예전처럼 카드에 맞는 단계까지", async () => {
    const z = await fresh();
    win.innerWidth = 480; win.innerHeight = 640;
    prefs.set("kordoc-zoom", 2);
    await z.applyCardZoom();
    expect(z.appliedZoom()).toBe(1.1);
  });
});
