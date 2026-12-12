/** 64차 리뷰: 엔진은 진행 알림(sendProgress)을 보내는데 화면 호출이 onProgress 를 넘기지 않아 끝없는 막대만 보였다.
 *  일괄 OCR(파일 안 쪽 진행), 명부 여러 장 결과의 "한 파일로 합치기", 여러 파일의 "한 문서로 합치기" */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FileEntry } from "../../lib/contract";
import type { Progress } from "../../lib/rpc";

const intent = { nonce: 1, value: { paths: ["/가온"], task: "merge" } };
const app = {
  get batchIntent() { return intent; }, registerDrop: () => () => {}, dragTarget: null, setBadge: () => {},
  ai: null, toast: vi.fn(), settings: { org: {}, convert: { output_dir: "" } }, startCompare: () => {}, startPdf: () => {}, uiMode: "full", openSettings: () => {},
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
const FILES = ["1.hwpx", "2.hwpx"].map((name) => ({ path: `/가온/${name}`, name, format: "hwpx", size: 1 }));
type Opt = { signal?: AbortSignal; onProgress?: (p: Progress) => void };
const rpc = vi.fn(async (m: string, _p: unknown, o?: Opt): Promise<unknown> => {
  if (m === "scan_paths") return { files: FILES, skipped: 0 };
  if (m === "list_printers") return [];
  if (m === "ocr") {
    o?.onProgress?.({ current: 2, total: 4, message: "2/4쪽 읽는 중" });
    return { success: true, output_path: "/가온/1.md", page_count: 4 };
  }
  if (m === "merge_files") {
    o?.onProgress?.({ current: 1, total: 4, message: "2.hwpx 읽는 중" });
    return new Promise(() => {});
  }
  return {};
});
vi.mock("../../lib/rpc", () => ({ rpc, errorText: (e: unknown) => String(e), isAbort: () => false, onNotify: () => () => {} }));
vi.mock("../../lib/native", () => ({ FILTERS: {}, notifySystem: vi.fn(), pickFiles: vi.fn(async () => []), pickFolder: vi.fn(async () => null) }));
vi.mock("../../lib/quit", () => ({ onQuitGuard: () => () => {}, markWork: () => () => {} }));
vi.mock("./WatchPanel", () => ({ WatchPanel: () => null }));
vi.mock("../receipt/ReceiptEditor", () => ({ ReceiptEditor: () => null }));
vi.mock("../common/file-menu", () => ({ useFileMenu: () => ({ open: () => {} }) }));
vi.mock("../pipeline/MergeOrderDialog", () => ({
  MergeOrderDialog: ({ files, onConfirm }: { files: unknown[]; onConfirm: (f: unknown[], m: string) => void }) => <button type="button" onClick={() => onConfirm(files, "native")}>합치기 확인</button>,
}));
const { runTask } = await import("./runners");
const { MailMergeResult } = await import("./MailMerge");
const { BatchScreen } = await import("./BatchScreen");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim().includes(text)) as HTMLButtonElement;
const bar = () => document.querySelector('[role="progressbar"]');

describe("일괄 OCR", () => {
  it("파일 안 쪽 진행을 파일 수 진행에 얹어 알린다", async () => {
    const seen: Progress[] = [];
    const file = (path: string): FileEntry => ({ path, name: path.split("/").pop()!, format: "pdf", size: 1 } as FileEntry);
    await runTask("ocr", { signal: new AbortController().signal, onProgress: (p) => seen.push(p), files: [file("/가온/1.pdf"), file("/가온/2.pdf")], opts: { outDir: "" } as never, setRow: () => {} });
    const page = seen.find((p) => p.message.includes("2/4쪽 읽는 중"));
    expect(page, "쪽 진행이 화면에 오지 않았다").toBeTruthy();
    expect(page!.message).toContain("1.pdf");
    // 첫 파일의 절반: 2개 중 0.5
    expect(page!.total).toBe(2);
    expect(page!.current).toBeCloseTo(0.5);
  });
});

describe.skipIf(!hasDom)("합치기 진행 막대", () => {
  it("명부 여러 장 결과의 한 파일로 합치기", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<MailMergeResult message="3장을 만들었습니다" result={{ outputs: ["/가온/1.hwpx", "/가온/2.hwpx", "/가온/3.hwpx"], failed: [], output_dir: "/가온", rejected: [] } as never} />));
    await act(async () => button("한 파일로 합치기").click());
    await settle();
    expect(bar()?.getAttribute("aria-valuenow")).toBe("25");
    expect(document.body.textContent).toContain("2.hwpx 읽는 중");
  });

  it("여러 파일의 한 문서로 합치기", async () => {
    Element.prototype.scrollIntoView = () => {};
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<BatchScreen active />));
    await settle();
    await act(async () => button("시작").click());
    await settle();
    await act(async () => button("합치기 확인").click());
    await settle();
    expect(bar()?.getAttribute("aria-valuenow")).toBe("25");
    expect(document.body.textContent).toContain("2.hwpx 읽는 중");
  });
});
