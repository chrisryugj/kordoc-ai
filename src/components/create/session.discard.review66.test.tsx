/** 66차: "버리기" 를 고른 뒤 다음 문서를 다 열기 전(그 문서의 사본 묻기 창)에 주기 사본 쓰기가 버린 문서의 사본을 다시 썼다 */
import { hasDom } from "../../test/dom";
import { describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const toast = vi.hoisted(() => vi.fn());
vi.mock("../../state/app", () => ({ useApp: () => ({ settings: null, toast }) }));
let seq = 0;
let savedSeq = 0;
let loaded = "";
const log = vi.hoisted(() => [] as string[]);
const rpc = vi.hoisted(() => vi.fn(async (method: string, p?: { path?: string }) => {
  if (method === "recovery_write" || method === "recovery_discard") log.push(`${method} ${p?.path}`);
  if (method === "editor_server") return { host_url: "http://127.0.0.1:1/host.html" };
  if (method === "doc_info") return { page_count: 1 };
  if (method === "recovery_list") return { entries: p?.path === "/test/B.hwpx" ? [{ path: "/test/B.hwpx", name: "B.hwpx", format: "hwpx", saved_at: 1, size: 1, exists: true }] : [] };
  if (method === "editor_open") return { data_b64: p?.path ?? "", name: p?.path, size: 0, token: `t:${p?.path}`, tracked: false, mtime_ms: 1, sha256: "abc" };
  if (method === "recovery_write") return { ok: true };
  return {};
}));
vi.mock("../../lib/rpc", () => ({ rpc, errorText: (e: unknown) => String(e), isAbort: () => false }));
vi.mock("../../lib/native", () => ({
  b64ToBuffer: (s: string) => new TextEncoder().encode(s).buffer,
  bytesToB64: (b: ArrayBuffer) => new TextDecoder().decode(new Uint8Array(b)),
  pickSavePath: async () => null,
}));
vi.mock("../../lib/quit", () => ({ onQuitGuard: () => () => {} }));

class FakeClient {
  on() { return () => {}; }
  attach(_f: unknown, url: string) { return url; }
  ready() { return Promise.resolve("test"); }
  async call(op: string) {
    if (op === "saved") savedSeq = seq;
    return op === "state" ? { dirty: seq !== savedSeq, changeSeq: seq } : {};
  }
  open(bytes: Uint8Array) { loaded = new TextDecoder().decode(bytes); seq = savedSeq = 0; return Promise.resolve(1); }
  save() { return Promise.resolve(new TextEncoder().encode(`content-of:${loaded}`)); }
  destroy() {}
}
vi.mock("../../lib/hwp-editor", async () => ({ ...(await vi.importActual<object>("../../lib/hwp-editor")), HwpEditorClient: FakeClient }));
const { CreateProvider, useCreate } = await import("./session");

let ctx: ReturnType<typeof useCreate>;
function Probe() { ctx = useCreate(); return <iframe ref={ctx.frameRef} title="편집기" />; }
let root: Root;
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === label);
const flush = async () => { for (let i = 0; i < 10; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };

describe.skipIf(!hasDom)("버린 문서의 복구 사본", () => {
  it("버린 뒤 다음 문서 사본 묻기 창에 머물러도 다시 쓰지 않는다", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root.render(<CreateProvider><Probe /></CreateProvider>));
    await act(async () => { await ctx.openInEditor("/test/A.hwpx", { existing: true }); });
    seq = 5; // A 를 고침
    await act(async () => { await ctx.syncDirty(); });
    await act(async () => { vi.advanceTimersByTime(35_000); });
    await flush();
    log.push("--- open B, 버리기");
    await act(async () => { void ctx.openInEditor("/test/B.hwpx", { existing: true }); });
    await flush();
    await act(async () => { button("버리기")?.click(); });
    await flush();
    log.push(`--- B copy dialog shown: ${!!button("원본 열기")}`);
    await act(async () => { vi.advanceTimersByTime(35_000); });
    await flush();
    await act(async () => { button("원본 열기")?.click(); });
    await flush();
    // 버린 뒤(로그의 recovery_discard A 뒤)에 A 를 다시 쓰지 않는다
    const after = log.slice(log.indexOf("recovery_discard /test/A.hwpx") + 1);
    expect(log).toContain("recovery_discard /test/A.hwpx");
    expect(after).not.toContain("recovery_write /test/A.hwpx");
    act(() => root.unmount());
    vi.useRealTimers();
  });
});
