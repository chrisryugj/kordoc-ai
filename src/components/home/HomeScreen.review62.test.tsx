/** 62차 리뷰: 홈 "기한이 다가온 공문"
 *  M2 기한 시각(14:00)이 홈에 남지 않았다 → "10. 23.(금) 14:00까지" */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { todayIso } from "../inbox/dday";

const app = { openDocs: () => {}, startBatch: () => {}, startCreate: () => {}, go: () => {}, askAbout: () => {}, recent: [], uiMode: "full", ready: true, settings: null, toast: vi.fn() };
vi.mock("../../state/app", () => ({ useApp: () => app }));
vi.mock("../common/file-menu", () => ({ useFileMenu: () => ({ open: () => {} }) }));
vi.mock("./HomeIndex", () => ({ HomeIndex: () => null }));
vi.mock("./HomeSamples", () => ({ HomeSamples: () => null }));
vi.mock("./HomeTasks", () => ({ HomeTasks: () => null }));
vi.mock("./HomeAgent", () => ({ HomeAgent: () => null }));
const inbox = vi.hoisted(() => ({ current: { items: [] } as Record<string, unknown> }));
vi.mock("../../lib/rpc", () => ({
  rpc: async (m: string) => (m === "inbox_list" ? inbox.current : m === "recovery_list" ? { entries: [] } : null),
  errorText: String,
}));
const { HomeScreen } = await import("./HomeScreen");

let root: Root | null = null;
// 날짜는 수요일(2026-12-09)로 둔다: 기한이 가까운지는 근무일로 세어 요일에 따라 달라진다
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(2026, 11, 9, 10)); });
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; vi.useRealTimers(); });

const render = async () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<HomeScreen active />));
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  return document.body.textContent ?? "";
};
/** 오늘에서 n일 뒤 YYYY-MM-DD */
const day = (n: number) => todayIso(new Date(Date.now() + n * 86_400_000));
const letter = (id: string, due: string, extra: Record<string, unknown> = {}) =>
  ({ id, path: `/가온/${id}.hwpx`, name: `${id}.hwpx`, added_at: "", status: "todo", title: id, requests: [{ text: "자료 제출", due }], due, ...extra });

describe.skipIf(!hasDom)("홈의 기한 공문", () => {
  it("M2 요청에 적힌 기한 시각을 날짜 뒤에 보인다", async () => {
    const due = day(2);
    inbox.current = { items: [letter("회신 요청", due, { requests: [{ text: "회신", due, due_time: "14:00" }] })] };
    expect(await render()).toMatch(/\d+\. \d+\.\([월화수목금토일]\) 14:00까지/);
  });

  it("M3 몇 달 지난 공문이 있어도 오늘·앞으로 기한 공문을 먼저 보이고, 지난 것은 한 줄로 센다", async () => {
    inbox.current = {
      items: [
        letter("3월에 지난 공문", day(-280)), letter("4월에 지난 공문", day(-240)), letter("5월에 지난 공문", day(-200)),
        letter("오늘 기한 회신", day(0)), letter("내일 기한 제출", day(1)),
      ],
    };
    const text = await render();
    expect(text).toContain("오늘 기한 회신");
    expect(text).toContain("내일 기한 제출");
    expect(text).not.toContain("지난 공문");
    expect(text).toContain("기한 지남 3건");
  });

  it("M3 앞으로 기한 공문이 셋을 넘으면 \"외 n건\"", async () => {
    inbox.current = { items: [0, 1, 2, 3, 5].map((n) => letter(`공문${n}`, day(n))) };
    const text = await render();
    expect(text).toContain("공문2");
    expect(text).not.toContain("공문3");
    expect(text).toContain("외 2건 더 보기");
    expect(text).not.toContain("기한 지남");
  });

  it("지난 공문만 있어도 자리를 두고 몇 건인지 알린다", async () => {
    inbox.current = { items: [letter("지난 공문", day(-3))] };
    const text = await render();
    expect(text).toContain("기한 지남 1건");
    expect(text).not.toContain("지난 공문");
  });

  it("의심: 홈을 보는 동안 밖에서 넣은 공문(kordoc:inbox)을 바로 다시 읽는다", async () => {
    inbox.current = { items: [] };
    expect(await render()).not.toContain("기한이 다가온 공문");
    inbox.current = { items: [letter("우클릭으로 넣은 공문", day(1))] };
    await act(async () => { window.dispatchEvent(new Event("kordoc:inbox")); await new Promise((r) => setTimeout(r, 20)); });
    expect(document.body.textContent).toContain("우클릭으로 넣은 공문");
  });
});
