/** 65차: 여러 파일 나누기가 조각마다의 알림(책갈피·전자서명을 잃음)을 버리고 "완료"로만 보였다 */

import { expect, it, vi } from "vitest";
import type { FileEntry } from "../../lib/contract";

const LOST = "전자서명이 든 PDF는 결과에서 서명이 풀립니다.";
vi.mock("../../lib/rpc", () => ({
  errorText: (e: unknown) => String(e),
  isAbort: () => false,
  rpc: async (method: string, p: { outputs?: Array<{ name: string }> }) => (method === "pdf_open"
    ? { source: "/in/계약서.pdf", converted: false, secured: false, page_count: 3, pages: [] }
    : { outputs: p.outputs!.map((o) => ({ output_path: `/out/계약서_나누기/${o.name}.pdf`, page_count: 1, bytes: 1, notice: LOST })), secured: [] }),
}));

const { runTask } = await import("./runners");

it("PDF 나누기: 조각마다 같은 알림은 한 번만 경고 줄로", async () => {
  const rows: Record<string, import("./runners").RowState> = {};
  const file = { path: "/in/계약서.pdf", name: "계약서.pdf", format: "pdf", size: 1 } as FileEntry;
  await runTask("split", {
    signal: new AbortController().signal, onProgress: vi.fn(), files: [file], opts: { pdfSplit: "each", outDir: "/out" } as never, setRow: (path, s) => { rows[path] = s; },
  });
  expect(rows[file.path]).toMatchObject({ status: "ok", warn: true, note: `3개로 나눔. ${LOST}` });
});
