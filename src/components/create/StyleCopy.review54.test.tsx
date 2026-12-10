/** 54차 리뷰 남은 것: 우리 서식으로 맞추기의 견본 넣기 거르개가 HWPML(.hml)을 받아 엔진에 넘겼다
 *  (엔진 style_extract 는 HWP·HWPX 만 견본으로 읽어 다른 말로 실패했다) → 엔진과 같게 HWP·HWPX 만 넘긴다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const drops = new Map<string, (paths: string[]) => void>();
const app = { toast: vi.fn(), registerDrop: (key: string, fn: (paths: string[]) => void) => { drops.set(key, fn); return () => {}; } };
vi.mock("../../state/app", () => ({ useApp: () => app }));
vi.mock("./session", () => ({ useCreate: () => ({ openInEditor: vi.fn() }) }));
const format = { version: 1, summary: "견본 서식" };
const rpc = vi.fn(async (method: string, _p?: unknown) => (method === "style_extract" ? { format, warnings: [] } : {}));
vi.mock("../../lib/rpc", () => ({ rpc, errorText: (e: unknown) => (e instanceof Error ? e.message : String(e)), isAbort: () => false }));
vi.mock("../../lib/native", () => ({ FILTERS: { hangul: [] }, pickFiles: vi.fn(async () => []) }));
vi.mock("../common/usePagePreview", () => ({ usePagePreview: () => ({ open: async () => false, pages: [], close: () => {} }) }));
vi.mock("../common/PageStack", () => ({ PageStack: () => null }));
vi.mock("./StyleCopyParts", () => ({
  useSavedStyles: () => ({ styles: [], reload: () => {} }), SavedStyleList: () => null, FormatFacts: () => null, StyleResults: () => null,
}));
const { StyleCopy } = await import("./StyleCopy");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; rpc.mockClear(); drops.clear(); });

describe.skipIf(!hasDom)("견본 넣기 거르개", () => {
  it(".hml 은 엔진에 넘기지 않고 HWP·HWPX 로 넣으라고 알린다, .HWPX 는 넘긴다", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<StyleCopy active />));
    const sample = drops.get("create-style-sample")!;
    await act(async () => { sample(["/가온/견본.hml"]); await new Promise((r) => setTimeout(r, 10)); });
    expect(rpc.mock.calls.filter((c) => c[0] === "style_extract")).toEqual([]);
    expect(document.body.textContent).toContain("견본은 HWP·HWPX 한글 문서로 넣으세요.");
    await act(async () => { sample(["/가온/견본.HWPX"]); await new Promise((r) => setTimeout(r, 10)); });
    expect(rpc.mock.calls.filter((c) => c[0] === "style_extract").map((c) => c[1])).toEqual([{ path: "/가온/견본.HWPX" }]);
  });
});
