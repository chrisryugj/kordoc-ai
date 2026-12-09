/** 49차 리뷰: 같은 이름 파일의 알림 줄(경로로 찾기)·명부 한꺼번에 인쇄의 멈추기·프린터 목록을 못 읽었을 때 기본 프린터로 보내기 */

import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { FileEntry } from "../../lib/contract";

const NOTE = "원본대로 그리지 못해 다른 방식으로 만든 PDF입니다.";
vi.mock("../../lib/rpc", () => ({
  errorText: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  isAbort: (e: unknown) => e instanceof Error && e.name === "AbortError",
  rpc: async (m: string, p: { files?: string[]; paths?: string[] }) => {
    // b 폴더의 보고서만 다른 방식으로 그렸다 (엔진 꼴: warnings 는 "이름: 알림", file_notes 는 경로와 함께)
    const notes = { warnings: [`보고서.hwpx: ${NOTE}`], file_notes: [{ path: "/in/b/보고서.hwpx", note: NOTE }] };
    if (m === "print_files") return { queued: p.files!.length, jobIds: ["j1", "j2"], failed: [], ...notes };
    if (m === "bundle_pdf") return { output_path: "/out/합본.pdf", page_count: 2, failed: [], ...notes };
    throw new Error(m);
  },
}));

const { runTask } = await import("./runners");
type Row = import("./runners").RowState;
const file = (path: string): FileEntry => ({ path, name: path.split("/").pop()!, format: "hwpx", size: 1 } as FileEntry);
const files = [file("/in/a/보고서.hwpx"), file("/in/b/보고서.hwpx")];

describe("U1. 다른 폴더의 같은 이름 파일", () => {
  for (const task of ["print", "bundle"] as const) {
    it(`${task === "print" ? "한꺼번에 인쇄" : "합본 PDF"}: 알림이 그 파일 줄에만 붙는다`, async () => {
      const rows: Record<string, Row> = {};
      await runTask(task, { signal: new AbortController().signal, onProgress: () => {}, files, opts: { printer: "", pageNumbers: false, watermark: "", outDir: "" } as never, setRow: (p, s) => { rows[p] = s; } });
      expect(Object.entries(rows).filter(([, s]) => s.warn).map(([p]) => p)).toEqual(["/in/b/보고서.hwpx"]);
      expect(rows["/in/b/보고서.hwpx"].note).toContain(NOTE);
    });
  }
});

describe("U2. 명부로 여러 장의 한꺼번에 인쇄 (화면 글 검사: DOM 시험 도구가 없다)", () => {
  it("print_files 에 멈춤 신호·진행 알림을 넘기고, 진행 표시에 진행률과 멈추기가 있다", () => {
    const src = readFileSync(new URL("./MailMerge.tsx", import.meta.url), "utf-8");
    const call = src.split("\n").find((l) => l.includes('rpc("print_files"')) ?? "";
    const working = /<Working label="프린터로 보내는 중"[^>]*\/>/.exec(src)?.[0] ?? "";
    expect({ signal: /\{ signal, onProgress \}/.test(call), stop: /onCancel=/.test(working), progress: /progress=/.test(working) }).toEqual({ signal: true, stop: true, progress: true });
  });
});

describe("U3. 프린터 목록을 못 읽었을 때 (화면 글 검사)", () => {
  const screen = readFileSync(new URL("./BatchScreen.tsx", import.meta.url), "utf-8");
  const options = readFileSync(new URL("./PrintOptions.tsx", import.meta.url), "utf-8");
  const engine = readFileSync(new URL("../../../node-sidecar/src/core/print/index.ts", import.meta.url), "utf-8");

  it("서무 도구 인쇄를 막지 않고 기본 프린터로 보낸다고 알린다 (작업대·명부 인쇄와 같게)", () => {
    expect(/task === "print" && !opts\.printer \?/.test(screen)).toBe(false);
    expect(/task === "print" && !opts\.printer && !opts\.printDefault \?/.test(screen)).toBe(true);
    expect(/if \(error\)[^\n]*기본 프린터/.test(options)).toBe(true);
    expect(/catch\([^\n]*onDefault\(true\)/.test(options)).toBe(true);
  });

  it("오류 줄에 같은 앞말이 두 번 나오지 않는다", () => {
    expect(engine).toMatch(/throw new Error\('프린터 목록을 읽지 못했습니다/);
    expect(options).not.toMatch(/프린터 목록을 읽지 못했습니다: \{error\}/);
  });
});
