/** 66차: 오래 걸린 "가린 사본 저장"이 끝날 때, 그사이 다른 문서를 읽고 있으면 그 문서를 밀어내고 사본을 열었다 */
import { hasDom } from "../../../test/dom";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const X = "/가온시/명단.hwpx";
const B = "/가온시/다른문서.hwpx";
let releaseSave: (() => void) | null = null;
const calls: string[] = [];
vi.mock("../../../lib/rpc", () => ({
  rpc: vi.fn(async (m: string, p: Record<string, unknown>) => {
    calls.push(m);
    if (m === "doc_info") return { path: p.path, name: String(p.path).split("/").pop(), format: "hwpx", size: 10, mtime_ms: 1, page_count: 1, warnings: [], encrypted: false, has_layout: true };
    if (m === "scan_paths") return { files: [], skipped: 0 };
    if (m === "get_settings") return { org: { name: "가온시", person: "김가온" }, convert: { output_dir: "", ocr: "auto" }, privacy: { offline: false }, ai: { local: { base_url: "" } } };
    if (m === "ai_status") return { configured: false };
    if (m === "redact" && p.dry_run) return { total: 3, hits: [{ rule: "phone", count: 3, samples: ["010-●●●●-1234"] }], residual: 0, kept: 0 };
    if (m === "redact") { await new Promise<void>((r) => { releaseSave = r; }); return { output_path: "/가온시/명단_가림.hwpx", total: 3, hits: [], residual: 0, preserved: true }; }
    if (m === "convert") return { content: "본문" };
    return {};
  }),
  callRaw: vi.fn(async () => ({})),
  errorText: (e: unknown) => String(e), isEngineDead: () => false, isAbort: (e: unknown) => e instanceof Error && e.name === "AbortError", onNotify: () => () => {},
  invokeCmd: vi.fn(async () => null), listenEvent: () => () => {},
}));
vi.mock("../../../lib/native", () => ({ notifySystem: vi.fn(), pickFiles: vi.fn(async () => []), pickFolder: vi.fn(), pickSavePath: vi.fn() }));
vi.mock("../../../hooks/useSidecar", () => ({ useSidecar: () => ({ status: "ready", errorMessage: "", restart: () => {} }) }));
vi.mock("../DocViewer", () => ({ DocViewer: () => null }));
const { AppProvider, useApp } = await import("../../../state/app");
const { DocWorkspace } = await import("../DocWorkspace");

let root: Root | null = null;
const toast = vi.fn();
let app: ReturnType<typeof useApp>;
function Screen() {
  app = useApp();
  return <>{app.docs.map((d) => <DocWorkspace key={d.path} doc={d} active={app.screen === "workbench" && d.path === app.activePath} hidden={d.path !== app.activePath} live />)}</>;
}
const settle = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(text)) as HTMLButtonElement;

beforeEach(async () => {
  calls.length = 0; toast.mockClear();
  window.matchMedia = (() => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollTo = (() => {}) as never;
  Element.prototype.scrollIntoView = (() => {}) as never;
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<StrictMode><AppProvider toast={toast}><Screen /></AppProvider></StrictMode>));
  await settle();
});
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

describe.skipIf(!hasDom)("redact save yank", () => {
  it("user moved on to another document; save finishes", async () => {
    await act(async () => app.openDocs([X], { tool: "redact", run: "redact" }));
    await settle();
    expect(button("가린 사본 저장")).toBeTruthy();
    await act(async () => button("가린 사본 저장").click());
    await settle();
    // while the (slow, OCR) save runs the user opens and reads another document
    await act(async () => app.openDocs([B]));
    await settle();
    expect(app.activePath).toBe(B);
    await act(async () => { releaseSave!(); });
    await settle();
    expect(app.activePath).toBe(B);
  });
});
