/** 54차 리뷰 TPL-HWP3: 서식함 끌어 놓기 거르개가 HWPML(.hml)을 받아 엔진에 넘겼다(엔진은 서식으로 받지 않는다).
 *  엔진과 같게 HWP·HWPX 만 넘기고 나머지는 넣지 않았다고 알린다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

let drop: ((paths: string[]) => void) | null = null;
const app = {
  ready: true, dragTarget: null, toast: vi.fn(), openSettings: () => {},
  registerDrop: (key: string, fn: (paths: string[]) => void) => { if (key === "templates") drop = fn; return () => {}; },
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
const rpc = vi.fn(async (method: string, _p?: unknown) => (method === "template_library" ? { templates: [] } : { id: "user:00000000" }));
vi.mock("../../lib/rpc", () => ({ rpc, errorText: (e: unknown) => String(e), callRaw: vi.fn() }));
vi.mock("../../lib/native", () => ({ FILTERS: { hangul: [] }, pickFiles: vi.fn(async () => []) }));
vi.mock("../../hooks/useOrgCorpus", () => ({ useOrgCorpus: () => null, useOrgReference: () => undefined }));
const { TemplateLibrary } = await import("./TemplateLibrary");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

describe.skipIf(!hasDom)("서식함 끌어 놓기", () => {
  it("HWP·HWPX 만 넣고 .hml·PDF 는 넣지 않았다고 알린다", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<TemplateLibrary onStyleSample={() => {}} onDraft={() => {}} />));
    expect(drop).not.toBeNull();
    await act(async () => { drop!(["/가온/서식/출장.hml", "/가온/서식/출장.hwpx", "/가온/서식/연가.HWP", "/가온/서식/안내.pdf"]); });
    const added = rpc.mock.calls.filter((c) => c[0] === "template_add").map((c) => (c[1] as { path: string }).path);
    expect(added).toEqual(["/가온/서식/출장.hwpx", "/가온/서식/연가.HWP"]);
    expect(app.toast).toHaveBeenCalledWith(expect.stringContaining("2개는 넣지 않았습니다"), "info");
  });
});
