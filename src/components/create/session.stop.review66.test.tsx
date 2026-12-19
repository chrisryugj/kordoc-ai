/** 66차: 편집기가 뜨는 중(준비 신호 전)에 멈추기를 누르면 45초 동안 저장·출력·다른 문서 열기가 막혔다 (실제 HwpEditorClient) */
import { hasDom } from "../../test/dom";
import { describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const toast = vi.hoisted(() => vi.fn());
vi.mock("../../state/app", () => ({ useApp: () => ({ settings: null, toast }) }));
const rpc = vi.hoisted(() => vi.fn(async (method: string, p?: { path?: string }) => {
  if (method === "editor_server") return { host_url: "http://127.0.0.1:1/host.html" };
  if (method === "doc_info") return { page_count: 1 };
  if (method === "recovery_list") return { entries: [] };
  if (method === "editor_open") return { data_b64: "", name: p?.path, size: 0, token: "t", tracked: false, mtime_ms: 1, sha256: "abc" };
  return {};
}));
vi.mock("../../lib/rpc", () => ({ rpc, errorText: (e: unknown) => String(e), isAbort: () => false }));
vi.mock("../../lib/native", () => ({ b64ToBuffer: () => new ArrayBuffer(0), bytesToB64: () => "", pickSavePath: async () => null }));
vi.mock("../../lib/quit", () => ({ onQuitGuard: () => () => {} }));
const { CreateProvider, useCreate } = await import("./session");

let ctx: ReturnType<typeof useCreate>;
function Probe() { ctx = useCreate(); return <iframe ref={ctx.frameRef} title="편집기" />; }
let root: Root;
const flush = async () => { for (let i = 0; i < 10; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };

describe.skipIf(!hasDom)("편집기가 뜨는 중 멈추기", () => {
  it("멈춘 뒤 다른 문서 열기", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root.render(<CreateProvider><Probe /></CreateProvider>));
    let first: boolean | undefined;
    await act(async () => { void ctx.openInEditor("/test/A.hwpx", { existing: true }).then((r) => { first = r; }); });
    await flush();
    expect(ctx.editorState).toBe("starting");
    await act(async () => { ctx.cancelOpen(); });
    await flush();
    // 멈추면 첫 열기가 바로 끝난다
    expect(first).not.toBe(undefined);
    toast.mockClear();
    // 다른 문서를 열면 거절하지 않고 열기를 시작한다 (시험에는 진짜 편집기가 없어 끝까지 기다리지 않는다)
    await act(async () => { void ctx.openInEditor("/test/B.hwpx", { existing: true }); });
    await flush();
    expect(toast.mock.calls.map((c) => c[0])).not.toContain("앞 문서를 여는 중입니다. 편집기의 가져오기 창을 먼저 끝내세요.");
    expect(rpc.mock.calls.some(([m, p]) => m === "doc_info" && (p as { path?: string })?.path === "/test/B.hwpx")).toBe(true);
    act(() => root.unmount());
  });
});
