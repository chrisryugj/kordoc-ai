/** 65차 screens-5: 파일마다 엔진을 부르는 일(PDF로·용량 줄이기·나누기·스캔 읽기·표 뽑기·그림만 뽑기, 우클릭 쪽 번호·나누기)에서 한 문서가
 *  엔진을 죽이면, 다시 켜지기 전에 남은 파일이 모두 "실패"로 끝났다(12개 가운데 9개). 그 파일만 실패로 두고 다시 켜진 엔진에서 이어 한다.
 *  rpc·다시 켜기 셈은 실제 것, Rust(manager.rs 의 call·sidecar_start)만 흉내 낸다 */
import "../../test/dom";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FileEntry } from "../../lib/contract";

const STOPPED = "Sidecar error: 문서 엔진이 멈췄습니다(프로세스 종료). 잠시 뒤 다시 시도하세요. 계속되면 앱을 다시 켜세요.";
const HUNG = "Sidecar error: 이 문서를 처리하다 문서 엔진이 멈춰 엔진을 다시 켰습니다. 같은 문서로 다시 하면 또 멈출 수 있습니다. 한글에서 열어 다른 이름으로 저장한 뒤 그 파일로 해 보세요.";
const eng = { up: true, starts: 0, revive: true, killers: [] as string[], hangers: [] as string[], seen: [] as string[], scan: [] as string[] };
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, a: { method: string; params: { path?: string; input_path?: string } }) => {
    if (cmd === "sidecar_start") { eng.starts++; if (eng.revive) setTimeout(() => { eng.up = true; }, 800); return null; }
    if (cmd !== "sidecar_call") return null;
    if (!eng.up) throw STOPPED;
    if (a.method === "ping") return "pong";
    if (a.method === "scan_paths") return { files: eng.scan.map(file), skipped: 0, truncated: false };
    const p = (a.params.path ?? a.params.input_path)!;
    eng.seen.push(p);
    if (eng.killers.includes(p)) { eng.up = false; throw STOPPED; }
    // 멈춤 감시가 다시 켜는 사이: 켜질 때까지 다른 호출은 "프로세스 종료"
    if (eng.hangers.includes(p)) { eng.up = false; setTimeout(() => { eng.up = true; }, 800); throw HUNG; }
    await new Promise((r) => setTimeout(r, 50));
    return a.method === "tables_extract" ? { tables: [{}], output_path: `${p}.xlsx` } : { output_path: `${p}.pdf`, output_dir: "/결과", output_files: [`${p}.hwpx`] };
  },
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
const { runTask } = await import("./runners");
const { runQuick } = await import("../../lib/quick-actions");
const { resetEngineRestarts } = await import("../../lib/engine-restarts");

const file = (path: string): FileEntry => ({ path, name: path.split("/").pop()!, format: path.split(".").pop()!, size: 1 } as FileEntry);
const names = (n: number, ext = "hwpx") => Array.from({ length: n }, (_, i) => `/가온/${i + 1}.${ext}`);
beforeEach(() => { vi.useFakeTimers(); resetEngineRestarts(); Object.assign(eng, { up: true, starts: 0, revive: true, killers: [], hangers: [], seen: [], scan: [] }); });
afterEach(() => { vi.useRealTimers(); });

/** 표 뽑기를 돌리고 줄마다 끝난 상태와 결과(또는 오류 글)를 돌려준다 */
async function tables(paths: string[], ac = new AbortController(), ms = 300_000) {
  const rows = new Map<string, string>();
  let end: unknown;
  void runTask("tables", {
    signal: ac.signal, onProgress: () => {}, files: paths.map(file), opts: { outDir: "/결과", tablesFormat: "xlsx" } as never, setRow: (p, s) => rows.set(p, s.status),
  }).then((r) => { end = r; }, (e: Error) => { end = e; });
  await vi.advanceTimersByTimeAsync(ms);
  return { rows: paths.map((p) => rows.get(p)), end: end as Error & { message: string } };
}

it("엔진을 죽인 파일만 실패하고 나머지는 다시 켜진 엔진에서 이어 한다", async () => {
  const paths = names(12);
  eng.killers = [paths[3]];
  const r = await tables(paths);
  expect(r.rows).toEqual(paths.map((_, i) => (i === 3 ? "fail" : "ok")));
  expect(r.end.message).toContain("11개 완료, 1개 실패");
  // 죽인 파일은 다시 보내지 않는다 (또 죽는다)
  expect(eng.seen.filter((p) => p === paths[3])).toHaveLength(1);
});

it("엔진이 답하지 않아 다시 켜진 경우도 다음 파일은 켜진 뒤에 보낸다", async () => {
  // Rust 가 내는 글 그대로인지 (글이 바뀌면 화면이 못 알아본다)
  expect(readFileSync("src-tauri/src/sidecar/hung.rs", "utf8")).toContain(HUNG.replace("Sidecar error: ", ""));
  const paths = names(4);
  eng.hangers = [paths[1]];
  const r = await tables(paths);
  expect(r.rows).toEqual(["ok", "fail", "ok", "ok"]);
});

it("엔진이 끝내 켜지지 않으면 남은 파일은 실패가 아니라 대기로 두고 까닭을 한 번 알린다", async () => {
  const paths = names(6);
  eng.killers = [paths[2]];
  eng.revive = false;
  const r = await tables(paths);
  expect(r.rows).toEqual(["ok", "ok", "fail", "wait", "wait", "wait"]);
  expect(r.end).toBeInstanceOf(Error);
  expect(r.end.message).toContain("남은 3개는 하지 않았습니다");
  expect(r.end.message).not.toMatch(/프로세스/);
});

it("마지막 파일이 죽였으면 기다리지 않고, 기다리는 동안 멈추기를 누르면 바로 멈춘다", async () => {
  const last = names(3);
  eng.killers = [last[2]];
  eng.revive = false;
  expect((await tables(last, undefined, 500)).end.message).toContain("2개 완료, 1개 실패");
  eng.up = true;
  const paths = names(5).map((p) => p.replace("가온", "나온"));
  eng.killers = [paths[0]];
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 5_000);
  const r = await tables(paths, ac, 7_000);
  expect(r.end.name).toBe("AbortError");
  expect(r.rows).toEqual(["fail", "wait", "wait", "wait", "wait"]);
});

for (const [action, ext] of [["pagenum", "pdf"], ["hwpsplit", "hwpx"]] as const) {
  it(`우클릭 ${action}: 엔진을 죽인 파일만 실패한다`, async () => {
    eng.scan = names(6, ext);
    eng.killers = [eng.scan[1]];
    let r: Awaited<ReturnType<typeof runQuick>> | null = null;
    void runQuick(action, ["/가온"], { signal: new AbortController().signal, keep: [], outDir: "/결과" }).then((x) => { r = x; });
    await vi.advanceTimersByTimeAsync(300_000);
    expect(r!.ok).toBe(5);
    expect(r!.failed.map((f) => f.path)).toEqual([eng.scan[1]]);
  });
}

// 끝내 안 켜지면 통째로 오류로 끝내, 이어 열리는 여러 파일 화면에 된 파일까지 모두 넘어가 시작을 누르면 같은 사본을 또 만들었다
for (const [action, ext] of [["pagenum", "pdf"], ["hwpsplit", "hwpx"], ["tables", "hwpx"]] as const) {
  it(`우클릭 ${action}: 엔진이 끝내 켜지지 않으면 된 것은 된 것으로, 남은 파일만 못 한 것으로 돌려준다`, async () => {
    eng.scan = names(5, ext);
    eng.killers = [eng.scan[2]];
    eng.revive = false;
    let r: Awaited<ReturnType<typeof runQuick>> | Error | null = null;
    void runQuick(action, ["/가온"], { signal: new AbortController().signal, keep: [], outDir: "/결과" }).then((x) => { r = x; }, (e: Error) => { r = e; });
    await vi.advanceTimersByTimeAsync(300_000);
    expect(r).toMatchObject({ ok: 2 });
    expect((r as unknown as Awaited<ReturnType<typeof runQuick>>).failed.map((f) => f.path)).toEqual(eng.scan.slice(2));
    expect((r as unknown as Awaited<ReturnType<typeof runQuick>>).failed[1].error).toContain("하지 않았습니다");
  });
}
