/** 66차: 오래 걸린 일(한글로 바꿔 편집하기 등)이 끝날 때 부르는 openInEditor 가 누를 때의 세션을 보아,
 *  그사이 연 문서의 고친 내용을 묻지 않고 버리거나 그 내용을 앞 문서 경로에 썼다 */
import { hasDom } from "../../test/dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const toast = vi.hoisted(() => vi.fn());
vi.mock("../../state/app", () => ({ useApp: () => ({ settings: null, toast }) }));
let seq = 0;
let savedSeq = 0;
let loaded = "";
const rpc = vi.hoisted(() => vi.fn(async (method: string, p?: { path?: string; data_b64?: string }) => {
  if (method === "editor_server") return { host_url: "http://127.0.0.1:1/host.html" };
  if (method === "doc_info") return { page_count: 1 };
  if (method === "recovery_list") return { entries: [] };
  if (method === "editor_open") return { data_b64: p?.path ?? "", name: p?.path, size: 0, token: `t:${p?.path}`, tracked: false, mtime_ms: 1, sha256: "abc" };
  if (method === "editor_write") return { path: p?.path, mtime_ms: 2, sha256: "def" };
  return {};
}));
vi.mock("../../lib/rpc", () => ({ rpc, errorText: (e: unknown) => String(e), isAbort: () => false }));
vi.mock("../../lib/native", () => ({
  b64ToBuffer: (s: string) => new TextEncoder().encode(s).buffer,
  bytesToB64: (b: ArrayBuffer) => new TextDecoder().decode(new Uint8Array(b)),
  pickSavePath: async () => ({ path: "/test/picked.hwpx", overwrite: false }),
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

describe.skipIf(!hasDom)("오래 걸린 일 뒤의 편집기 열기", () => {
  beforeEach(async () => {
    seq = savedSeq = 0;
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root.render(<CreateProvider><Probe /></CreateProvider>));
  });
  afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ""; rpc.mockClear(); });

  it("누를 때 문서가 없었고 그사이 B 를 열어 고쳤으면 B 를 두고 묻는다", async () => {
    const stale = ctx.openInEditor; // ConvertStart onClick 이 잡은 함수 (세션 없음)
    await act(async () => { await ctx.openInEditor("/test/B.hwpx", { existing: true }); });
    seq++; // B 를 고침
    let held: boolean | undefined;
    await act(async () => { void stale("/test/converted.hwpx", { working: true }).then((r) => { held = r; }); });
    for (let i = 0; i < 10; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    // 지금 편집기의 B 를 두고 바꿀지 묻는다 (묻지 않고 변환 문서로 바꿨다)
    expect(button("버리기")).toBeTruthy();
    expect(document.querySelector("[data-modal-body]")?.textContent).toContain("B.hwpx");
    expect(held).toBeUndefined();
    expect(ctx.session?.path).toBe("/test/B.hwpx");
  });

  it("A 를 저장한 뒤 눌렀고 그사이 B 를 고쳤으면 B 를 B 자리에 저장한다", async () => {
    await act(async () => { await ctx.openInEditor("/test/A.hwpx", { existing: true }); });
    await act(async () => { await ctx.saveTo("/test/A.hwpx"); }); // A 에 savedAt
    const stale = ctx.openInEditor;
    await act(async () => { await ctx.openInEditor("/test/B.hwpx", { existing: true }); });
    seq++; // B 를 고침
    rpc.mockClear();
    await act(async () => { void stale("/test/converted.hwpx", { working: true }); });
    for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(document.querySelector("[data-modal-body]")?.textContent).toContain("B.hwpx");
    await act(async () => { button("저장")?.click(); });
    for (let i = 0; i < 10; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const writes = rpc.mock.calls.filter(([m]) => m === "editor_write").map(([, p]) => ({ path: p?.path, data: p?.data_b64 }));
    // B 내용은 B 의 저장 자리로(저장한 적 없어 고른 이름), A 경로에는 쓰지 않는다
    expect(writes.some((w) => w.path === "/test/A.hwpx")).toBe(false);
    expect(writes).toContainEqual({ path: "/test/picked.hwpx", data: "content-of:/test/B.hwpx" });
  });
});
