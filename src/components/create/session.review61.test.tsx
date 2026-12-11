/** 61차 L: 엔진이 다시 켜진 뒤 편집기에 연 문서의 저장 표를 다시 받을 때 문서 바이트까지 받았다(96MB 문서면 응답 한 줄 128MB).
 *  다시 켜짐마다·저장 거절마다 표만 받는다 (editor_open with_bytes: false) */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const toast = vi.fn();
vi.mock("../../state/app", () => ({ useApp: () => ({ settings: null, toast }) }));
const rpc = vi.fn(async (method: string, p?: { path?: string }) => {
  if (method === "editor_server") return { host_url: "http://127.0.0.1:1/host.html" };
  if (method === "doc_info") return { page_count: 3 };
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

describe.skipIf(!hasDom)("엔진이 다시 켜진 뒤 저장 표 다시 받기", () => {
  it("문서 바이트 없이 표만 받는다", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<CreateProvider><Probe /></CreateProvider>));
    await act(async () => { await ctx!.openInEditor("/가온/보고.hwpx", { existing: true }); });
    expect(ctx!.session?.token).toBe("t1");
    rpc.mockClear();
    await act(async () => { window.dispatchEvent(new Event("kordoc:engine-rearmed")); });
    await flush();
    const opens = rpc.mock.calls.filter(([m]) => m === "editor_open").map(([, p]) => p);
    expect(opens).toEqual([{ path: "/가온/보고.hwpx", with_bytes: false, expect_mtime_ms: 1 }]);
    // 저장이 거절돼 표를 다시 받는 길(saveTo reopen)도 표만
    const src = (await import("node:fs")).readFileSync(new URL("./session.tsx", import.meta.url), "utf-8");
    const reopen = src.slice(src.indexOf("reopen: async () => {"), src.indexOf("confirm: async () => {"));
    expect(reopen).toContain("with_bytes: false");
  });

  it("편집기 열기 전 쪽 수 묻기는 어림이 아니라 조판으로 센 쪽 수로 (doc_info exact_pages)", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<CreateProvider><Probe /></CreateProvider>));
    await act(async () => { await ctx!.openInEditor("/가온/긴 보고.hwp", { existing: true }); });
    expect(rpc.mock.calls.find(([m]) => m === "doc_info")?.[1]).toEqual({ path: "/가온/긴 보고.hwp", exact_pages: true });
  });
});
