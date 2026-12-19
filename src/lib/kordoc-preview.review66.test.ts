/** 66차: 쪽을 받는 사이 엔진이 죽으면 PREVIEW_GONE 처럼 한 번 다시 열고 다시 묻는다 (그대로 던져 그 문서 미리보기가 rhwp 로 넘어가 남았다) */
import { describe, expect, it, vi } from "vitest";

const calls: string[] = [];
let dead = 1;
vi.mock("./rpc", () => ({
  errorText: (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^JSON-RPC error:\s*/, ""),
  isEngineDead: (e: unknown) => /프로세스 종료/.test(String(e)),
  rpc: vi.fn(async (m: string) => {
    calls.push(m);
    if (m === "preview_open") return { id: `doc-${calls.length}`, page_count: 2, sizes: [595, 842, 595, 842] };
    if (m === "preview_pages") {
      if (dead > 0) { dead--; throw "프로세스 종료됨"; }
      return { pages: [{ svg: "<svg/>" }] };
    }
    return {};
  }),
}));
const { KordocPreview } = await import("./kordoc-preview");

describe("엔진이 죽은 뒤 쪽 받기", () => {
  it("다시 열고 그 쪽을 받는다", async () => {
    const kp = new KordocPreview();
    await kp.open({ path: "/a.hwpx" });
    const blob = await kp.render(0);
    expect(blob.size).toBeGreaterThan(0);
    expect(calls.filter((c) => c === "preview_open")).toHaveLength(2);
  });
  it("다시 열어도 또 죽으면 한 번만 하고 던진다", async () => {
    dead = 2;
    calls.length = 0;
    const kp = new KordocPreview();
    await kp.open({ path: "/b.hwpx" });
    await expect(kp.render(0)).rejects.toBeTruthy();
    expect(calls.filter((c) => c === "preview_open")).toHaveLength(2);
  });
});
