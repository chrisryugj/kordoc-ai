/** 97차 7회: 여러 파일 한꺼번에의 결과 글이 천이 넘는 수를 쉼표 없이 적었다("1200쪽짜리 합본", "1234건 가림").
 *  같은 수를 문서 보기는 "약 1,200쪽", 개인정보 가리기 도구는 "1,234건을 가린 사본"으로 적는다 */
import { expect, it, vi } from "vitest";

const answers = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../lib/rpc", () => ({
  errorText: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  isAbort: (e: unknown) => e instanceof Error && e.name === "AbortError",
  rpc: async (m: string) => answers[m],
}));
vi.mock("../../lib/engine-back", () => ({ engineBack: async () => true, EngineGone: Error, engineGone: () => "" }));

const { runTask } = await import("./runners");
const { DEFAULT_OPTS } = await import("./tasks");
const file = (path: string) => ({ path, name: path.split("/").pop()!, format: "pdf" as const, size: 1 });
const env = (rows: Record<string, unknown> = {}) => ({
  signal: new AbortController().signal, onProgress: () => {}, files: [file("/a/1.pdf"), file("/a/2.pdf")],
  opts: { ...DEFAULT_OPTS }, setRow: (p: string, s: unknown) => { rows[p] = s; },
});

it("합본 쪽 수는 천 단위 쉼표로", async () => {
  answers.bundle_pdf = { output_path: "/a/합본.pdf", page_count: 1200, failed: [], warnings: [] };
  expect(await runTask("bundle", env())).toMatchObject({ kind: "single", message: "1,200쪽짜리 합본을 만들었습니다" });
});

it("가린 건수는 천 단위 쉼표로", async () => {
  answers.redact_batch = { output_dir: "/결과", results: [{ ok: true, path: "/a/1.pdf", output_path: "/결과/1_가림.pdf", total: 1234 }, { ok: true, path: "/a/2.pdf", output_path: "/결과/2_가림.pdf", total: 7 }] };
  const rows: Record<string, { note?: string }> = {};
  await runTask("redact", env(rows));
  expect(rows["/a/1.pdf"]?.note).toBe("1,234건 가림");
  expect(rows["/a/2.pdf"]?.note).toBe("7건 가림");
});
