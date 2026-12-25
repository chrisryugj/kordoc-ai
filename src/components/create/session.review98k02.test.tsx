/** 98차 k02: 편집기로 연 문서에 화면에 보이지 않는 글이 있으면 세션이 알림을 들고 있어 AI 대화 칸이 보인다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const NOTE = "화면에 보이지 않는 글이 1곳 있습니다: 이 문장은 숨어 있습니다.";
const toast = vi.fn();
vi.mock("../../state/app", () => ({ useApp: () => ({ settings: null, toast }) }));
const rpc = vi.fn(async (method: string, p?: { path?: string }) => {
  if (method === "editor_server") return { host_url: "http://127.0.0.1:1/host.html" };
  if (method === "doc_info") return { page_count: 3, ...(p?.path?.includes("숨은") ? { unseen: NOTE } : {}) };
  if (method === "recovery_list") return { entries: [] };
  if (method === "editor_open") return { data_b64: "", name: (p?.path ?? "").split("/").pop(), size: 0, token: "t1", tracked: false, mtime_ms: 1 };
  return {};
});
vi.mock("../../lib/rpc", () => ({ rpc, errorText: (e: unknown) => (e instanceof Error ? e.message : String(e)), isAbort: () => false }));
vi.mock("../../lib/native", () => ({ b64ToBuffer: () => new ArrayBuffer(0), bytesToB64: () => "", pickSavePath: vi.fn() }));
vi.mock("../../lib/quit", () => ({ onQuitGuard: () => () => {} }));

class FakeClient {
  on() { return () => {}; }
  attach(_f: unknown, url: string) { return url; }
  ready() { return Promise.resolve("test"); }
  call(op: string) { return Promise.resolve(op === "state" ? { dirty: false, changeSeq: 0 } : {}); }
  open() { return Promise.resolve(1); }
  save() { return Promise.resolve(new Uint8Array()); }
  destroy() {}
}
vi.mock("../../lib/hwp-editor", async () => ({ ...(await vi.importActual<object>("../../lib/hwp-editor")), HwpEditorClient: FakeClient }));

const { CreateProvider, useCreate } = await import("./session");

let ctx: ReturnType<typeof useCreate> | null = null;
function Probe() { ctx = useCreate(); return <iframe ref={ctx.frameRef} title="편집기" />; }

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; rpc.mockClear(); });
const flush = async () => { for (let i = 0; i < 20; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };

describe.skipIf(!hasDom)("편집기로 연 문서의 보이지 않는 글 알림", () => {
  it("열 때 doc_info 가 준 알림을 세션에 두고, 다른 문서를 열면 사라진다", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<CreateProvider><Probe /></CreateProvider>));
    await act(async () => { await ctx!.openInEditor("/가온/숨은 글.hwpx", { existing: true }); });
    await flush();
    expect(ctx!.session?.unseen).toBe(NOTE);
    await act(async () => { await ctx!.openInEditor("/가온/보통.hwpx", { existing: true }); });
    await flush();
    expect(ctx!.session?.path).toBe("/가온/보통.hwpx");
    expect(ctx!.session?.unseen).toBeUndefined();
  });
});
