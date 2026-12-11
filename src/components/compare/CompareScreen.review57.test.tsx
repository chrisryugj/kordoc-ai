/** 57차 리뷰 M7: 비교 화면의 바뀐 곳 목록은 N·P 를 누를 때마다(고른 줄이 바뀜) 모든 줄의 낱말 차이를 다시 셌다
 *  (바뀐 곳 2,000개·줄당 120낱말이면 한 번에 0.5초). 줄 부품을 memo 로 두어 고른 줄이 바뀌면 그 줄만 다시 그린다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const N = 2000;
const words = (n: number, seed: number) => Array.from({ length: n }, (_, i) => `낱말${(i * 7 + seed) % 997}`).join(" ");
const changes = Array.from({ length: N }, (_, id) => {
  const old = words(30, id);
  return { id, type: "modified" as const, old, new: old.replace("낱말", "개정낱말"), old_page: 1, new_page: 1, old_y: 0, new_y: 0 };
});
const result = {
  rows: [], stats: { modified: N, added: 0, removed: 0, unchanged: 0 }, changes,
  old: { pages: 1, marks: [] }, new: { pages: 1, marks: [] },
};

const app = {
  compareIntent: { nonce: 1, value: { old: "/가온/옛.hwpx", new: "/가온/새.hwpx" } },
  registerDrop: () => () => {}, settings: null, dragTarget: null, toast: vi.fn(),
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
vi.mock("../../lib/rpc", () => ({ rpc: vi.fn(async () => result), errorText: (e: unknown) => String(e), isAbort: () => false }));
vi.mock("../../lib/native", () => ({ pickFiles: vi.fn(async () => []) }));
vi.mock("./ComparePane", () => ({ ComparePane: () => null }));
const diff = vi.hoisted(() => ({ calls: 0 }));
vi.mock("./wordDiff", async (orig) => {
  const real = await orig<typeof import("./wordDiff")>();
  return { wordDiff: (a: string, b: string) => { diff.calls++; return real.wordDiff(a, b); } };
});
const { CompareScreen } = await import("./CompareScreen");
// jsdom 에는 굴리기가 없다
if (hasDom) Element.prototype.scrollIntoView = () => {};

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

describe.skipIf(!hasDom)("비교 화면 바뀐 곳 목록", () => {
  it("표에서 칸을 옮긴 글은 같은 제목 행을 빼고 원본과 비교본을 구분한다", async () => {
    const first = changes[0];
    changes[0] = { ...first, old: "대상 │ 제외\n성인 · 청소년 │ 아동", new: "대상 │ 제외\n성인 │ 청소년 · 아동" };
    try {
      root = createRoot(document.body.appendChild(document.createElement("div")));
      await act(async () => root!.render(<CompareScreen active />));
      const row = document.querySelector(".kd-cmp-item-text")!;
      expect(row.querySelector("del")?.textContent).toBe("성인 · 청소년 │ 아동");
      expect(row.querySelector("ins")?.textContent).toBe("성인 │ 청소년 · 아동");
      expect(row.textContent).toContain("비교본");
    } finally { changes[0] = first; }
  });

  it("N 을 눌러 고른 줄을 옮겨도 모든 줄의 낱말 차이를 다시 세지 않는다", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<CompareScreen active />));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(document.querySelectorAll(".kd-cmp-item").length).toBe(N);
    const first = diff.calls;
    expect(first).toBeGreaterThanOrEqual(N);
    const press = () => act(async () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyN", bubbles: true })); });
    const t = performance.now();
    for (let i = 0; i < 5; i++) await press();
    const ms = performance.now() - t;
    console.log(`N 다섯 번: 낱말 차이 ${diff.calls - first}번, ${Math.round(ms)}ms`);
    expect(document.querySelector(".kd-cmp-item[aria-current]")?.textContent?.startsWith("5")).toBe(true);
    // 고른 줄과 앞 줄만 다시 그린다 (한 번에 두 줄)
    expect(diff.calls - first).toBeLessThanOrEqual(10);
  }, 60_000);
});
