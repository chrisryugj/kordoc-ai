/** 97차 접근성: 붙인 파일 칩(AI 입력창: 홈·AI 대화·문서 카드)과 파일 넣는 칸(새로 쓰기)의 빼기를 키보드로 누르면
 *  누른 단추가 줄과 함께 사라져 초점이 본문(body)으로 빠졌다. 여러 파일·순서 목록처럼 그 자리에 온 줄(마지막이면 앞 줄)의 빼기로,
 *  다 뺐으면 입력 칸·파일 고르기로 옮긴다 */
import { hasDom, focusName } from "../../test/dom";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../state/app", () => ({ useApp: () => ({ ai: { configured: true, provider: "openai", is_cloud: false }, registerDrop: () => () => {}, dragTarget: null, toast: vi.fn(), openSettings: vi.fn() }) }));
vi.mock("./file-menu", () => ({ useFileMenu: () => ({ open: () => {} }) }));
const { FileDrop } = await import("./FileDrop");
const { AgentComposer } = await import("../agent/AgentComposer");

const FILES = ["/가온/가.hwpx", "/가온/나.hwpx", "/가온/다.hwpx"];
function Drop() {
  const [files, setFiles] = useState(FILES);
  return <FileDrop drop="t" multiple files={files} title="문서를 넣으세요" onAdd={() => {}} onRemove={(p) => setFiles((f) => f.filter((x) => x !== p))} />;
}
/** refuse: 붙인 문서를 바꾸지 못하는 때 (다른 창이 이 대화의 일을 하는 중) */
function Composer({ refuse = false }: { refuse?: boolean }) {
  const [paths, setPaths] = useState(FILES);
  return (
    <>
      <AgentComposer paths={paths} onPaths={(p) => { if (!refuse || p.length > paths.length) setPaths(p); }} onSend={() => {}} onStop={() => {}} busy={false} />
      <button type="button" onClick={() => setPaths((p) => [...p, "/가온/라.hwpx"])}>밖에서 더하기</button>
    </>
  );
}

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });
const show = async (el: React.ReactNode) => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(el));
};
const remove = async (name: string) => {
  const b = document.querySelector<HTMLButtonElement>(`button[aria-label="${name} 빼기"]`)!;
  b.focus();
  await act(async () => b.click());
};

describe.skipIf(!hasDom)("빼기 뒤 초점", () => {
  it("파일 넣는 칸: 그 자리에 온 줄 → 마지막이면 앞 줄 → 다 빼면 파일 고르기", async () => {
    await show(<Drop />);
    await remove("나.hwpx");
    expect(focusName()).toBe("다.hwpx 빼기");
    await remove("다.hwpx");
    expect(focusName()).toBe("가.hwpx 빼기");
    await remove("가.hwpx");
    expect(focusName()).toBe("파일 고르기");
  });

  it("AI 입력창의 붙인 파일: 그 자리에 온 칩 → 마지막이면 앞 칩 → 다 빼면 입력 칸", async () => {
    await show(<Composer />);
    await remove("가.hwpx");
    expect(focusName()).toBe("나.hwpx 빼기");
    await remove("다.hwpx");
    expect(focusName()).toBe("나.hwpx 빼기");
    await remove("나.hwpx");
    expect(focusName()).toBe("AI에게 맡길 일");
  });

  it("빼기를 받지 않았으면(다른 창이 일하는 중) 뒤에 파일이 늘 때 초점을 옮기지 않는다", async () => {
    await show(<Composer refuse />);
    await remove("가.hwpx");
    expect(focusName()).toBe("가.hwpx 빼기");
    const add = [...document.querySelectorAll("button")].find((b) => b.textContent === "밖에서 더하기")!;
    add.focus();
    await act(async () => add.click());
    expect(focusName()).toBe("밖에서 더하기");
  });
});
