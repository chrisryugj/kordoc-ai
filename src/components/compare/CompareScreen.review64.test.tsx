/** 64차 리뷰: 대조표의 마지막 "더 보기"를 누르면 단추가 줄과 함께 사라져 초점이 본문(body)으로 빠졌다.
 *  더 보기를 누르면 새로 보인 첫 줄로 초점을 옮긴다 (마지막 더 보기도) */
import { hasDom, focusName } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const N = 450;
const rows = Array.from({ length: N }, (_, id) => ({ type: "modified" as const, old: `${id}. 현행 항목`, new: `${id}. 개정 항목` }));
const result = { rows, stats: { modified: N, added: 0, removed: 0, unchanged: 0 }, changes: [], old: null, new: null, old_why: "대조표로 보세요." };
const app = {
  compareIntent: { nonce: 1, value: { old: "/가온/옛.hwpx", new: "/가온/새.hwpx" } },
  registerDrop: () => () => {}, settings: null, dragTarget: null, toast: vi.fn(),
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
vi.mock("../../lib/rpc", () => ({ rpc: vi.fn(async () => result), errorText: (e: unknown) => String(e), isAbort: () => false }));
vi.mock("../../lib/native", () => ({ pickFiles: vi.fn(async () => []) }));
vi.mock("./ComparePane", () => ({ ComparePane: () => null }));
const { CompareScreen } = await import("./CompareScreen");
if (hasDom) Element.prototype.scrollIntoView = () => {};

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });
const more = () => [...document.querySelectorAll("button")].find((b) => b.textContent === "더 보기");
const shown = () => document.querySelectorAll("table.kd-cmp tbody tr[data-type]").length;

describe.skipIf(!hasDom)("대조표 더 보기 뒤 초점", () => {
  it("새로 보인 첫 줄로 가고, 마지막 더 보기 뒤에도 본문으로 빠지지 않는다", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<CompareScreen active />));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    let at = shown();
    expect(at).toBeLessThan(N);
    while (more()) {
      const b = more()!;
      act(() => b.focus());
      await act(async () => b.click());
      const a = document.activeElement as HTMLElement;
      expect(focusName()).not.toBe("body");
      expect(a.tagName).toBe("TR");
      expect(a.textContent).toContain(`${at}. 현행 항목`);
      at = shown();
    }
    expect(shown()).toBe(N);
  });
});
