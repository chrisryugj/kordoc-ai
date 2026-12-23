/** 97차 2회 검증: 문서에 묻기가 끄기 전 물음 장부(lib/quit)에 적은 이름이 실패·두 대화 동시·대화 지우기 뒤 곧바로 다시 묻기·
 *  개발 모드(StrictMode) 두 번 효과에서도 남거나 일찍 지워지지 않는다 */
import { hasDom } from "../test/dom";
import { act, StrictMode, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

type Call = { done: (v: { answer: string; citations: [] }) => void; fail: (e: Error) => void };
const calls: Call[] = [];
vi.mock("../lib/rpc", () => ({
  errorText: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  isAbort: (e: unknown) => e instanceof Error && e.name === "AbortError",
  rpc: (_m: string, _p: unknown, o: { signal?: AbortSignal } = {}) => new Promise((done, fail) => {
    calls.push({ done, fail });
    // 실제 rpc 처럼 끊으면 바로 끝나지 않고 다음 차례에 끝난다 (늦게 오는 끝 처리)
    o.signal?.addEventListener("abort", () => setTimeout(() => fail(Object.assign(new Error("취소했습니다"), { name: "AbortError" })), 0));
  }),
}));
const { useChat } = await import("./useChat");
const { runningWork } = await import("../lib/quit");

const chats: Array<ReturnType<typeof useChat>> = [];
const PATHS = ["/가온/계획.hwpx"];
function Harness({ at, ask }: { at: number; ask?: string }) {
  chats[at] = useChat(PATHS);
  useEffect(() => { if (ask) void chats[at].send(ask); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; calls.length = 0; chats.length = 0; });
const show = async (el: React.ReactNode) => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(el));
};
const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });

describe.skipIf(!hasDom)("문서에 묻기의 장부 이름", () => {
  it("답을 받지 못해도(오류) 지운다", async () => {
    await show(<Harness at={0} ask="예산은?" />);
    expect(runningWork()).toEqual(["문서에 묻기"]);
    await act(async () => { calls[0].fail(new Error("AI 서버에 연결하지 못했습니다")); });
    expect(runningWork()).toEqual([]);
    expect(chats[0].items.at(-1)?.error).toBe("AI 서버에 연결하지 못했습니다");
  });

  it("두 대화가 함께 돌면 둘 다 끝날 때까지 남는다", async () => {
    await show(<><Harness at={0} ask="예산은?" /><Harness at={1} ask="기한은?" /></>);
    expect(calls.length).toBe(2);
    await act(async () => { calls[0].done({ answer: "3억 원", citations: [] }); });
    expect(runningWork()).toEqual(["문서에 묻기"]);
    await act(async () => { calls[1].done({ answer: "10월 5일", citations: [] }); });
    expect(runningWork()).toEqual([]);
  });

  it("대화를 지우고 곧바로 다시 물으면, 끊긴 앞 요청의 늦은 끝 처리가 새 요청의 이름을 지우지 않는다", async () => {
    await show(<Harness at={0} ask="예산은?" />);
    await act(async () => { chats[0].reset(); void chats[0].send("담당 부서는?"); });
    await tick();
    expect(calls.length).toBe(2);
    expect(runningWork()).toEqual(["문서에 묻기"]);
    expect(chats[0].busy).toBe(true);
    await act(async () => { calls[1].done({ answer: "총무과", citations: [] }); });
    expect(runningWork()).toEqual([]);
  });

  it("개발 모드에서 효과가 두 번 돌아도 요청과 이름은 하나, 답이 오면 지운다", async () => {
    await show(<StrictMode><Harness at={0} ask="예산은?" /></StrictMode>);
    expect(calls.length).toBe(1);
    await act(async () => { calls[0].done({ answer: "3억 원", citations: [] }); });
    expect(runningWork()).toEqual([]);
  });
});
