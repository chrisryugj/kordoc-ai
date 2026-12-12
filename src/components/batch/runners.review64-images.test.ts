/** 64차: 그림 크기 바꾸기·용량 줄이기에서 모든 그림이 이미 목표 크기 이하라 그대로 둔 경우에도 결과 카드가 "N개 완료"와
 *  원본 폴더를 저장 위치로 보였다. 바꾼 수·그대로 둔 수를 나누고, 저장 위치는 실제로 쓴 파일이 있을 때만 */
import { expect, it, vi } from "vitest";
import type { BatchItemResult, FileEntry } from "../../lib/contract";

let answer: { results: BatchItemResult[]; output_dir: string } = { results: [], output_dir: "" };
vi.mock("../../lib/rpc", () => ({
  errorText: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  isAbort: (e: unknown) => e instanceof Error && e.name === "AbortError",
  rpc: () => Promise.resolve(answer),
}));

const { runTask } = await import("./runners");
type Row = import("./runners").RowState;
const file = (path: string): FileEntry => ({ path, name: path.split("/").pop()!, format: "image", size: 1 } as FileEntry);
const kept = (path: string): BatchItemResult => ({ path, ok: true, note: "이미 1920px 이하라 크기를 그대로 두었습니다 (100×80)" });

async function run(task: "imgresize" | "imgshrink", results: BatchItemResult[]) {
  answer = { results, output_dir: "/사진" };
  const rows: Record<string, Row> = {};
  const out = await runTask(task, {
    signal: new AbortController().signal, onProgress: () => {}, files: results.map((r) => file(r.path)),
    opts: { imgBy: "edge", imgEdge: 1920, imgScale: 50 } as never, setRow: (p, s) => { rows[p] = s; },
  });
  return { out, rows };
}

it("모두 그대로 두면 바꿀 그림이 없다고 하고 저장 위치를 보이지 않는다", async () => {
  const { out, rows } = await run("imgresize", [kept("/사진/a.jpg"), kept("/사진/b.png")]);
  expect(out).toMatchObject({ kind: "files", message: "바꿀 그림이 없습니다(2개 모두 이미 목표 크기 이하라 그대로 두었습니다)", warn: false });
  expect(out).not.toHaveProperty("dir");
  // 줄은 "완료"가 아니라 그대로 둔 까닭만
  expect(rows["/사진/a.jpg"]).toEqual({ status: "wait", note: "이미 1920px 이하라 크기를 그대로 두었습니다 (100×80)" });
});

it("일부만 바꾸면 바꾼 수·그대로 둔 수를 나누고 저장 위치를 보인다", async () => {
  const { out, rows } = await run("imgresize", [
    { path: "/사진/a.jpg", ok: true, output_path: "/사진/a_1920px.jpg", note: "3.0MB → 400KB, 1920×1440" },
    kept("/사진/b.png"),
    { path: "/사진/c.jpg", ok: false, error: "그림을 읽지 못했습니다." },
  ]);
  expect(out).toMatchObject({ kind: "files", message: "1개 바꿈, 1개는 이미 목표 크기 이하라 그대로 둠, 1개 실패", dir: "/사진", warn: true });
  expect(rows["/사진/a.jpg"]).toMatchObject({ status: "ok", output: "/사진/a_1920px.jpg" });
  expect(rows["/사진/b.png"].status).toBe("wait");
});

it("용량 줄이기도 이미 작은 그림만이면 줄일 그림이 없다고 한다", async () => {
  const { out } = await run("imgshrink", [{ path: "/사진/a.jpg", ok: true, note: "이미 작아 줄일 것 없음 (80KB)" }]);
  expect(out).toMatchObject({ message: "줄일 그림이 없습니다(이미 작아 그대로 두었습니다)" });
  expect(out).not.toHaveProperty("dir");
});

it("모두 바꾸면 전처럼 완료 수와 저장 위치", async () => {
  const { out } = await run("imgresize", [{ path: "/사진/a.jpg", ok: true, output_path: "/사진/a_1920px.jpg" }]);
  expect(out).toMatchObject({ message: "1개 완료", dir: "/사진", warn: false });
});
