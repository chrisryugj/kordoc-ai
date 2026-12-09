/** 51차 리뷰 UI-3: 문서 편집 "미리보기에서 눌러 고치기"는 마우스로만 열렸다(고칠 자리 78곳에 초점이 하나도 안 감).
 *  Tab 으로 고칠 자리에 가서 Enter·Space 로 고치는 칸을 열고, 닫으면 그 자리로 초점이 돌아와야 한다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

// 쪽 그림: 문단 하나(두 조각)와 표 한 줄(고칠 수 있는 칸 · 잠긴 칸). 고치면 문단 끝 조각이 바뀐다
const page = (tail: string) => `<svg xmlns="http://www.w3.org/2000/svg">`
  + `<text x="10" y="20" font-size="10" textLength="27">가온시</text><text x="40" y="20" font-size="10" textLength="${tail.length * 9}">${tail}</text>`
  + `<text x="10" y="40" font-size="10" textLength="18">이름</text><text x="60" y="40" font-size="10" textLength="27">홍길동</text></svg>`;
let SVG = page("보고");
vi.mock("../../lib/kordoc-preview", () => ({
  KordocPreview: class {
    async open() { return { pageCount: 1 }; }
    async render() { const now = SVG; return { text: async () => now }; }
    dispose() {}
  },
}));
vi.mock("../../lib/rhwp", () => ({ b64ToBytes: () => new Uint8Array() }));
const { DocEditor } = await import("./DocEditor");

const state = {
  success: true, session_id: "s1", can_undo: false, can_redo: false, doc_b64: "AA==",
  blocks: [
    { index: 0, type: "paragraph", text: "가온시 보고" },
    { index: 1, type: "table", table: { rows: 1, cols: 2, cells: [[{ text: "이름", rowSpan: 1, colSpan: 1 }, { text: "홍길동", rowSpan: 1, colSpan: 1 }]] } },
  ],
  capabilities: [{ capability: "text" }, { capability: "cell-text", cells: [[{ editable: true }, { editable: false, reason: "병합된 칸" }]] }],
};
const patched = { ...state, applied: 1, skipped: [], blocks: [{ index: 0, type: "paragraph", text: "가온시 보고서" }, state.blocks[1]] };
const sidecarCall = vi.fn(async (m: string) => {
  if (m === "edit_open") return state;
  if (m === "edit_patch") { SVG = page("보고서"); return patched; }
  return { success: true };
});

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; SVG = page("보고"); });

const show = async () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(
    <DocEditor file={{ name: "보고.hwpx", path: "/가온시/보고.hwpx" } as never} sidecarCall={sidecarCall} outputDir=""
      showToast={() => {}} onClose={() => {}} onOpenFolder={() => {}} />,
  ));
  // 미리보기는 열기 → 그리기 두 차례 늦게 온다
  for (let i = 0; i < 5 && !document.querySelector("[data-kd-block]"); i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};
const spots = () => [...document.querySelectorAll<SVGElement>('[data-kd-block][tabindex="0"]')];
const key = (el: Element, k: string) => act(() => { el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })); });
const focus = (el: HTMLElement | SVGElement) => act(() => el.focus());
const settle = async () => { for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };

describe.skipIf(!hasDom)("미리보기에서 눌러 고치기: 키보드", () => {
  it("고칠 수 있는 문단·칸마다 Tab 자리가 하나씩 있고 이름이 있다 (잠긴 칸은 없음)", async () => {
    await show();
    expect(spots().map((s) => s.getAttribute("aria-label"))).toEqual(["문단 고치기: 가온시 보고", "표 칸 1행 1열 고치기: 이름"]);
  });

  it("Enter 로 문단 고치는 칸을 열고, Esc 로 닫으면 그 문단으로 초점이 돌아온다", async () => {
    await show();
    const para = spots()[0];
    focus(para);
    await key(para, "Enter");
    const box = document.querySelector("textarea");
    expect(box?.value).toBe("가온시 보고");
    expect(document.activeElement).toBe(box);
    await key(box!, "Escape");
    expect(document.querySelector("textarea")).toBeNull();
    expect(document.activeElement?.getAttribute("aria-label")).toBe("문단 고치기: 가온시 보고");
  });

  it("화면을 다시 그려도(마우스를 다른 칸에 올림) 초점이 간 자리가 그대로 남는다", async () => {
    await show();
    const para = spots()[0];
    focus(para);
    await act(async () => { spots()[1].dispatchEvent(new MouseEvent("mousemove", { bubbles: true })); });
    expect(para.isConnected).toBe(true);
    expect(document.activeElement).toBe(para);
  });

  it("Enter 로 고쳐 넣으면 쪽을 다시 그린 뒤에도 그 문단에 초점이 있다", async () => {
    await show();
    focus(spots()[0]);
    await key(spots()[0], "Enter");
    const box = document.querySelector("textarea")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, "가온시 보고서");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await key(box, "Enter");
    await settle();
    expect(sidecarCall).toHaveBeenCalledWith("edit_patch", expect.anything());
    expect(document.querySelector("textarea")).toBeNull();
    expect(document.activeElement?.getAttribute("aria-label")).toBe("문단 고치기: 가온시 보고서");
  });

  it("Space 로 표 칸을 연다", async () => {
    await show();
    const cell = spots()[1];
    focus(cell);
    await key(cell, " ");
    expect(document.querySelector("textarea")?.value).toBe("이름");
    expect(document.body.textContent).toContain("표 칸 (1행 1열) 고치기");
  });
});
