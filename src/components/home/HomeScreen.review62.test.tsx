/** 62차 리뷰: 홈 "기한이 다가온 공문"
 *  M2 기한 시각(14:00)이 홈에 남지 않았다 → "10. 23.(금) 14:00까지" */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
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
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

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
});
