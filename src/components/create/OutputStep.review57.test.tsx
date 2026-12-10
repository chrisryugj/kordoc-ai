/** 57차 리뷰 M8: 새로 쓰기 출력 단계 단추(저장·PDF·인쇄·도장·공개용·합본)는 작업 전 묻기·저장 창 단계의 실패를 삼켰고
 *  (작업 밖이라 받는 곳 없는 거절), 그 단계가 도는 동안 단추를 또 누를 수 있었다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const app = { settings: { convert: { output_dir: "/가온/출력" }, org: { seal_image: "/가온/관인.png" } }, openSettings: () => {}, toast: vi.fn() };
vi.mock("../../state/app", () => ({ useApp: () => app }));
const editor = vi.hoisted(() => ({ fields: null as null | (() => Promise<unknown>), calls: 0 }));
const session = { path: "/가온/보고.hwpx", name: "보고.hwpx", format: "hwpx", dirty: true, working: false };
const create = {
  session, editorState: "ready", docSeq: 1, saveDir: "/가온", suggestedName: "보고", syncDirty: async () => {},
  call: vi.fn(async (what: string) => { if (what === "fields") { editor.calls++; return editor.fields!(); } return {}; }),
  saveTo: vi.fn(), outputFile: vi.fn(async () => "/작업/보고.hwpx"),
};
vi.mock("./session", () => ({ useCreate: () => create, visibleField: () => true }));
vi.mock("../../lib/rpc", () => ({ rpc: vi.fn(async (m: string) => (m === "list_printers" ? [{ name: "가온 프린터", isDefault: true }] : {})), errorText: (e: unknown) => (e instanceof Error ? e.message : String(e)), isAbort: () => false }));
vi.mock("../../lib/native", () => ({ pickFiles: vi.fn(async () => []), pickSavePath: vi.fn(async (p: string) => ({ path: p, overwrite: false })) }));
vi.mock("../../lib/rhwp-preview", () => ({ firstPage: async () => null }));
vi.mock("../../lib/kordoc-preview", () => ({ KordocPreview: class {} }));
vi.mock("../workbench/tools/RedactTool", () => ({ RULES: [] }));
vi.mock("../workbench/tools/ReviewTool", () => ({ keepFromSettings: () => [] }));
vi.mock("../workbench/tools/SealTool", () => ({ sameAnchor: () => true }));
const { OutputStep } = await import("./OutputStep");

let root: Root | null = null;
const unhandled: unknown[] = [];
const onUnhandled = (e: unknown) => unhandled.push(e);
beforeEach(() => { app.toast.mockClear(); editor.calls = 0; unhandled.length = 0; process.on("unhandledRejection", onUnhandled); });
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; process.off("unhandledRejection", onUnhandled); });

const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(label)) as HTMLButtonElement;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });

describe.skipIf(!hasDom)("출력 단계 단추", () => {
  it.each(["HWPX로 저장", "PDF로 저장", "인쇄", "도장 찍기", "공개용 사본 만들기", "합본 만들기"])("%s: 작업 전 단계가 실패하면 오류를 알린다", async (label) => {
    editor.fields = async () => { throw new Error("편집기가 답하지 않습니다"); };
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<OutputStep active />));
    await settle();
    await act(async () => { button(label).click(); });
    await settle();
    expect(app.toast).toHaveBeenCalledWith(expect.stringContaining("편집기가 답하지 않습니다"), "error");
    expect(unhandled).toEqual([]);
  });

  it("묻는 단계가 도는 동안 다른 출력 단추를 끄고 또 눌러도 한 번만 돈다", async () => {
    let release!: () => void;
    editor.fields = () => new Promise((r) => { release = () => r({ names: [] }); });
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<OutputStep active />));
    await settle();
    await act(async () => { button("PDF로 저장").click(); });
    expect(button("PDF로 저장").disabled).toBe(true);
    expect(button("합본 만들기").disabled).toBe(true);
    await act(async () => { button("PDF로 저장").click(); button("합본 만들기").click(); });
    expect(editor.calls).toBe(1);
    await act(async () => { release(); });
    await settle();
    expect(button("PDF로 저장")?.disabled ?? false).toBe(false);
  });
});
