/** 61차 L: 낱장 인쇄에 멈추기·진행 표시가 없었고(큰 문서는 인쇄용 PDF 를 만드는 데 오래 걸린다), 기관 정책이 Edge·Chrome 실행을
 *  막은 PC 에 "Edge나 Chrome을 설치하세요"라고 했다. 진행과 멈추기를 보이고, 엔진이 나눠 준 막힘 오류(BROWSER_BLOCKED)는 인쇄에 맞는 할 일로 */
import { hasDom } from "../../../test/dom";
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

type Opts = { signal?: AbortSignal; onProgress?: (p: { current: number; total: number; message: string }) => void };
const engineText = readFileSync(new URL("../../../../node-sidecar/src/core/export/chromium.ts", import.meta.url), "utf-8");
const BLOCKED = /export const BROWSER_BLOCKED = '([^']+)'/.exec(engineText)?.[1] ?? "";
const NO_BROWSER = /export const NO_BROWSER = '([^']+)'/.exec(engineText)?.[1] ?? "";
let printReply: (opts: Opts) => Promise<unknown> = async () => ({ failed: [] });
const rpc = vi.fn(async (method: string, _p: unknown, opts: Opts = {}) => {
  if (method === "list_printers") return [{ name: "복합기", isDefault: true }];
  if (method === "print_files") return printReply(opts);
  return {};
});
vi.mock("../../../lib/rpc", () => ({
  rpc, errorText: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  isAbort: (e: unknown) => e instanceof Error && e.name === "AbortError",
}));
vi.mock("../../../state/app", () => ({ useApp: () => ({ uiMode: "easy", toast: () => {} }) }));
vi.mock("../../common/file-menu", () => ({ useFileMenu: () => ({ open: () => {} }) }));
const { PrintTool } = await import("./PrintTool");
const { PRINT_BLOCKED, BROWSER_BLOCKED_HEAD, printErrorText } = await import("../../../lib/print-errors");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; rpc.mockClear(); });
const flush = async () => { for (let i = 0; i < 10; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(label));

async function mountAndPrint() {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<PrintTool doc={{ path: "/가온/보고.hwpx", name: "보고.hwpx" } as never} info={{ format: "hwpx", page_count: 40 } as never} />));
  await flush();
  await act(async () => button("인쇄")!.click());
  await flush();
}

describe.skipIf(!hasDom)("낱장 인쇄", () => {
  it("인쇄용 PDF 를 만드는 동안 진행과 멈추기를 보이고, 멈추면 엔진에도 멈춤을 보낸다", async () => {
    let sent: Opts = {};
    printReply = (opts) => new Promise((_, reject) => {
      sent = opts;
      opts.signal?.addEventListener("abort", () => reject(Object.assign(new Error("취소했습니다"), { name: "AbortError" })));
    });
    await mountAndPrint();
    await act(async () => { sent.onProgress?.({ current: 1, total: 4, message: "인쇄할 PDF를 만드는 중 (10/40쪽)" }); });
    expect(document.body.textContent).toContain("인쇄할 PDF를 만드는 중 (10/40쪽) (25%)");
    expect(sent.signal).toBeDefined();
    await act(async () => button("멈추기")!.click());
    await flush();
    expect(sent.signal!.aborted).toBe(true);
    expect(document.body.textContent).toContain("멈췄습니다");
  });

  it("기관 정책이 막은 PC 는 설치 안내가 아니라 한글에서 열어 인쇄하라고", async () => {
    expect(BLOCKED.startsWith(BROWSER_BLOCKED_HEAD)).toBe(true);
    printReply = async () => ({ failed: [{ path: "/가온/보고.hwpx", reason: BLOCKED }] });
    await mountAndPrint();
    expect(document.body.textContent).toContain(PRINT_BLOCKED);
    expect(document.body.textContent).not.toContain("설치");
    expect(button("한글에서 열기")).toBeDefined();
    // 브라우저가 정말 없는 PC 는 엔진 문장(설치 안내) 그대로
    expect(printErrorText(NO_BROWSER)).toBe(NO_BROWSER);
    expect(NO_BROWSER).toContain("설치");
  });
});
