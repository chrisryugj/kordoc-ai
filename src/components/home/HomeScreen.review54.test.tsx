/** 54차 리뷰 화면: 홈 효과 줄
 *  IMPACT-HOME "아낀 시간 약 H시간"이 기준 시간이 가정치라는 것을 밝히지 않았다 (문구 규칙)
 *  USAGE-UNITS "이번 달 처리 문서 N건"이 쪽·장·파일을 한데 더했다 (스캔 300쪽 하나 = 300건) */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const app = { openDocs: () => {}, startBatch: () => {}, startCreate: () => {}, go: () => {}, askAbout: () => {}, recent: [], uiMode: "full", ready: true, settings: null, settingsBroken: null };
vi.mock("../../state/app", () => ({ useApp: () => app }));
vi.mock("../common/file-menu", () => ({ useFileMenu: () => ({ open: () => {} }) }));
vi.mock("./HomeIndex", () => ({ HomeIndex: () => null }));
vi.mock("./HomeSamples", () => ({ HomeSamples: () => null }));
vi.mock("./HomeTasks", () => ({ HomeTasks: () => null }));
vi.mock("./HomeAgent", () => ({ HomeAgent: () => null }));
const report = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("../../lib/rpc", () => ({
  rpc: async (m: string) => (m === "usage_report" ? report.current : m === "recovery_list" ? { entries: [] } : m === "inbox_list" ? { items: [] } : {}),
  errorText: String,
}));
const { HomeScreen } = await import("./HomeScreen");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

const line = async () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<HomeScreen active />));
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  return document.querySelector(".kd-impact-line");
};

describe.skipIf(!hasDom)("홈 효과 줄", () => {
  it("아낀 시간이 가정치임을 밝히고, 바꾸는 곳을 안내한다", async () => {
    report.current = { range: "month", since: "2026-12-01", unit_counts: [{ unit: "건", count: 40 }], total_count: 40, total_saved_min: 1260, items: [] };
    const el = await line();
    expect(el?.textContent).toContain("아낀 시간 약 21시간(가정치)");
    expect(el?.getAttribute("data-tip")).toMatch(/가정.*기준 시간을/);
  });

  it("쪽은 건수에 더하지 않고 따로 적는다", async () => {
    report.current = { range: "month", since: "2026-12-01", unit_counts: [{ unit: "건", count: 1 }, { unit: "쪽", count: 300 }], total_count: 1, total_saved_min: 930, items: [] };
    const el = await line();
    expect(el?.textContent).toContain("이번 달 처리 1건 · 300쪽");
  });

  it("쪽만 처리한 달에도 줄을 보인다 (건수 0)", async () => {
    report.current = { range: "month", since: "2026-12-01", unit_counts: [{ unit: "쪽", count: 12 }], total_count: 0, total_saved_min: 36, items: [] };
    const el = await line();
    expect(el?.textContent).toContain("이번 달 처리 12쪽");
  });
});
