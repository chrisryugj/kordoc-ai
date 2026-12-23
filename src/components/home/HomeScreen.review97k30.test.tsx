/** 97차 k30: 홈의 "기한이 다가온 공문" 자리는 받은 공문 목록을 읽지 못하면(inbox_list 실패) 알림 없이 비었다.
 *  기한 공문이 없을 때도 자리가 없으므로, 홈만 보는 사람은 오늘 기한 공문이 없는 것으로 봤다(접수함은 오류와 "다시 읽기"를 보인다).
 *  → 읽지 못한 까닭과 다시 읽기를 보이고, 앞서 읽은 공문은 지우지 않는다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const app = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("../../state/app", () => ({ useApp: () => app.current }));
vi.mock("../common/file-menu", () => ({ useFileMenu: () => ({ open: () => {} }) }));
vi.mock("./HomeIndex", () => ({ HomeIndex: () => null }));
vi.mock("./HomeSamples", () => ({ HomeSamples: () => null }));
vi.mock("./HomeTasks", () => ({ HomeTasks: () => null }));
vi.mock("./HomeAgent", () => ({ HomeAgent: () => null }));
vi.mock("../inbox/useToday", () => ({ useToday: () => "2026-12-24" }));
const inbox = vi.hoisted(() => ({ fail: "", items: [] as unknown[] }));
vi.mock("../../lib/rpc", () => ({
  rpc: async (m: string) => {
    if (m === "inbox_list") { if (inbox.fail) throw new Error(inbox.fail); return { items: inbox.items }; }
    return m === "recovery_list" ? { entries: [] } : null;
  },
  errorText: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}));
const { HomeScreen } = await import("./HomeScreen");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; inbox.fail = ""; inbox.items = []; });

const letter = { id: "a", path: "/가온/받은공문/협조.hwpx", name: "협조.hwpx", added_at: "2026-12-01T00:00:00Z", status: "todo", sender: "가온도", title: "자료 제출 협조", requests: [], due: "2026-12-24" };
const mount = async () => {
  app.current = { openDocs: () => {}, startBatch: () => {}, startCreate: () => {}, go: () => {}, askAbout: () => {}, recent: [], uiMode: "full", ready: true, settings: null, toast: vi.fn(), clearRecent: () => {}, removeRecent: () => {} };
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<HomeScreen active />));
};
const retry = () => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("다시 읽기"));

describe.skipIf(!hasDom)("홈의 기한 공문 자리: 목록 읽기 실패", () => {
  it("읽지 못하면 까닭과 다시 읽기를 보인다", async () => {
    inbox.fail = "inbox.json 파일을 읽을 권한이 없습니다.";
    await mount();
    expect(document.body.textContent).toContain("받은 공문 목록을 읽지 못해 기한이 다가온 공문을 보이지 못했습니다");
    expect(document.body.textContent).toContain("inbox.json 파일을 읽을 권한이 없습니다.");
    expect(retry()).toBeTruthy();
  });

  it("다시 읽기가 되면 알림이 사라지고 기한 공문이 보인다", async () => {
    inbox.fail = "엔진이 멈췄습니다";
    await mount();
    inbox.fail = "";
    inbox.items = [letter];
    await act(async () => { retry()!.click(); });
    expect(document.body.textContent).not.toContain("읽지 못해");
    expect(document.body.textContent).toContain("자료 제출 협조");
  });

  it("다시 읽기가 실패해도 앞서 읽은 공문은 그대로 둔다", async () => {
    inbox.items = [letter];
    await mount();
    expect(document.body.textContent).toContain("자료 제출 협조");
    inbox.fail = "엔진이 멈췄습니다";
    await act(async () => { window.dispatchEvent(new Event("kordoc:inbox")); });
    expect(document.body.textContent).toContain("자료 제출 협조");
    expect(retry()).toBeTruthy();
  });

  it("읽기가 되면 알림은 없다", async () => {
    await mount();
    expect(retry()).toBeUndefined();
  });
});
