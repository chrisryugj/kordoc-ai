/** 55차 리뷰 중간1: 엔진을 죽인 문서를 엔진이 건너뛰면(watch_start 의 skipped) 폴더 지켜보기를 다시 걸 때 알린다
 *  (창을 닫고 알림 영역에서 도는 기능이라 시스템 알림까지) */
import { hasDom } from "../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const rpc = vi.fn(async (method: string, params: Record<string, unknown>) => {
  if (method === "get_settings") return { org: { name: "가온시", person: "김가온" } };
  if (method === "watch_list") return [];
  if (method === "watch_start") return { id: "w1", skipped: [`${(params as { dir: string }).dir}/2026/깨진 공문.hwp`] };
  return {};
});
const notifySystem = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../lib/rpc", () => ({
  rpc, errorText: (e: unknown) => String(e), isEngineDead: () => false,
  listenEvent: () => () => {}, onNotify: () => () => {},
}));
vi.mock("../lib/native", () => ({ notifySystem }));
vi.mock("../hooks/useSidecar", () => ({ useSidecar: () => ({ status: "ready", errorMessage: "", restart: () => {} }) }));
const { AppProvider, useApp } = await import("./app");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });
const flush = async () => { for (let i = 0; i < 20; i++) await act(async () => { await Promise.resolve(); }); };

describe.skipIf(!hasDom)("55차: 엔진을 죽인 문서를 건너뛴 다시 걸기", () => {
  it("건너뛴 문서 이름과 할 일을 창 안 알림과 시스템 알림으로 알린다", async () => {
    window.matchMedia = (() => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
    const toast = vi.fn();
    let note: ((l: Array<{ dir: string; out_dir: string; format: string; started_at?: string }>) => void) | null = null;
    const Grab = () => { note = useApp().noteWatches; return null; };
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<AppProvider toast={toast}><Grab /></AppProvider>));
    await flush();
    act(() => note!([{ dir: "/받은 공문", out_dir: "/받은 공문/결과", format: "md", started_at: "2026-12-10T01:00:00.000Z" }]));
    await act(async () => { window.dispatchEvent(new Event("kordoc:engine-restarted")); });
    await flush();
    const msg = "깨진 공문.hwp 문서를 바꾸는 동안 문서 엔진이 두 번 멈춰 이 문서는 건너뛰었습니다. 한글에서 열어 다시 저장하면 다시 바꿔 봅니다.";
    expect(toast).toHaveBeenCalledWith("문서 엔진이 다시 켜져 폴더 지켜보기 1곳을 다시 시작했습니다.", "info");
    expect(toast).toHaveBeenCalledWith(msg, "error");
    expect(notifySystem).toHaveBeenCalledWith("KorDoc AI: 폴더 지켜보기가 문서를 건너뛰었습니다", msg);
  });
});
