/** 61차 L: 문서 수합의 AI 뽑기 진행 막대가 99 → 0 → 100 으로 오갔다 (AI 뽑기가 제 문서 수로 0/n 부터 다시 냈다).
 *  화면에서 진행 비율이 줄지 않게: 낮은 알림은 글과 끝난 파일만 받고 수는 앞 것을 둔다 */
import { describe, expect, it, vi } from "vitest";
import type { FileEntry } from "../../lib/contract";

type P = { current: number; total: number; message: string; item?: unknown };
type Opts = { signal?: AbortSignal; onProgress?: (p: P) => void };
let sent: Opts | null = null;
vi.mock("../../lib/rpc", () => ({
  errorText: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  isAbort: (e: unknown) => e instanceof Error && e.name === "AbortError",
  rpc: (_m: string, _p: unknown, opts: Opts) =>
    new Promise((_resolve, reject) => {
      sent = opts;
      opts.signal?.addEventListener("abort", () => reject(Object.assign(new Error("취소했습니다"), { name: "AbortError" })));
    }),
}));

const { runTask, rising } = await import("./runners");
const file = (path: string): FileEntry => ({ path, name: path.split("/").pop()!, format: "hwpx", size: 1 } as FileEntry);

describe("진행 막대가 뒤로 가지 않게", () => {
  it("rising: 낮은 비율 알림은 글만 받고 수는 앞 것", () => {
    const got: P[] = [];
    const on = rising((p) => got.push(p));
    on({ current: 99, total: 100, message: "모으는 중" });
    on({ current: 0, total: 3, message: "AI로 뽑는 중 0/3", item: { path: "/a" } });
    on({ current: 100, total: 100, message: "끝" });
    expect(got.map((p) => p.current / p.total)).toEqual([0.99, 0.99, 1]);
    expect(got[1]).toEqual({ current: 99, total: 100, message: "AI로 뽑는 중 0/3", item: { path: "/a" } });
  });

  it("문서 수합: AI 뽑기 단계가 0/n 부터 다시 와도 화면 진행은 줄지 않는다", async () => {
    const ac = new AbortController();
    const seen: P[] = [];
    const run = runTask("collect", {
      signal: ac.signal, onProgress: (p) => seen.push(p), files: [file("/in/a.hwpx"), file("/in/b.hwpx")],
      opts: { roster: "", deadline: "", gatherAi: true } as never, setRow: () => {},
    });
    await vi.waitFor(() => expect(sent).not.toBeNull());
    sent!.onProgress!({ current: 2, total: 3, message: "문서 2/2 읽음", item: { path: "/in/b.hwpx", ok: true } });
    sent!.onProgress!({ current: 0, total: 2, message: "AI로 뽑는 중 (0/2)" });
    sent!.onProgress!({ current: 1, total: 2, message: "AI로 뽑는 중 (1/2)" });
    sent!.onProgress!({ current: 3, total: 3, message: "엑셀 쓰는 중" });
    ac.abort();
    await expect(run).rejects.toThrow("취소했습니다");
    const ratios = seen.map((p) => p.current / p.total);
    for (let i = 1; i < ratios.length; i++) expect(ratios[i]).toBeGreaterThanOrEqual(ratios[i - 1]);
    expect(seen.map((p) => p.message)).toContain("AI로 뽑는 중 (1/2)");
  });
});
