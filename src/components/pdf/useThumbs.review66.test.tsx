/** 66차: PDF 작업 쪽 그림 받기가 지나친 쪽 청을 줄에 남기고 낮은 쪽 번호부터 받아, 5,000쪽을 훑고 멈춘 자리의 그림이 맨 나중에 왔다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

const asked = vi.hoisted(() => [] as string[]);
vi.mock("../../lib/rpc", () => ({
  rpc: vi.fn(async (_m: string, p: { pages: string }) => {
    asked.push(p.pages);
    await new Promise((r) => setTimeout(r, 5));
    const [a, b] = p.pages.split("-").map(Number);
    return { page_count: 5000, pages: Array.from({ length: (b ?? a) - a + 1 }, (_, i) => ({ page: a + i, data_url: "data:x" })) };
  }),
}));
const { useThumbs } = await import("./useThumbs");

let api: ReturnType<typeof useThumbs> | null = null;
function Probe() { api = useThumbs(216); return null; }

describe.skipIf(!hasDom)("쪽 그림 받기 차례", () => {
  it("지나친 쪽은 거두고, 지금 보이는 쪽을 먼저 받는다", async () => {
    asked.length = 0;
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    act(() => root.render(<Probe />));
    // 스크롤하며 잠깐 보였다 사라진 쪽
    for (let p = 1; p <= 2000; p++) api!.want("/큰.pdf", p);
    for (let p = 1; p <= 2000; p++) api!.unwant("/큰.pdf", p);
    // 멈춘 자리(끝)에 보이는 쪽
    for (let p = 4961; p <= 5000; p++) api!.want("/큰.pdf", p);
    await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
    expect(asked[0]).toBe("4961-5000");
    expect(asked.some((x) => /^(?:[1-9]|[1-9]\d{1,2}|1\d{3}|2000)-/.test(x))).toBe(false);
    act(() => root.unmount());
  });

  it("거두지 않아도 가장 늦게 청한 쪽부터", async () => {
    asked.length = 0;
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    act(() => root.render(<Probe />));
    for (let p = 1; p <= 400; p++) api!.want("/다른.pdf", p);
    for (let p = 961; p <= 1000; p++) api!.want("/다른.pdf", p);
    await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
    expect(asked[0]).toBe("961-1000");
    act(() => root.unmount());
  });
});
