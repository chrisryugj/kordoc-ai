import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canQuit } from "../../lib/quit";

const toast = vi.fn();
vi.mock("../../state/app", () => ({ useApp: () => ({ settings: null, toast }) }));
let seq = 0;
let savedSeq = 0;
let rejectState = false;
let finishWrite: () => void;
const rpc = vi.fn(async (method: string, p?: { path?: string }) => {
  if (method === "editor_server") return { host_url: "http://127.0.0.1:1/host.html" };
  if (method === "doc_info") return { page_count: 1 };
  if (method === "recovery_list") return { entries: [] };
  if (method === "editor_open") return { data_b64: "", name: p?.path, size: 0, token: "t1", tracked: false, mtime_ms: 1, sha256: "abc" };
  if (method === "editor_write") {
    await new Promise<void>((resolve) => { finishWrite = resolve; });
    return { path: p?.path, mtime_ms: 2, sha256: "def" };
  }
  return {};
});
vi.mock("../../lib/rpc", () => ({ rpc, errorText: (e: unknown) => String(e), isAbort: () => false }));
vi.mock("../../lib/native", () => ({ b64ToBuffer: () => new ArrayBuffer(0), bytesToB64: () => "", pickSavePath: async () => ({ path: "/test/save.hwpx", overwrite: false }) }));

class FakeClient {
  on() { return () => {}; }
  attach(_f: unknown, url: string) { return url; }
  ready() { return Promise.resolve("test"); }
  async call(op: string) {
    if (op === "state" && rejectState) throw new Error("timeout");
    if (op === "saved") savedSeq = seq;
    return op === "state" ? { dirty: seq !== savedSeq, changeSeq: seq } : {};
  }
  open() { return Promise.resolve(1); }
  save() { return Promise.resolve(new Uint8Array([seq])); }
  destroy() {}
}
vi.mock("../../lib/hwp-editor", async () => ({ ...(await vi.importActual<object>("../../lib/hwp-editor")), HwpEditorClient: FakeClient }));
const { CreateProvider, useCreate } = await import("./session");
let ctx: ReturnType<typeof useCreate>;
function Probe() { ctx = useCreate(); return <iframe ref={ctx.frameRef} title="편집기" />; }
let root: Root;
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === label)!;

describe.skipIf(!hasDom)("저장하지 않은 고침 보호", () => {
  beforeEach(async () => {
    seq = savedSeq = 0;
    rejectState = false;
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root.render(<CreateProvider><Probe /></CreateProvider>));
    await act(async () => { await ctx.openInEditor("/test/original.hwpx", { existing: true }); });
    seq++;
  });
  afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ""; rpc.mockClear(); });

  it.each(["quit", "open", "state"])("저장 도중 고치거나 상태를 확인하지 못하면 종료·전환을 멈춘다 (%s)", async (kind) => {
    let answer: boolean | undefined;
    await act(async () => { void (kind === "open" ? ctx.openInEditor("/test/other.hwpx") : canQuit()).then((ok) => { answer = ok; }); });
    await act(async () => { button("저장").click(); });
    if (kind === "state") rejectState = true;
    else seq++;
    await act(async () => { finishWrite(); });
    expect(answer).toBe(false);
    expect(ctx.session?.dirty).toBe(true);
    expect(rpc.mock.calls.some(([m]) => m === "recovery_discard")).toBe(false);
    expect(ctx.session?.path).toBe("/test/save.hwpx");
    rejectState = false;
    await act(async () => { window.dispatchEvent(new Event("kordoc:engine-rearmed")); });
    expect(rpc.mock.calls.filter(([m]) => m === "editor_open").at(-1)?.[1]).toMatchObject({ expect_sha256: "def", expect_mtime_ms: 2 });
  });

  it("다시 저장에 성공하면 앞 경로의 사본도 지우고 종료한다", async () => {
    await act(async () => { void ctx.saveCurrent(); });
    seq++;
    await act(async () => { finishWrite(); });
    await act(async () => { void ctx.saveCurrent(); });
    expect(await canQuit()).toBe(false);
    await act(async () => { finishWrite(); });
    expect(ctx.session?.dirty).toBe(false);
    expect(rpc.mock.calls.filter(([m]) => m === "recovery_discard").map(([, p]) => p?.path)).toEqual(["/test/original.hwpx", "/test/save.hwpx"]);
    expect(await canQuit()).toBe(true);
  });

  it("상태 확인 실패를 저장 완료로 보지 않는다", async () => {
    rejectState = true;
    let answer: boolean | undefined;
    await act(async () => { void canQuit().then((ok) => { answer = ok; }); });
    expect(answer).toBeUndefined();
    await act(async () => { button("취소").click(); });
    expect(answer).toBe(false);
  });
});
