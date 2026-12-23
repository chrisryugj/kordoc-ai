/** 97차 k29: 문서에 묻기의 답이 문서의 일부만 읽고 나온 것이면(ai_chat partial) 답 아래에 그렇게 알린다.
 *  알림이 없어 "문서에서 찾지 못했습니다" 가 문서 전체에 없다는 말로 읽혔다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

type Done = (v: { answer: string; citations: []; redacted: number; partial?: boolean }) => void;
const calls: Done[] = [];
vi.mock("../../lib/rpc", () => ({
  errorText: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  isAbort: () => false,
  rpc: () => new Promise((done) => { calls.push(done as Done); }),
}));
const { useChat } = await import("../../hooks/useChat");
const { ChatThread } = await import("./ChatThread");

// jsdom 에는 scrollIntoView 가 없다 (대화 끝으로 내리기)
if (hasDom) Element.prototype.scrollIntoView = () => {};

const PATHS = ["/가온/편람.hwpx"];
let chat: ReturnType<typeof useChat>;
function Harness() {
  chat = useChat(PATHS);
  return <ChatThread items={chat.items} onCite={() => {}} />;
}

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; calls.length = 0; });
const ask = async (partial?: boolean) => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<Harness />));
  await act(async () => { void chat.send("담당 부서의 전화번호는?"); });
  await act(async () => { calls[0]({ answer: "문서에서 찾지 못했습니다.", citations: [], redacted: 0, ...(partial ? { partial } : {}) }); });
};

describe.skipIf(!hasDom)("문서에 묻기: 일부만 읽은 답", () => {
  it("일부만 읽고 답했으면 답 아래에 알린다", async () => {
    await ask(true);
    expect(document.body.textContent).toContain("문서가 길어 질문과 가까운 부분만 읽고 답했습니다");
  });

  it("문서 전체를 읽은 답에는 알림이 없다", async () => {
    await ask();
    expect(document.body.textContent).toContain("문서에서 찾지 못했습니다.");
    expect(document.body.textContent).not.toContain("가까운 부분만 읽고");
  });
});
