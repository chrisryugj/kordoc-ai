/** 97차 2회: 빼기 뒤 초점 옮기기가 "줄 수가 줄었나"만 보았다. 빼기를 받지 않은 때(다른 창이 그 대화의 일을 하는 중)
 *  적어 둔 자리가 지워지지 않고 남아, 나중에 다른 까닭으로 목록이 줄면(붙인 문서가 적은 다른 대화를 엶) 보던 곳의 초점을
 *  입력창의 빼기 단추가 가져갔다. 목록이 꼭 그 항목만 빠진 꼴이 됐을 때만 옮긴다 */
import { hasDom, focusName } from "../../test/dom";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../state/app", () => ({ useApp: () => ({ ai: { configured: true, provider: "openai", is_cloud: false }, registerDrop: () => () => {}, dragTarget: null, toast: vi.fn(), openSettings: vi.fn() }) }));
vi.mock("./file-menu", () => ({ useFileMenu: () => ({ open: () => {} }) }));
const { AgentComposer } = await import("../agent/AgentComposer");
const { FileDrop } = await import("./FileDrop");

const A = ["/가온/가.hwpx", "/가온/나.hwpx", "/가온/다.hwpx"];
const B = ["/누리/회신.hwpx"];
/** 대화 A(문서 셋)는 다른 창이 일하는 중이라 빼기를 받지 않는다. "다른 대화 열기"는 문서가 하나 붙은 대화 B 를 연다 */
function Chats() {
  const [paths, setPaths] = useState(A);
  return (
    <>
      <button type="button" onClick={() => setPaths(B)}>다른 대화 열기</button>
      <AgentComposer paths={paths} onPaths={(p) => { if (paths !== A) setPaths(p); }} onSend={() => {}} onStop={() => {}} busy={false} />
    </>
  );
}
function Drop() {
  const [files, setFiles] = useState(A);
  const [locked, setLocked] = useState(true);
  return (
    <>
      <button type="button" onClick={() => { setLocked(false); setFiles(B); }}>다른 묶음 넣기</button>
      <FileDrop drop="t" multiple files={files} title="문서를 넣으세요" onAdd={() => {}} onRemove={(p) => { if (!locked) setFiles((f) => f.filter((x) => x !== p)); }} />
    </>
  );
}

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });
const show = async (el: React.ReactNode) => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(el));
};
const press = async (pick: (b: HTMLButtonElement) => boolean) => {
  const b = [...document.querySelectorAll("button")].find(pick)!;
  b.focus();
  await act(async () => b.click());
};
const labeled = (name: string) => (b: HTMLButtonElement) => b.getAttribute("aria-label") === name;
const texted = (text: string) => (b: HTMLButtonElement) => b.textContent === text;

describe.skipIf(!hasDom)("받지 않은 빼기 뒤", () => {
  it("AI 입력창: 다른 대화를 열어 붙인 파일이 줄어도 초점은 누른 곳에 남는다", async () => {
    await show(<Chats />);
    await press(labeled("나.hwpx 빼기"));
    expect(focusName()).toBe("나.hwpx 빼기");
    await press(texted("다른 대화 열기"));
    expect(document.querySelectorAll(".kd-ask-file").length).toBe(1);
    expect(focusName()).toBe("다른 대화 열기");
  });

  it("파일 넣는 칸: 받지 않은 빼기 뒤 목록이 바뀌어도 초점을 가져가지 않는다", async () => {
    await show(<Drop />);
    await press(labeled("나.hwpx 빼기"));
    await press(texted("다른 묶음 넣기"));
    expect(focusName()).toBe("다른 묶음 넣기");
  });

  it("받은 빼기는 그대로 옮긴다: 그 자리에 온 칩 → 다 빼면 입력 칸", async () => {
    await show(<Chats />);
    await press(texted("다른 대화 열기"));
    await press(labeled("회신.hwpx 빼기"));
    expect(focusName()).toBe("AI에게 맡길 일");
  });
});
