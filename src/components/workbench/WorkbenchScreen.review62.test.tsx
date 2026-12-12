/** 62차 리뷰 M: 문서 화면의 빈 자리 "문서 열기" 단추를 키보드로 누르면, 문서가 열리며 단추가 사라져 초점이 body 로 빠지고
 *  다음 Tab 이 도구 칸 중간으로 갔다. 연 뒤 초점은 문서 제목으로, 화면 읽기 프로그램에는 연 문서를 알린다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

type Doc = { path: string; name: string; format: string };
const state = {
  docs: [] as Doc[],
  activePath: null as string | null,
  setActive: vi.fn(), closeDoc: vi.fn(), registerDrop: () => () => {}, dragTarget: null, setBadge: vi.fn(), startCreate: vi.fn(), startPdf: vi.fn(),
  openDocs: vi.fn(),
};
vi.mock("../../state/app", () => ({ useApp: () => state }));
vi.mock("./DocWorkspace", () => ({ DocWorkspace: () => null }));
vi.mock("./reply", () => ({ useReply: () => ({ aiOn: false, tip: "", start: vi.fn() }) }));
vi.mock("./docText", () => ({ useLooksReceived: () => false }));
vi.mock("../common/file-menu", () => ({ useFileMenu: () => ({ open: vi.fn() }) }));
vi.mock("../../lib/native", () => ({ pickFiles: async () => ["/가온시/신청서.hwpx"] }));
const { WorkbenchScreen } = await import("./WorkbenchScreen");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; state.docs = []; state.activePath = null; });

describe.skipIf(!hasDom)("62차 M 문서를 키보드로 연 뒤 초점", () => {
  it("빈 자리 \"문서 열기\"로 열면 초점이 문서 제목으로 가고 연 문서를 알린다", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    const render = () => root!.render(<WorkbenchScreen active />);
    state.openDocs.mockImplementation((paths: string[]) => {
      state.docs = paths.map((p) => ({ path: p, name: p.split("/").pop()!, format: "hwpx" }));
      state.activePath = paths[0];
      render();
    });
    await act(async () => render());
    const btn = [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("문서 열기"))!;
    act(() => btn.focus());
    await act(async () => { btn.click(); await new Promise((r) => setTimeout(r, 0)); });
    expect(state.openDocs).toHaveBeenCalledWith(["/가온시/신청서.hwpx"]);
    // 옛 코드: 단추가 사라져 초점이 body
    expect(document.activeElement?.tagName).toBe("H1");
    expect(document.activeElement?.textContent).toBe("신청서.hwpx");
    expect(document.querySelector('[aria-live="polite"]')?.textContent).toBe("신청서.hwpx 문서를 열었습니다.");
  });
});
