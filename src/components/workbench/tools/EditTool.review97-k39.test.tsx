/** 97차 k39: 아주 큰 문서를 묻고 연 "미리보기에서 눌러 고치기"의 초점
 *  묻는 상자(Modal)는 닫힌 뒤 다음 그리기 때 초점을 연 단추로 되돌리고, 눌러 고치기 창(DocEditor)은 뜨자마자 제 상자로 초점을 가져간다.
 *  상자가 닫히는 그 차례에 창을 열면 초점이 창 뒤의 단추로 빠지고, 창을 닫아도 그 단추로 돌아오지 않았다 */
import { hasDom } from "../../../test/dom";
import { act, useEffect, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let weight: (() => Promise<unknown>) = async () => ({ heavy: true });
const calls: string[] = [];
vi.mock("../../../lib/rpc", () => ({
  rpc: vi.fn(async (m: string) => { calls.push(m); return m === "doc_weight" ? weight() : {}; }),
  callRaw: vi.fn(async () => ({})),
}));
vi.mock("../../../state/app", () => ({ useApp: () => ({ startCreate: vi.fn(), settings: { convert: { output_dir: "" } }, toast: vi.fn(), holdDoc: () => () => {} }) }));
vi.mock("../../fill/FillWizard", () => ({ FillWizard: () => <div data-testid="fill" /> }));
// 진짜 창과 같은 초점 다루기 (DocEditor: 뜨면 제 상자로, 닫히면 뜨기 전에 초점이 있던 곳으로)
vi.mock("../../edit/DocEditor", () => ({
  DocEditor: ({ onClose }: { onClose: () => void }) => {
    const box = useRef<HTMLDivElement>(null);
    useEffect(() => {
      const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      box.current?.focus();
      return () => prev?.focus();
    }, []);
    return <div ref={box} role="dialog" aria-label="눌러 고치기 창" tabIndex={-1} data-testid="editor"><button type="button" onClick={onClose}>창 닫기</button></div>;
  },
}));
const { EditTool } = await import("./EditTool");

let root: Root | null = null;
/** 그리기 한두 번(묻는 상자의 초점 되돌리기)까지 기다린다 */
const settle = async () => { for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 20)); }); };
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(text)) as HTMLButtonElement;
const editor = () => document.querySelector<HTMLElement>('[data-testid="editor"]');
const opener = () => button("미리보기에서 눌러 고치기");
const press = async (b: HTMLButtonElement) => { b.focus(); await act(async () => b.click()); await settle(); };
const DOC = { path: "/가온시/2만 행 명부.hwpx", name: "2만 행 명부.hwpx" };
const INFO = { path: DOC.path, name: DOC.name, size: 1_600_000, format: "hwpx", encrypted: false, needs_ocr: false, has_layout: true, editable: true, warnings: [] };

beforeEach(async () => {
  calls.length = 0;
  weight = async () => ({ heavy: true });
  window.matchMedia = (() => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<EditTool doc={DOC as never} info={INFO as never} />));
});
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

describe.skipIf(!hasDom)("눌러 고치기: 큰 문서를 묻고 연 뒤의 초점", () => {
  it("묻는 상자가 뜨면 초점은 상자 안 단추에 있다", async () => {
    await press(opener());
    expect(document.activeElement?.closest('[role="dialog"]')).toBeTruthy();
    expect(editor()).toBeNull();
  });

  it("그래도 열기를 고르면 초점이 눌러 고치기 창 안에 남고, 창을 닫으면 연 단추로 돌아온다", async () => {
    await press(opener());
    await press(button("그래도 열기"));
    expect(editor()).toBeTruthy();
    expect(document.body.textContent).not.toContain("오래 걸립니다");
    expect(editor()!.contains(document.activeElement)).toBe(true);
    await press(button("창 닫기"));
    expect(editor()).toBeNull();
    expect(document.activeElement).toBe(opener());
  });

  it("취소하면 열지 않고 초점이 연 단추로 돌아오며, 다시 누르면 다시 묻는다", async () => {
    await press(opener());
    await press(button("취소"));
    expect(editor()).toBeNull();
    expect(document.body.textContent).not.toContain("오래 걸립니다");
    expect(document.activeElement).toBe(opener());
    await press(opener());
    expect(document.body.textContent).toContain("오래 걸립니다");
    expect(calls).toEqual(["doc_weight", "doc_weight"]);
  });

  it("표지를 기다리는 사이 두 번 눌러도 묻는 상자는 하나이고, 취소하면 다시 뜨지 않는다", async () => {
    let answer: (v: unknown) => void = () => {};
    weight = () => new Promise((r) => { const prev = answer; answer = (v) => { prev(v); r(v); }; });
    opener().focus();
    await act(async () => { opener().click(); opener().click(); });
    expect(document.querySelectorAll('[role="dialog"]').length).toBe(0);
    await act(async () => answer({ heavy: true }));
    await settle();
    expect(document.querySelectorAll('[role="dialog"]').length).toBe(1);
    await press(button("취소"));
    expect(document.querySelectorAll('[role="dialog"]').length).toBe(0);
    expect(editor()).toBeNull();
  });

  it("보통 문서는 묻지 않고 열고, 창을 닫으면 연 단추로 초점이 돌아온다", async () => {
    weight = async () => ({ heavy: false });
    await press(opener());
    expect(editor()!.contains(document.activeElement)).toBe(true);
    await press(button("창 닫기"));
    expect(document.activeElement).toBe(opener());
  });
});
