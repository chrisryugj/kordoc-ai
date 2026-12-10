/** 57차 리뷰 L13(명부): 명부로 여러 장 만들기는 시작을 누르면 확인 없이 명부 줄마다 문서를 만들었다
 *  (명부를 잘못 골랐으면 수백 장). 짝 맞추기가 센 줄 수로 "N장 만듭니다"를 먼저 묻는다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const app = {
  batchIntent: { nonce: 1, value: { paths: [], task: "mailmerge" } }, registerDrop: () => () => {}, dragTarget: null, setBadge: () => {},
  ai: null, toast: vi.fn(), settings: { org: {}, convert: { output_dir: "" } }, startCompare: () => {}, startPdf: () => {}, uiMode: "full", openSettings: () => {},
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
const plan = { rows: 37, columns: [{ name: "성명", fields: ["성명"], sample: "가온이" }], fields: [{ name: "성명", column: "성명" }], rejected: [] };
const rpc = vi.fn(async (m: string) => {
  if (m === "mail_merge_plan") return plan;
  if (m === "mail_merge") return { outputs: [], failed: [], output_dir: "", rejected: [] };
  if (m === "list_printers") return [];
  return {};
});
vi.mock("../../lib/rpc", () => ({ rpc, errorText: (e: unknown) => String(e), isAbort: () => false, onNotify: () => () => {} }));
vi.mock("../../lib/native", () => ({ FILTERS: {}, notifySystem: vi.fn(), pickFiles: vi.fn(async () => ["/가온/명부.xlsx"]), pickFolder: vi.fn(async () => null) }));
vi.mock("../../lib/quit", () => ({ onQuitGuard: () => () => {} }));
vi.mock("./WatchPanel", () => ({ WatchPanel: () => null }));
vi.mock("../receipt/ReceiptEditor", () => ({ ReceiptEditor: () => null }));
const { BatchScreen } = await import("./BatchScreen");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith(label)) as HTMLButtonElement | undefined;
const merged = () => rpc.mock.calls.filter((c) => c[0] === "mail_merge").length;

describe.skipIf(!hasDom)("명부로 여러 장 만들기 시작 확인", () => {
  it("시작을 누르면 만들 장수를 묻고, 취소하면 만들지 않는다", async () => {
    // jsdom 에는 굴리기가 없다
    Element.prototype.scrollIntoView = () => {};
    Element.prototype.scrollTo = () => {};
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<BatchScreen active />));
    await settle();
    await act(async () => { button("명부 고르기")!.click(); });
    await settle();
    await act(async () => { button("시작")!.click(); });
    await settle();
    expect(document.body.textContent).toContain("명부 37줄로 문서 37장을 만듭니다.");
    expect(merged()).toBe(0);
    await act(async () => { button("취소")!.click(); });
    await settle();
    expect(merged()).toBe(0);
    await act(async () => { button("시작")!.click(); });
    await settle();
    await act(async () => { button("37장 만들기")!.click(); });
    await settle();
    expect(merged()).toBe(1);
  });
});
