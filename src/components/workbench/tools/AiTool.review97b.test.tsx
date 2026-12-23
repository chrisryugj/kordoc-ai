/** 97차 2회 검증: 문서 화면의 "이 문서에 묻기" 답을 받는 중에 문서를 닫으면(도구가 내려감) 돌던 요청을 끊고
 *  끄기 전 물음 장부의 이름도 지운다 (남으면 볼 수도 멈출 수도 없는 "문서에 묻기"를 완전 종료 때 묻는다) */
import { hasDom } from "../../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const app = { toast: () => {}, openDocs: () => {}, askWork: () => {}, uiMode: "full", ai: { configured: true, provider: "openai", is_cloud: false }, settings: { ai: { redact_before_cloud: true } }, openSettings: () => {} };
vi.mock("../../../state/app", () => ({ useApp: () => app }));
const signals: AbortSignal[] = [];
vi.mock("../../../lib/rpc", () => ({
  errorText: String, isAbort: (e: unknown) => e instanceof Error && e.name === "AbortError",
  rpc: (_m: string, _p: unknown, o: { signal?: AbortSignal } = {}) => new Promise((_done, fail) => {
    if (o.signal) { signals.push(o.signal); o.signal.addEventListener("abort", () => fail(Object.assign(new Error("취소했습니다"), { name: "AbortError" }))); }
  }),
}));
const { AiTool } = await import("./AiTool");
const { runningWork } = await import("../../../lib/quit");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

describe.skipIf(!hasDom)("이 문서에 묻기: 답을 받는 중에 문서를 닫음", () => {
  it("요청을 끊고 장부의 이름을 지운다", async () => {
    Element.prototype.scrollIntoView = () => {};
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<AiTool doc={{ path: "/가온/계획.hwpx", name: "계획.hwpx" } as never} info={null as never} autoSummary={0} onGoPage={() => {}} />));
    const box = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="질문"]')!;
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    await act(async () => { set.call(box, "예산은?"); box.dispatchEvent(new Event("input", { bubbles: true })); });
    await act(async () => { box.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(runningWork()).toEqual(["문서에 묻기"]);
    act(() => root!.unmount());
    root = null;
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(signals[0].aborted).toBe(true);
    expect(runningWork()).toEqual([]);
  });
});
