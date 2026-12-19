/** 66차: 홈 최근 문서 줄을 Delete(맥은 지우기 키)로 목록에서 빼고, 그 자리에 온 줄로 초점을 옮긴다 */
import { hasDom } from "../../test/dom";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const doc = (n: number) => ({ path: `/가온/문서${n}.hwpx`, name: `문서${n}.hwpx`, format: "hwpx", at: Date.now() });
const app = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("../../state/app", () => ({ useApp: () => app.current }));
vi.mock("../common/file-menu", () => ({ useFileMenu: () => ({ open: () => {} }) }));
vi.mock("./HomeIndex", () => ({ HomeIndex: () => null }));
vi.mock("./HomeSamples", () => ({ HomeSamples: () => null }));
vi.mock("./HomeTasks", () => ({ HomeTasks: () => null }));
vi.mock("./HomeAgent", () => ({ HomeAgent: () => null }));
vi.mock("../../lib/rpc", () => ({ rpc: async (m: string) => (m === "inbox_list" ? { items: [] } : m === "recovery_list" ? { entries: [] } : null), errorText: String }));
const { HomeScreen } = await import("./HomeScreen");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

function Host() {
  const [recent, setRecent] = useState([doc(1), doc(2), doc(3)]);
  app.current = { openDocs: () => {}, startBatch: () => {}, startCreate: () => {}, go: () => {}, askAbout: () => {}, recent, uiMode: "full", ready: true, settings: null, toast: vi.fn(),
    clearRecent: () => setRecent([]), removeRecent: (p: string) => setRecent((r) => r.filter((d) => d.path !== p)) };
  return <HomeScreen active />;
}

describe.skipIf(!hasDom)("최근 문서 줄 빼기", () => {
  it("Delete 로 빼고 그 자리에 온 줄로 초점, 마지막 줄을 빼면 앞 줄로", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<Host />));
    const rows = () => [...document.querySelectorAll<HTMLButtonElement>("#recent-t ~ * .kd-row, .kd-rows .kd-row")].filter((b) => b.textContent?.includes("문서"));
    expect(rows().map((b) => b.querySelector(".kd-row-title")?.textContent)).toEqual(["문서1.hwpx", "문서2.hwpx", "문서3.hwpx"]);
    rows()[1].focus();
    await act(async () => { rows()[1].dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true })); });
    expect(rows().map((b) => b.querySelector(".kd-row-title")?.textContent)).toEqual(["문서1.hwpx", "문서3.hwpx"]);
    expect(document.activeElement?.textContent).toContain("문서3.hwpx");
    await act(async () => { rows()[1].dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true })); });
    expect(document.activeElement?.textContent).toContain("문서1.hwpx");
    // 고침 키와 함께 누른 것은 빼지 않는다
    await act(async () => { rows()[0].dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", shiftKey: true, bubbles: true })); });
    expect(rows()).toHaveLength(1);
  });
});
