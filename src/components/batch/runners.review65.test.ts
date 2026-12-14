/** 65차 screens-3: 문서 수합을 멈춘 뒤 엔진이 그때 읽던 파일을 마저 읽고 알리면, 수합은 읽은 줄을 "하는 중"으로 적어
 *  멈춘 화면에서 그 줄만 계속 돌았다 (63차에서 멈춘 뒤의 끝난 파일 알림을 받게 하면서 생김). rpc 는 실제 것, 엔진 자리는 mock-sidecar */
import { expect, it, vi } from "vitest";
import type { FileEntry } from "../../lib/contract";

type Dispatch = (n: { method: string; params: Record<string, unknown> }) => void;
const eng = { dispatch: null as Dispatch | null, stream: "" };
vi.mock("../../lib/mock-sidecar", () => ({
  mockCall: (method: string, params: Record<string, unknown>, dispatch: Dispatch) => {
    if (method !== "collect_gather") return Promise.resolve({ ok: true });
    eng.dispatch = dispatch;
    eng.stream = String(params.__stream);
    return new Promise(() => {});
  },
}));

const { runTask } = await import("./runners");
const file = (path: string): FileEntry => ({ path, name: path.split("/").pop()!, format: "hwpx", size: 1 } as FileEntry);

it("문서 수합: 멈춘 뒤 늦게 온 읽음 알림은 줄을 하는 중으로 되돌리지 않는다", async () => {
  const ac = new AbortController();
  const rows = new Map<string, { status: string; note?: string; error?: string }>();
  const run = runTask("collect", {
    signal: ac.signal, onProgress: () => {}, files: ["/in/a.hwpx", "/in/b.hwpx", "/in/c.hwpx"].map(file),
    opts: { roster: "", deadline: "", gatherAi: false } as never, setRow: (p, s) => rows.set(p, s),
  }).catch((e: Error) => e.name);
  await vi.waitFor(() => expect(eng.dispatch).not.toBeNull());
  const item = (i: Record<string, unknown>) => eng.dispatch!({ method: "progress", params: { stream: eng.stream, current: 1, total: 4, message: "", item: i } });
  // 도는 동안에는 읽은 줄이 "읽음"으로 남는다
  item({ path: "/in/a.hwpx", ok: true });
  expect(rows.get("/in/a.hwpx")).toEqual({ status: "run", note: "읽음" });
  ac.abort();
  expect(await run).toBe("AbortError");
  item({ path: "/in/b.hwpx", ok: true });
  item({ path: "/in/c.hwpx", ok: false, error: "열 수 없습니다" });
  expect([...rows.values()].map((r) => r.status)).toEqual(["wait", "wait", "fail"]);
});
