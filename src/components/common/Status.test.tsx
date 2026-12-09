/** 51차 리뷰 UI-2: 도구 일을 시작하면 시작 단추가 진행 표시로 바뀌며 초점이 본문으로 빠지고, 끝난 카드(SavedFile)는
 *  화면 읽기 자리가 아니라 다 됐다는 것을 읽어 주지 않았다. 진행 표시로, 끝나면 결과 카드로 초점이 가고 카드는 status 자리여야 한다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../state/app", () => ({ useApp: () => ({ toast: () => {} }) }));
vi.mock("./file-menu", () => ({ useFileMenu: () => ({ open: () => {} }) }));
vi.mock("../../lib/rpc", () => ({ rpc: async () => ({}), errorText: String, isAbort: () => false }));
const { ErrorLine, SavedFile, Working } = await import("./Status");
const { Button } = await import("../ui/Button");
const { useTask } = await import("../../hooks/useTask");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

/** 도구 꼴 그대로: 도는 동안 시작 단추 자리에 진행 표시, 끝나면 단추가 돌아오고 아래에 저장한 파일 카드 */
let finish: (path: string) => void = () => {};
let fail: (e: Error) => void = () => {};
function Tool() {
  const task = useTask<string>();
  return (
    <div>
      <input aria-label="쪽 범위" />
      {task.busy ? <Working label="저장하는 중" progress={task.progress} onCancel={task.cancel} />
        : <Button onClick={() => void task.run(() => new Promise<string>((ok, no) => { finish = ok; fail = no; }))}>저장</Button>}
      <ErrorLine message={task.error} />
      {task.result && <SavedFile path={task.result} />}
    </div>
  );
}
const byText = (t: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === t)!;

describe.skipIf(!hasDom)("일을 시작·끝낸 뒤 초점과 읽어 주기", () => {
  it("저장을 누르면 초점이 진행 표시로, 끝나면 저장한 파일 카드로 간다", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    act(() => root!.render(<Tool />));
    byText("저장").focus();
    await act(async () => byText("저장").click());
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.textContent).toContain("저장하는 중");
    await act(async () => finish("/가온시/결과/보고서.txt"));
    const card = document.activeElement!;
    expect(card.textContent).toContain("저장했습니다");
    expect(card.getAttribute("role")).toBe("status");
  });

  it("실패하면 초점이 오류 알림으로 간다", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    act(() => root!.render(<Tool />));
    byText("저장").focus();
    await act(async () => byText("저장").click());
    await act(async () => fail(new Error("폴더에 쓸 수 없습니다. 다른 폴더를 고르세요.")));
    expect(document.activeElement?.getAttribute("role")).toBe("alert");
    expect(document.activeElement?.textContent).toContain("폴더에 쓸 수 없습니다");
  });

  it("다른 칸에 둔 초점은 빼앗지 않는다", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    act(() => root!.render(<Tool />));
    await act(async () => byText("저장").click());
    const field = document.querySelector<HTMLInputElement>("input")!;
    field.focus();
    await act(async () => finish("/가온시/결과/보고서.txt"));
    expect(document.activeElement).toBe(field);
  });

  it("저장한 파일 카드는 화면 읽기 프로그램이 읽어 주는 status 자리다", () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    act(() => root!.render(<SavedFile path="/가온시/결과/보고서.txt" />));
    const card = document.querySelector("[role=status]");
    expect(card?.textContent).toContain("저장했습니다");
    expect(card?.textContent).toContain("보고서.txt");
  });
});
