/** 66차: 나란히 비교의 PDF 칸이 지나친 범위를 다 받은 뒤에야 멈춘 자리의 쪽을 받았다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const sent = vi.hoisted(() => [] as string[]);
const waiting = vi.hoisted(() => [] as Array<() => void>);
vi.mock("../../lib/rpc", () => ({
  errorText: (e: unknown) => String(e),
  rpc: vi.fn(async (m: string, p: Record<string, unknown>) => {
    if (m !== "render_pages") return {};
    sent.push(String(p.pages));
    await new Promise<void>((r) => waiting.push(r));
    const pages = String(p.pages).split(",").flatMap((x) => { const [a, b] = x.split("-").map(Number); return Array.from({ length: (b ?? a) - a + 1 }, (_, i) => a + i); });
    return { page_count: 300, pages: pages.map((n) => ({ page: n, width: 600, height: 800, data_url: "data:x" })) };
  }),
}));
const hook = vi.hoisted(() => ({ onNeed: undefined as ((n: number[]) => void) | undefined }));
vi.mock("../common/PageStack", () => ({ PageStack: (p: { onNeed?: (n: number[]) => void }) => { hook.onNeed = p.onNeed; return null; } }));
vi.mock("../common/usePagePreview", () => ({ usePagePreview: () => ({ open: async () => false, close: () => {}, error: "", pageCount: 0, sizes: new Float32Array(), pages: {}, need: () => {} }) }));
vi.mock("../../state/app", () => ({ useApp: () => ({ dragTarget: null }) }));
const { ComparePane } = await import("./ComparePane");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });
const settle = async () => { for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };

describe.skipIf(!hasDom)("비교 칸 쪽 받기", () => {
it("지나친 범위는 건너뛰고 멈춘 자리부터", async () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const side = { pages: Array.from({ length: 300 }, () => ({ width: 595, height: 842 })), marks: [] } as never;
  await act(async () => root!.render(<ComparePane id="compare-new" label="비교본" path="/새.pdf" side={side} active={null} onPick={() => {}} scrollTo={null} follow={null} onView={() => {}} onLead={() => {}} zoom="fit" />));
  await settle();
  for (const start of [1, 40, 80, 120, 160, 200]) { await act(async () => { void hook.onNeed!(Array.from({ length: 8 }, (_, i) => start + i)); }); }
  await settle();
  let served = 0;
  while (waiting.length && served < 100) { const r = waiting.shift()!; await act(async () => r()); await settle(); served++; if (sent.some((s) => s.startsWith("200"))) break; }
  const pos = sent.findIndex((s) => s.startsWith("200"));
  // 처음 보낸 1쪽 묶음 다음이 멈춘 자리이고, 지나친 범위(40·80·120·160)는 보내지 않는다
  expect(pos).toBe(1);
  expect(sent.filter((x) => /^(40|80|120|160)/.test(x))).toEqual([]);
});
});
