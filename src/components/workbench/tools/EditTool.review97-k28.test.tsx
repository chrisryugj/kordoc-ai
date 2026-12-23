/** 97차 k28: 아주 큰 문서는 "미리보기에서 눌러 고치기"를 열기 전에 묻는다
 *  (문서 엔진이 문서를 통째로 펴는 동안 다른 작업이 멈춘다: 2만 행 표 문서 2.6초, 크기에 비례) */
import { hasDom } from "../../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let weight: (() => Promise<unknown>) = async () => ({ heavy: false });
const calls: string[] = [];
vi.mock("../../../lib/rpc", () => ({
  rpc: vi.fn(async (m: string) => { calls.push(m); return m === "doc_weight" ? weight() : {}; }),
  callRaw: vi.fn(async () => ({})),
}));
vi.mock("../../../state/app", () => ({ useApp: () => ({ startCreate: vi.fn(), settings: { convert: { output_dir: "" } }, toast: vi.fn(), holdDoc: () => () => {} }) }));
vi.mock("../../fill/FillWizard", () => ({ FillWizard: () => <div data-testid="fill" /> }));
vi.mock("../../edit/DocEditor", () => ({ DocEditor: () => <div data-testid="editor" /> }));
const { EditTool } = await import("./EditTool");

let root: Root | null = null;
const settle = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(text)) as HTMLButtonElement;
const editor = () => document.querySelector('[data-testid="editor"]');
const DOC = { path: "/가온시/2만 행 명부.hwpx", name: "2만 행 명부.hwpx" };
const INFO = { path: DOC.path, name: DOC.name, size: 1_600_000, format: "hwpx", encrypted: false, needs_ocr: false, has_layout: true, editable: true, warnings: [] };

beforeEach(async () => {
  calls.length = 0;
  weight = async () => ({ heavy: false });
  window.matchMedia = (() => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<EditTool doc={DOC as never} info={INFO as never} />));
});
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

describe.skipIf(!hasDom)("눌러 고치기: 아주 큰 문서는 열기 전에 묻는다", () => {
  it("보통 문서는 묻지 않고 연다", async () => {
    await act(async () => button("미리보기에서 눌러 고치기").click());
    await settle();
    expect(calls).toEqual(["doc_weight"]);
    expect(document.body.textContent).not.toContain("오래 걸립니다");
    expect(editor()).toBeTruthy();
  });

  it("아주 큰 문서는 오래 걸린다고 묻고, 취소하면 열지 않는다", async () => {
    weight = async () => ({ heavy: true });
    await act(async () => button("미리보기에서 눌러 고치기").click());
    await settle();
    expect(document.body.textContent).toContain("이 문서는 표나 글이 아주 많아 미리보기에서 눌러 고치기로 열면 오래 걸립니다.");
    expect(editor()).toBeNull();
    await act(async () => button("취소").click());
    await settle();
    expect(editor()).toBeNull();
    expect(document.body.textContent).not.toContain("오래 걸립니다");
  });

  it("그래도 열기를 고르면 연다", async () => {
    weight = async () => ({ heavy: true });
    await act(async () => button("미리보기에서 눌러 고치기").click());
    await settle();
    await act(async () => button("그래도 열기").click());
    // 창은 묻는 상자가 닫히고 그리기 한 번 뒤에 열린다(초점 되돌리기를 기다림): 고정 횟수로 기다리면 느린 기계에서 창이 아직 없다
    for (let i = 0; i < 100 && !editor(); i++) await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(editor()).toBeTruthy();
  });

  it("표지를 받지 못하면(문서 엔진 오류) 묻지 않고 연다", async () => {
    weight = async () => { throw new Error("문서 엔진이 멈췄습니다"); };
    await act(async () => button("미리보기에서 눌러 고치기").click());
    await settle();
    expect(editor()).toBeTruthy();
  });
});
