/** 63차 리뷰 M7: 대조표 보기는 다시 그릴 때마다(저장 단추·"바뀐 곳만 보기") 모든 바뀜 줄의 낱말 차이를 다시 셌다
 *  (바뀐 줄 1,500개에서 처음 1,550ms, 엑셀 저장 한 번에 1,151ms 더). 줄마다 memo, 처음에는 앞 몫만 그린다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const N = 1500;
const words = (n: number, seed: number) => Array.from({ length: n }, (_, i) => `낱말${(i * 7 + seed) % 997}`).join(" ");
const rows = Array.from({ length: N }, (_, id) => {
  const old = words(120, id);
  return { type: "modified" as const, old, new: old.replace("낱말", "개정낱말") };
});
const result = {
  rows, stats: { modified: N, added: 0, removed: 0, unchanged: 0 }, changes: [],
  old: null, new: null, old_why: "쪽이 아주 많은 문서라 나란히 보기를 만들지 않았습니다. 대조표로 보세요.",
};
const app = {
  compareIntent: { nonce: 1, value: { old: "/가온/옛.hwpx", new: "/가온/새.hwpx" } },
  registerDrop: () => () => {}, settings: null, dragTarget: null, toast: vi.fn(),
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
vi.mock("../../lib/rpc", () => ({
  rpc: vi.fn(async (m: string) => (m === "compare_visual" ? result : { output_path: "/가온/새 신구대조표.xlsx" })),
  errorText: (e: unknown) => String(e), isAbort: () => false,
}));
vi.mock("../../lib/native", () => ({ pickFiles: vi.fn(async () => []) }));
vi.mock("./ComparePane", () => ({ ComparePane: () => null }));
const diff = vi.hoisted(() => ({ calls: 0 }));
vi.mock("./wordDiff", async (orig) => {
  const real = await orig<typeof import("./wordDiff")>();
  return { wordDiff: (a: string, b: string) => { diff.calls++; return real.wordDiff(a, b); } };
});
const { CompareScreen } = await import("./CompareScreen");
if (hasDom) Element.prototype.scrollIntoView = () => {};

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

describe.skipIf(!hasDom)("대조표 보기 다시 그리기", () => {
  it("처음에는 앞 몫만 세고, 저장 단추로 다시 그려도 낱말 차이를 다시 세지 않는다", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<CompareScreen active />));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const shown = document.querySelectorAll("table.kd-cmp tbody tr[data-type]").length;
    expect(shown).toBeLessThan(N);
    expect(diff.calls).toBeLessThanOrEqual(shown);
    const first = diff.calls;
    const xlsx = [...document.querySelectorAll("button")].find((b) => b.textContent === "엑셀")!;
    await act(async () => { xlsx.click(); await new Promise((r) => setTimeout(r, 20)); });
    expect(document.body.textContent).toContain("신구대조표.xlsx");
    expect(diff.calls - first).toBe(0);
    // 더 보기로 나머지를 그린다 (그린 줄만 센다)
    const more = () => [...document.querySelectorAll("button")].find((b) => b.textContent === "더 보기");
    while (more()) await act(async () => { more()!.click(); });
    expect(document.querySelectorAll("table.kd-cmp tbody tr[data-type]").length).toBe(N);
    expect(diff.calls).toBe(N);
  }, 60_000);
});
