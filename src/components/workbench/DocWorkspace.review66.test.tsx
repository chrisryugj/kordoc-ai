/** 66차: 홈·우클릭에서 온 한 번 실행(결재 전 점검·AI 요약)이, 열린 파일이 바뀌어 도구가 새로 그려질 때 다시 돌아 문서를 외부 AI 로 또 보냈다 */
import { hasDom } from "../../test/dom";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const P = "/가온시/공문.hwpx";
const disk = { mtime: 1000 };
const calls: Record<string, number> = {};
vi.mock("../../lib/rpc", () => ({
  rpc: vi.fn(async (m: string) => {
    calls[m] = (calls[m] ?? 0) + 1;
    if (m === "doc_info") return { path: P, name: "공문.hwpx", format: "hwpx", size: 10, mtime_ms: disk.mtime, page_count: 1, warnings: [], encrypted: false, has_layout: true };
    if (m === "scan_paths") return { files: [{ path: P, name: "공문.hwpx", format: "hwpx", size: 10, modified: disk.mtime }], skipped: 0, truncated: false };
    if (m === "get_settings") return { org: { name: "가온시", person: "김가온" }, convert: { output_dir: "", ocr: "auto" }, privacy: { offline: false }, ai: { local: { base_url: "" } } };
    if (m === "ai_status") return { configured: true, provider: "openai", is_cloud: true, model: "m" };
    if (m === "precheck") return { items: [], checked: ["표기법"], skipped: [], page_fit: 0 };
    if (m === "ai_review") return { issues: [] };
    if (m === "law_check") return { citations: [], checked: true, unchecked: 0 };
    if (m === "ai_summarize") return { summary: "요약", redacted: 0 };
    if (m === "convert") return { content: "본문" };
    return {};
  }),
  callRaw: vi.fn(async () => ({})),
  errorText: (e: unknown) => String(e), isEngineDead: () => false, isAbort: (e: unknown) => e instanceof Error && e.name === "AbortError", onNotify: () => () => {},
  invokeCmd: vi.fn(async () => null), listenEvent: () => () => {},
}));
vi.mock("../../lib/native", () => ({ notifySystem: vi.fn(), pickFiles: vi.fn(async () => []), pickFolder: vi.fn(), pickSavePath: vi.fn() }));
vi.mock("../../hooks/useSidecar", () => ({ useSidecar: () => ({ status: "ready", errorMessage: "", restart: () => {} }) }));
vi.mock("./DocViewer", () => ({ DocViewer: () => null }));
const { AppProvider, useApp } = await import("../../state/app");
const { DocWorkspace } = await import("./DocWorkspace");

let root: Root | null = null;
const toast = vi.fn();
let app: ReturnType<typeof useApp>;
function Screen() {
  app = useApp();
  return <>{app.docs.map((d) => <DocWorkspace key={d.path} doc={d} active={d.path === app.activePath} hidden={false} live />)}</>;
}
const settle = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const focusBack = async () => { await act(async () => { window.dispatchEvent(new Event("focus")); }); await settle(); };

beforeEach(async () => {
  disk.mtime = 1000; for (const k of Object.keys(calls)) delete calls[k]; toast.mockClear();
  window.matchMedia = (() => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollTo = (() => {}) as never;
  Element.prototype.scrollIntoView = (() => {}) as never;
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<StrictMode><AppProvider toast={toast}><Screen /></AppProvider></StrictMode>));
  await settle();
});
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

describe.skipIf(!hasDom)("바로 시작 요청은 한 번만", () => {
  it("홈에서 연 결재 전 점검은 파일이 바뀌어도 다시 돌지 않는다", async () => {
    await act(async () => app.openDocs([P], { tool: "review", run: "precheck" }));
    await settle();
    const first = { precheck: calls.precheck ?? 0, ai_review: calls.ai_review ?? 0, law_check: calls.law_check ?? 0 };
    // user edits & saves the file in the app editor / Hangul -> mtime changes; window gets focus again
    disk.mtime = 2000;
    await focusBack();
    const second = { precheck: calls.precheck ?? 0, ai_review: calls.ai_review ?? 0, law_check: calls.law_check ?? 0 };
    expect(first.precheck).toBe(1);
    expect(second.precheck).toBe(1);
  });

  it("우클릭 AI 요약도 한 번만", async () => {
    await act(async () => app.openDocs([P], { tool: "ai", run: "summarize" }));
    await settle();
    const first = calls.ai_summarize ?? 0;
    disk.mtime = 2000;
    await focusBack();
    const second = calls.ai_summarize ?? 0;
    expect(first).toBe(1);
    expect(second).toBe(1);
  });
});
