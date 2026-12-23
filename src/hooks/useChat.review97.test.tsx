/** 97차: 문서에 묻기(문서 화면의 "이 문서에 묻기", 문서에 묻기·글 다듬기 화면)의 답을 받는 중에 완전 종료를 누르면 묻지 않고 꺼졌다.
 *  요약·다듬기(useTask)는 도는 동안 이름을 장부(lib/quit markWork)에 적어 공용 물음이 묻는데, useChat 은 적지 않았다 */
import { hasDom } from "../test/dom";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const calls: Array<{ done: (v: { answer: string; citations: [] }) => void; signal?: AbortSignal }> = [];
vi.mock("../lib/rpc", () => ({
  errorText: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  isAbort: (e: unknown) => e instanceof Error && e.name === "AbortError",
  rpc: (_m: string, _p: unknown, o: { signal?: AbortSignal } = {}) => new Promise((done, no) => {
    calls.push({ done, signal: o.signal });
    o.signal?.addEventListener("abort", () => no(Object.assign(new Error("취소했습니다"), { name: "AbortError" })));
  }),
}));
const { useChat } = await import("./useChat");
const { runningWork } = await import("../lib/quit");

let chat: ReturnType<typeof useChat>;
const PATHS = ["/가온/계획.hwpx"];
function Harness() {
  chat = useChat(PATHS);
  useEffect(() => { void chat.send("예산은 얼마인가요?"); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; calls.length = 0; });
const show = async () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<Harness />));
};

describe.skipIf(!hasDom)("97차: 문서에 묻기 답을 받는 동안", () => {
  it("끄기 전 물음 장부에 이름이 있고, 답이 오면 지운다", async () => {
    await show();
    expect(calls.length).toBe(1);
    expect(runningWork()).toEqual(["문서에 묻기"]);
    await act(async () => { calls[0].done({ answer: "3억 원입니다 [1]", citations: [] }); });
    expect(runningWork()).toEqual([]);
    expect(chat.items.at(-1)?.content).toBe("3억 원입니다 [1]");
  });

  it("멈추거나 대화를 지워도 장부에 남지 않는다", async () => {
    await show();
    await act(async () => { chat.stop(); });
    expect(runningWork()).toEqual([]);
    await act(async () => { void chat.send("담당 부서는?"); });
    expect(runningWork()).toEqual(["문서에 묻기"]);
    await act(async () => { chat.reset(); });
    expect(runningWork()).toEqual([]);
  });
});
