import { describe, expect, it, vi, beforeEach } from "vitest";

const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
let gone = 0;
vi.mock("./rpc", async (orig) => ({
  ...(await orig<typeof import("./rpc")>()),
  rpc: async (method: string, params: Record<string, unknown>) => {
    calls.push({ method, params });
    if (method === "preview_open") return { id: `d${calls.length}`, page_count: 2, sizes: [595, 842, 595, 842] };
    if (method === "preview_pages") {
      // 설치본(Tauri)이 돌려주는 꼴: 앞머리가 붙은 글
      if (gone > 0) { gone--; throw new Error("JSON-RPC error: PREVIEW_GONE: 미리보기를 닫았습니다. 문서를 다시 열어 보세요."); }
      return { pages: [{ page: (params.pages as number[])[0], svg: "<svg/>" }] };
    }
    return { ok: true };
  },
}));

import { KordocPreview } from "./kordoc-preview";

describe("KordocPreview", () => {
  beforeEach(() => { calls.length = 0; gone = 0; });

  it("엔진이 놓은 미리보기(앞머리 붙은 PREVIEW_GONE)는 한 번 다시 열고 그린다", async () => {
    const pv = new KordocPreview();
    await pv.open({ path: "/a.hwpx" });
    gone = 1;
    const blob = await pv.render(0);
    expect(blob.type).toBe("image/svg+xml");
    expect(calls.filter((c) => c.method === "preview_open")).toHaveLength(2);
  });

  it("다시 열어도 또 놓였으면 그대로 실패한다 (끝없이 되풀이하지 않음)", async () => {
    const pv = new KordocPreview();
    await pv.open({ path: "/a.hwpx" });
    gone = 2;
    await expect(pv.render(0)).rejects.toThrow(/PREVIEW_GONE/);
  });
});
