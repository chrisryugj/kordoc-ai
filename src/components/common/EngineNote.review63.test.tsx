/** 63차 리뷰 M15: 엔진이 끝내 못 켜지면 홈·접수함은 "켜는 중"만 보였다(왼쪽 메뉴는 "멈춤", 까닭·할 일은 설정 화면에만).
 *  홈 맨 위·접수함에도 설정 화면과 같은 까닭과 다시 켜기를 보인다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const restart = vi.fn();
const app = {
  ready: false, engine: { status: "error", error: "문서 엔진을 시작하지 못했습니다. 앱을 다시 설치하세요.", restart },
  registerDrop: () => () => {}, dragTarget: null, setBadge: () => {}, toast: vi.fn(), ai: { configured: false },
  startCreate: () => {}, openDocs: () => {}, startBatch: () => {}, go: () => {}, askAbout: () => {}, recent: [], uiMode: "easy",
  settings: null,
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
vi.mock("../../lib/rpc", () => ({ rpc: vi.fn(async () => { throw new Error("엔진 없음"); }), errorText: (e: unknown) => String(e), isAbort: () => false }));
vi.mock("../../lib/native", () => ({ pickFiles: vi.fn(async () => []) }));
vi.mock("../../lib/quit", () => ({ markWork: () => () => {} }));
vi.mock("../common/file-menu", () => ({ useFileMenu: () => ({ open: () => {} }) }));
vi.mock("../workbench/tools/LawResults", () => ({ LawResults: () => null }));
vi.mock("../home/HomeAgent", () => ({ HomeAgent: () => null }));
vi.mock("../home/HomeTasks", () => ({ HomeTasks: () => null }));
vi.mock("../home/HomeIndex", () => ({ HomeIndex: () => null }));
vi.mock("../agent/VersionsDialog", () => ({ VersionsDialog: () => null }));

const { InboxScreen } = await import("../inbox/InboxScreen");
const { HomeScreen } = await import("../home/HomeScreen");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });
const render = async (el: React.ReactElement) => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(el));
  return document.body.textContent ?? "";
};

describe.skipIf(!hasDom)("엔진을 끝내 못 켰을 때 홈·접수함", () => {
  it.each([["접수함", () => <InboxScreen active />], ["홈", () => <HomeScreen active />]])("%s: 까닭과 다시 켜기를 보이고 \"켜는 중\"이라 하지 않는다", async (_n, el) => {
    const text = await render(el());
    expect(text).toContain("문서 엔진을 시작하지 못했습니다");
    expect(text).not.toContain("켜는 중");
    const btn = [...document.querySelectorAll("button")].find((b) => b.textContent === "다시 켜기")!;
    act(() => btn.click());
    expect(restart).toHaveBeenCalled();
    restart.mockClear();
  });

  it("켜는 중이면 한 줄만", async () => {
    // 처음 켜는 중은 오류 글이 비어 있다 (64차: 오류 글이 남은 켜는 중은 스스로 다시 켜는 중이라 멈춤 안내를 그대로 둔다)
    app.engine = { ...app.engine, status: "starting", error: "" };
    const text = await render(<InboxScreen active />);
    expect(text).toContain("문서 엔진을 켜는 중입니다.");
    expect(text).not.toContain("다시 켜기");
  });
});
