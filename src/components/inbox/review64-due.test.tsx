/** 64차 리뷰 M8: 기한이 쉬는 날이면 실제 처리 기한(앞 근무일)이 배지 말풍선(data-tip)에만 있었다.
 *  말풍선은 마우스를 올려야 보이고 키보드·화면 읽기로는 닿지 않는다 → 접수함 기한 칸과 홈 기한 공문 줄에 글로 보인다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const app = {
  ready: true, registerDrop: () => () => {}, dragTarget: null, setBadge: () => {}, toast: vi.fn(), ai: { configured: true },
  startCreate: () => {}, openDocs: () => {}, startBatch: () => {}, go: () => {}, askAbout: () => {}, recent: [], uiMode: "full", settings: null,
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
const listed = vi.hoisted(() => ({ current: { items: [] as unknown[], holidays: [] as unknown[] } }));
vi.mock("../../lib/rpc", () => ({
  rpc: vi.fn(async (m: string) => (m === "inbox_list" ? listed.current : m === "recovery_list" ? { entries: [] } : {})),
  errorText: (e: unknown) => String(e), isAbort: () => false,
}));
vi.mock("../../lib/native", () => ({ pickFiles: vi.fn(async () => []) }));
vi.mock("../../lib/quit", () => ({ markWork: () => () => {} }));
vi.mock("../common/file-menu", () => ({ useFileMenu: () => ({ open: () => {} }) }));
vi.mock("../workbench/tools/LawResults", () => ({ LawResults: () => null }));
vi.mock("../ui/ConfirmRemove", () => ({ ConfirmRemove: () => null }));
vi.mock("../home/HomeIndex", () => ({ HomeIndex: () => null }));
vi.mock("../home/HomeSamples", () => ({ HomeSamples: () => null }));
vi.mock("../home/HomeTasks", () => ({ HomeTasks: () => null }));
vi.mock("../home/HomeAgent", () => ({ HomeAgent: () => null }));
const { dueShift, offDaysOf } = await import("./dday");
const { InboxScreen } = await import("./InboxScreen");
const { HomeScreen } = await import("../home/HomeScreen");

const XMAS = [{ date: "2026-12-25", name: "기독탄신일" }];
const letter = (id: string, due: string) => ({ id, path: `/가온/${id}.hwpx`, name: `${id}.hwpx`, added_at: "", status: "todo", title: id, sender: "가온도", requests: [{ text: "자료 제출", due }], due });

describe("처리 기한 글", () => {
  it("쉬는 날 기한이면 까닭과 앞 근무일, 근무일 기한·지난 기한이면 없음", () => {
    const off = offDaysOf(XMAS);
    expect(dueShift("2026-12-25", "2026-12-21", off)).toBe("공휴일(기독탄신일)이라 12. 24.(목)까지 처리");
    expect(dueShift("2026-12-27", "2026-12-21", off)).toBe("주말이라 12. 24.(목)까지 처리");
    expect(dueShift("2026-12-23", "2026-12-21", off)).toBeUndefined();
    expect(dueShift("2026-12-25", "2026-12-28", off)).toBeUndefined();
  });
});

let root: Root | null = null;
// 오늘은 월요일 2026-12-21, 기한은 성탄절(금) → 앞 근무일 12. 24.(목)
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(2026, 11, 21, 10)); });
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; vi.useRealTimers(); });
const render = async (el: React.ReactElement) => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(el));
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
};
/** 말풍선(data-tip)을 뺀 보이는 글 */
const visible = (sel: string) => [...document.querySelectorAll(sel)].map((e) => (e as HTMLElement).textContent ?? "").join(" | ");

describe.skipIf(!hasDom)("쉬는 날 기한 공문", () => {
  it("접수함 기한 칸에 실제 처리 기한을 글로 보인다", async () => {
    listed.current = { items: [letter("성탄절 기한", "2026-12-25")], holidays: XMAS };
    await render(<InboxScreen active />);
    expect(visible("tr.kd-inbox-row td:first-child")).toContain("12. 24.(목)까지 처리");
  });

  it("홈 기한 공문 줄에도 글로 보인다", async () => {
    listed.current = { items: [letter("성탄절 기한", "2026-12-25")], holidays: XMAS };
    await render(<HomeScreen active />);
    expect(visible('[aria-labelledby="due-t"] .kd-row')).toContain("12. 24.(목)까지 처리");
  });
});
