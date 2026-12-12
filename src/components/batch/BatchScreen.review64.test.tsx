/** 64차 리뷰 M7: 여러 파일 목록은 넣을 때마다(한 번에 2,000개) 합이 늘고 모든 줄을 그렸다(6,000줄에 요소 9만 개).
 *  → 목록 합계 상한 2,000개(넘는 것은 넣지 않고 수를 알림), 한 번에 100줄 + "더 보기"(누른 뒤 초점이 본문으로 빠지지 않게) */
import { hasDom, focusName } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const intent = { nonce: 1, value: { paths: ["/가온/a"], task: "convert" } };
const toast = vi.fn();
const app = {
  get batchIntent() { return intent; }, registerDrop: () => () => {}, dragTarget: null, setBadge: () => {},
  ai: null, toast, settings: { org: {}, convert: { output_dir: "" } }, startCompare: () => {}, startPdf: () => {}, uiMode: "full", openSettings: () => {},
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
/** 폴더마다 다른 파일 n개 */
const filesOf = (dir: string, n: number) => Array.from({ length: n }, (_, i) => ({ path: `${dir}/${i}.hwpx`, name: `${i}.hwpx`, format: "hwpx", size: 1 }));
const rpc = vi.fn(async (m: string, p: { paths?: string[] }) => {
  if (m === "scan_paths") return { files: filesOf(p.paths![0], p.paths![0] === "/가온/c" ? 30 : 2000), skipped: 0, truncated: false };
  if (m === "list_printers") return [];
  return {};
});
vi.mock("../../lib/rpc", () => ({ rpc, errorText: (e: unknown) => String(e), isAbort: () => false, onNotify: () => () => {} }));
const picked = vi.hoisted(() => ({ dir: "" }));
vi.mock("../../lib/native", () => ({ FILTERS: {}, notifySystem: vi.fn(), pickFiles: vi.fn(async () => []), pickFolder: vi.fn(async () => picked.dir) }));
vi.mock("../../lib/quit", () => ({ onQuitGuard: () => () => {} }));
vi.mock("./WatchPanel", () => ({ WatchPanel: () => null }));
vi.mock("../receipt/ReceiptEditor", () => ({ ReceiptEditor: () => null }));
vi.mock("../common/file-menu", () => ({ useFileMenu: () => ({ open: () => {} }) }));
const { BatchScreen } = await import("./BatchScreen");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; toast.mockClear(); });
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith(text)) as HTMLButtonElement | undefined;
const rows = () => document.querySelectorAll(".kd-filerow").length;

async function open() {
  intent.nonce++;
  Element.prototype.scrollIntoView = () => {};
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<BatchScreen active />));
  await settle();
}
const addFolder = async (dir: string) => { picked.dir = dir; await act(async () => button("폴더 추가")!.click()); await settle(); };

describe.skipIf(!hasDom)("여러 파일 목록 2,000개", () => {
  it("처음에는 100줄만 그리고 몇 개 가운데 몇 개인지 알린다", async () => {
    await open();
    const nodes = document.body.querySelectorAll("*").length;
    process.stderr.write(`여러 파일 2,000개 목록 요소 ${nodes}개, 줄 ${rows()}개\n`);
    expect(rows()).toBe(100);
    expect(document.body.textContent).toContain("2,000개 가운데 100개");
    expect(nodes).toBeLessThan(5000);
  });

  it("합계가 2,000개를 넘으면 넘는 것은 넣지 않고 그 수를 알린다", async () => {
    await open();
    await addFolder("/가온/b");
    expect(document.body.textContent).toContain("파일 2,000개");
    expect(document.body.textContent).toContain("2,000개는 넣지 않았습니다");
    expect(toast.mock.calls.some(([m]) => String(m).includes("2,000개는 넣지 않았습니다"))).toBe(true);
    await addFolder("/가온/c");
    expect(document.body.textContent).toContain("파일 2,000개");
    expect(document.body.textContent).toContain("30개는 넣지 않았습니다");
  });

  it("더 보기는 100줄을 더 그리고 새로 보인 첫 줄로 초점을 옮긴다. 마지막 더 보기 뒤에도 본문으로 빠지지 않는다", async () => {
    await open();
    for (let shown = 100; shown < 2000; shown += 100) {
      const more = button("100개 더 보기")!;
      expect(more, `${shown}줄에서 더 보기가 없다`).toBeTruthy();
      act(() => more.focus());
      await act(async () => more.click());
      await settle();
      expect(rows()).toBe(shown + 100);
      expect(focusName()).toBe(`${shown}.hwpx 빼기`);
    }
    expect(button("100개 더 보기")).toBeUndefined();
    expect(focusName()).not.toBe("body");
  });
});
