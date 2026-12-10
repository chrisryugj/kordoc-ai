/** 54차 리뷰 남은 것: 받은 공문 목록 파일이 깨져 새 목록으로 시작했어도 홈은 기한 공문 자리를 말없이 비웠다
 *  (홈만 보는 사람은 받은 공문이 사라진 것으로 봤다) → 접수함과 같은 안내·되살리기 길·안내 닫기를 홈에도 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const app = { openDocs: () => {}, startBatch: () => {}, startCreate: () => {}, go: () => {}, askAbout: () => {}, recent: [], uiMode: "full", ready: true, settings: null, toast: vi.fn() };
vi.mock("../../state/app", () => ({ useApp: () => app }));
vi.mock("../common/file-menu", () => ({ useFileMenu: () => ({ open: () => {} }) }));
vi.mock("./HomeIndex", () => ({ HomeIndex: () => null }));
vi.mock("./HomeSamples", () => ({ HomeSamples: () => null }));
vi.mock("./HomeTasks", () => ({ HomeTasks: () => null }));
vi.mock("./HomeAgent", () => ({ HomeAgent: () => null }));
const inbox = vi.hoisted(() => ({ current: { items: [] } as Record<string, unknown>, calls: [] as string[] }));
vi.mock("../../lib/rpc", () => ({
  rpc: async (m: string) => {
    inbox.calls.push(m);
    return m === "inbox_list" ? inbox.current : m === "recovery_list" ? { entries: [] } : m === "inbox_dismiss_broken" ? true : null;
  },
  errorText: String,
}));
const { HomeScreen } = await import("./HomeScreen");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; inbox.calls.length = 0; });

const render = async () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<HomeScreen active />));
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  return document.body.textContent ?? "";
};

describe.skipIf(!hasDom)("홈의 깨진 받은 공문 목록 안내", () => {
  it("기한 공문이 없어도 접수함과 같은 안내와 옮긴 파일을 보이고, 안내 닫기는 엔진에 알린 뒤 지운다", async () => {
    inbox.current = { items: [], broken: { file: "/가온/inbox.json.broken-1796872162753", at: "3번째 줄 5번째 칸 근처" } };
    const text = await render();
    expect(text).toContain("받은 공문 목록 파일이 깨져 새 목록으로 시작했습니다(3번째 줄 5번째 칸 근처).");
    expect(text).toMatch(/되살리려면 .*inbox\.json 으로 바꿔 .*앱을 다시 켜세요/);
    expect(text).toContain("/가온/inbox.json.broken-1796872162753");
    const close = [...document.querySelectorAll("button")].find((b) => b.textContent === "안내 닫기")!;
    await act(async () => { close.click(); });
    expect(inbox.calls).toContain("inbox_dismiss_broken");
    expect(document.body.textContent).not.toContain("목록 파일이 깨져");
  });

  it("기한 공문이 있으면 안내 아래에 그대로 보인다", async () => {
    const soon = new Date(Date.now() + 2 * 86_400_000);
    const due = `${soon.getFullYear()}-${String(soon.getMonth() + 1).padStart(2, "0")}-${String(soon.getDate()).padStart(2, "0")}`;
    inbox.current = {
      items: [{ id: "a", path: "/가온/공문.hwpx", name: "공문.hwpx", added_at: "", status: "todo", title: "자료 제출 요청", requests: [], due }],
      broken: { file: "/가온/inbox.json.broken-1", empty: true },
    };
    const text = await render();
    expect(text).toContain("받은 공문 목록 파일이 비어 있어 새 목록으로 시작했습니다. 되살릴 내용이 없으니 받은 공문을 다시 넣으세요.");
    expect(text).toContain("자료 제출 요청");
  });

  it("표지가 없으면 안내도 없다", async () => {
    inbox.current = { items: [] };
    expect(await render()).not.toContain("목록 파일이");
  });
});
