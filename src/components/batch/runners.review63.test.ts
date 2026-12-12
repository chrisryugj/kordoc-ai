/** 63차: 일괄 작업을 멈춘 뒤에도 엔진이 그때 하던 파일은 끝까지 써서 알렸는데(item), 화면은 멈추는 순간 알림 구독을 끊어
 *  그 줄이 "대기"로 남았고 다시 하면 "(2)" 이름으로 또 만들었다. rpc 는 실제 것, 엔진 자리는 mock-sidecar */
import { expect, it, vi } from "vitest";
import type { FileEntry } from "../../lib/contract";

type Dispatch = (n: { method: string; params: Record<string, unknown> }) => void;
const eng = { dispatch: null as Dispatch | null, stream: "", finish: null as ((e: Error) => void) | null };
vi.mock("../../lib/mock-sidecar", () => ({
  mockCall: (method: string, params: Record<string, unknown>, dispatch: Dispatch) => {
    if (method !== "convert_batch") return Promise.resolve({ ok: true });
    eng.dispatch = dispatch;
    eng.stream = String(params.__stream);
    return new Promise((_r, reject) => { eng.finish = reject; });
  },
}));

const { runTask } = await import("./runners");
const file = (path: string): FileEntry => ({ path, name: path.split("/").pop()!, format: "hwpx", size: 1 } as FileEntry);

it("멈춘 뒤 엔진이 끝낸 파일의 알림은 그 줄을 완료로 채운다", async () => {
  const ac = new AbortController();
  const rows = new Map<string, { status: string; output?: string }>();
  const run = runTask("convert", {
    signal: ac.signal, onProgress: () => {}, files: [file("/in/a.hwpx"), file("/in/b.hwpx")],
    opts: { convertFormat: "md" } as never, setRow: (p, s) => rows.set(p, s),
  }).catch((e: Error) => e.name);
  await vi.waitFor(() => expect(eng.dispatch).not.toBeNull());
  expect(rows.get("/in/a.hwpx")?.status).toBe("run");
  ac.abort();
  expect(await run).toBe("AbortError");
  expect(rows.get("/in/a.hwpx")?.status).toBe("wait");
  // 엔진은 멈춤을 받기 전에 a 를 다 써서 알리고, 그다음 멈춤으로 끝난다
  eng.dispatch!({ method: "progress", params: { stream: eng.stream, current: 1, total: 2, message: "a.hwpx 변환 중 (1/2)", item: { path: "/in/a.hwpx", ok: true, output_path: "/out/a.md" } } });
  // 끝난 파일이 아닌 진행 알림은 받지 않는다
  eng.dispatch!({ method: "progress", params: { stream: eng.stream, current: 1, total: 2, message: "b.hwpx 변환 중 (2/2)" } });
  expect(rows.get("/in/a.hwpx")).toMatchObject({ status: "ok", output: "/out/a.md" });
  expect(rows.get("/in/b.hwpx")?.status).toBe("wait");
  eng.finish!(Object.assign(new Error("취소했습니다"), { name: "AbortError" }));
  await new Promise((r) => setTimeout(r, 0));
  // 엔진 응답이 온 뒤의 알림은 더 받지 않는다
  eng.dispatch!({ method: "progress", params: { stream: eng.stream, current: 2, total: 2, message: "", item: { path: "/in/b.hwpx", ok: true, output_path: "/out/b.md" } } });
  expect(rows.get("/in/b.hwpx")?.status).toBe("wait");
});
