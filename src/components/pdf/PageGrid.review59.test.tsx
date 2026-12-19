/** 59차 M1: 쪽이 많으면 PDF 작업 화면이 키 하나에 0.5~1초 멈췄다(1,000쪽 모두 돌리기 536ms, 되돌리기 578ms).
 *  격자는 보이는 줄만 그리고, 초점 쪽은 화면 밖이어도 그려 Tab·End 로 닿는다 */
import { hasDom } from "../../test/dom";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { PageGrid } from "./PageGrid";
import { NO_SELECTION, rotate, type Board, type Selection } from "./model";
import type { Thumbs } from "./useThumbs";

beforeAll(() => {
  const g = globalThis as Record<string, unknown>;
  class Nothing { observe() {} unobserve() {} disconnect() {} }
  g.ResizeObserver ??= Nothing;
  g.IntersectionObserver ??= Nothing;
  // jsdom 에는 화면 배치가 없다
  (HTMLElement.prototype as unknown as Record<string, unknown>).scrollIntoView ??= () => {};
});

const N = 5000;
const board: Board = {
  files: [{ id: "f1", path: "/가.pdf", name: "가.pdf", source: "/가.pdf", converted: false, secured: false, sizes: Array.from({ length: N }, () => ({ width: 595, height: 842 })), color: 0 }],
  items: Array.from({ length: N }, (_, i) => ({ key: `k${i}`, file: "f1", page: i + 1, rotate: 0 })),
  cuts: [],
};
const thumbs: Thumbs = { get: () => undefined, want: () => {}, unwant: () => {}, ensure: async () => {}, version: 0 };
let setBoard: (b: Board) => void = () => {};

function Harness() {
  const [b, setB] = useState(board);
  const [sel, setSel] = useState<Selection>(NO_SELECTION);
  const [focus, setFocus] = useState<string | null>(null);
  setBoard = setB;
  return (
    <PageGrid board={b} sel={sel} focus={focus} size={156} thumbs={thumbs} groups={null} dropOver={false}
      onSelect={setSel} onFocus={setFocus} onMove={() => {}} onCut={() => {}} onMenu={() => {}} onDeskMenu={() => {}} onOpen={() => {}} onKey={() => {}} />
  );
}

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });
const cards = () => [...document.querySelectorAll<HTMLElement>(".kd-pg")];
const key = (el: Element, k: string) => act(() => { el.dispatchEvent(new KeyboardEvent("keydown", { key: k, code: k, bubbles: true, cancelable: true })); });

describe.skipIf(!hasDom)("59차: 쪽 격자는 보이는 줄만 그린다", () => {
  it(`${N}쪽 가운데 보이는 몇 줄과 초점 쪽만 DOM 에 둔다`, () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    act(() => root!.render(<Harness />));
    expect(cards().length).toBeGreaterThan(0);
    expect(cards().length).toBeLessThan(200);
    // 쪽 하나를 돌려도 그리는 카드 수는 그대로
    act(() => setBoard(rotate(board, new Set(["k3"]), 90)));
    expect(cards().length).toBeLessThan(200);
  });

  it("End·Home 키로 화면 밖 마지막 쪽에 초점이 가고, 그 카드가 Tab 으로 닿는 카드", () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    act(() => root!.render(<Harness />));
    const first = cards()[0];
    act(() => first.focus());
    key(first, "End");
    const last = document.querySelector<HTMLElement>(`[data-key="k${N - 1}"]`);
    expect(last, "마지막 쪽 카드").not.toBeNull();
    expect(document.activeElement).toBe(last);
    expect(last!.tabIndex).toBe(0);
    expect(last!.getAttribute("aria-selected")).toBe("true");
    key(last!, "Home");
    expect(document.activeElement?.getAttribute("data-key")).toBe("k0");
  });
});
