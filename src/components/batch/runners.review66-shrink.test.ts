/** 66차: 여러 파일 "PDF 용량 줄이기" 가 사본을 만들지 않은 PDF(그림 없음·보안 PDF·이미 한도 안)를 초록 "완료"로 세고, 아무것도 안 만든 폴더를 저장 위치로 보였다 */
import { expect, it, vi } from "vitest";

type Res = { output_path: string | null; before_bytes: number; after_bytes: number; level_used: null; images: number; images_shrunk: number; under_target: boolean | null; text_kept: boolean; note?: string };
const answers = vi.hoisted(() => ({}) as Record<string, Res>);
vi.mock("../../lib/rpc", () => ({
  errorText: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  isAbort: (e: unknown) => e instanceof Error && e.name === "AbortError",
  rpc: async (_m: string, p: { path: string }) => answers[p.path],
}));
vi.mock("../../lib/engine-back", () => ({ engineBack: async () => true, EngineGone: Error, engineGone: () => "" }));

const { runTask } = await import("./runners");
const { DEFAULT_OPTS } = await import("./tasks");
const file = (path: string) => ({ path, name: path.split("/").pop()!, format: "pdf" as const, size: 1 });

it("못 줄인 PDF 는 그대로 둔 줄로, 한도를 아직 넘으면 경고", async () => {
  answers["/a/큰.pdf"] = { output_path: null, before_bytes: 15e6, after_bytes: 15e6, level_used: null, images: 0, images_shrunk: 0, under_target: false, text_kept: true, note: "그림이 없는 PDF라 더 줄일 것이 없습니다. 글과 선만으로도 한도를 넘으면 쪽을 나눠 첨부하세요." };
  answers["/a/보안.pdf"] = { output_path: null, before_bytes: 12e6, after_bytes: 12e6, level_used: null, images: 3, images_shrunk: 0, under_target: false, text_kept: true, note: "보안 설정이 걸렸거나 구조를 읽지 못하는 PDF라 그림을 줄이지 못했습니다." };
  const rows: Record<string, unknown> = {};
  const out = await runTask("shrink", {
    signal: new AbortController().signal, onProgress: () => {}, files: [file("/a/큰.pdf"), file("/a/보안.pdf")],
    opts: { ...DEFAULT_OPTS, shrink: { ...DEFAULT_OPTS.shrink } }, setRow: (p: string, s: unknown) => { rows[p] = s; },
  });
  expect(out).toMatchObject({ kind: "files", message: "0개 완료, 2개는 그대로 둠. 2개는 확인할 것이 있습니다(목록의 경고 줄)", warn: true });
  expect(out).not.toHaveProperty("dir");
  expect(rows["/a/큰.pdf"]).toMatchObject({ status: "wait", warn: true });
});

it("이미 한도 안이라 그대로 두면 저장 위치를 보이지 않는다", async () => {
  answers["/a/작은.pdf"] = { output_path: null, before_bytes: 1e6, after_bytes: 1e6, level_used: null, images: 0, images_shrunk: 0, under_target: true, text_kept: true, note: "이미 한도 10MB 안(1MB)이라 줄이지 않았습니다." };
  const out = await runTask("shrink", {
    signal: new AbortController().signal, onProgress: () => {}, files: [file("/a/작은.pdf")],
    opts: { ...DEFAULT_OPTS, outDir: "/결과" }, setRow: () => {},
  });
  expect(out).toMatchObject({ kind: "files", message: "0개 완료, 1개는 그대로 둠" });
  expect(out).not.toHaveProperty("dir");
  expect(out).not.toHaveProperty("warn");
});
