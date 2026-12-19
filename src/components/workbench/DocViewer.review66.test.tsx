/** 66차: PDF·그림 미리보기가 스크롤로 지나친 범위를 차례로 다 그린 뒤에야 멈춘 자리의 쪽을 그렸다 */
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
    // a single engine worker: each request waits its turn
    await new Promise<void>((r) => waiting.push(r));
    const pages = String(p.pages).split(",").flatMap((x) => { const [a, b] = x.split("-").map(Number); return Array.from({ length: (b ?? a) - a + 1 }, (_, i) => a + i); });
    return { page_count: 300, pages: pages.map((n) => ({ page: n, width: 600, height: 800, data_url: "data:x" })) };
  }),
}));
const hook = vi.hoisted(() => ({ onNeed: undefined as ((n: number[]) => void) | undefined }));
vi.mock("../common/PageStack", () => ({ PageStack: (p: { onNeed?: (n: number[]) => void }) => { hook.onNeed = p.onNeed; return null; } }));
vi.mock("../../state/app", () => ({ useApp: () => ({ openDocs: () => {} }) }));
const { DocViewer } = await import("./DocViewer");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });
const settle = async () => { for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };

describe.skipIf(!hasDom)("PDF 미리보기 쪽 받기", () => {
  it("지나친 범위는 건너뛰고 멈춘 자리부터", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    const doc = { path: "/스캔.pdf", name: "스캔.pdf", format: "pdf" as const };
    const info = { path: "/스캔.pdf", name: "스캔.pdf", format: "pdf", size: 1, page_count: 300, has_layout: true, warnings: [], encrypted: false } as never;
    await act(async () => root!.render(<DocViewer doc={doc} info={info} scrollTo={null} live onPageCount={() => {}} />));
    await settle();
    // PageStack reports visible pages each time the user pauses while scrolling down
    for (const start of [1, 40, 80, 120, 160, 200]) { await act(async () => { void hook.onNeed!(Array.from({ length: 8 }, (_, i) => start + i)); }); }
    await settle();
    // engine answers requests one by one, in the order they were sent
    let served = 0;
    while (waiting.length && served < 100) { const r = waiting.shift()!; await act(async () => r()); await settle(); served++; if (sent.some((s) => s.startsWith("200"))) break; }
    const pos = sent.findIndex((s) => s.startsWith("200"));
    // 처음 보낸 1쪽 묶음 다음이 멈춘 자리(200쪽)이고, 지나친 범위(40·80·120·160)는 보내지 않는다
    expect(pos).toBe(1);
    expect(sent.filter((x) => /^(40|80|120|160)/.test(x))).toEqual([]);
  });
});
