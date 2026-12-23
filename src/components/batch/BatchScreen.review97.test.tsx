/** 97차 여러 파일 화면. rpc 는 실제 것, 엔진 자리는 mock-sidecar
 *  - 일이 끝난 뒤 왼쪽 목록에서 이미 고른 할 일을 다시 누르면 결과 카드와 줄마다 적힌 결과(만든 파일·실패 까닭)가 말없이 지워졌다.
 *    다른 할 일로 바꿀 때 앞 결과를 지우는 처리가 같은 할 일을 눌러도 돌았다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const intent = { nonce: 1, value: { paths: ["/가온"], task: "imgresize" as string } };
const app = {
  get batchIntent() { return { ...intent }; }, registerDrop: () => () => {}, dragTarget: null, setBadge: () => {},
  ai: null, toast: () => {}, settings: { org: {}, convert: { output_dir: "" } }, startCompare: () => {}, startPdf: () => {}, uiMode: "full", openSettings: () => {},
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
type Call = { method: string; done: (r: unknown) => void };
const eng = { files: [] as Array<{ path: string; format: string }>, calls: [] as Call[] };
vi.mock("../../lib/mock-sidecar", () => ({
  mockCommand: () => null,
  mockCall: (method: string) => {
    if (method === "scan_paths") return Promise.resolve({ files: eng.files.map((f) => ({ ...f, name: f.path.split("/").pop(), size: 1 })), skipped: 0, truncated: false });
    if (!/_batch$/.test(method)) return Promise.resolve({});
    return new Promise((done) => eng.calls.push({ method, done }));
  },
}));
vi.mock("./WatchPanel", () => ({ WatchPanel: () => null }));
vi.mock("../receipt/ReceiptEditor", () => ({ ReceiptEditor: () => null }));
vi.mock("../common/file-menu", () => ({ useFileMenu: () => ({ open: () => {} }) }));
vi.mock("../../lib/native", () => ({ notifySystem: async () => true, pickFiles: async () => [], pickFolder: async () => null }));
const { BatchScreen } = await import("./BatchScreen");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; eng.calls.length = 0; });
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith(text)) as HTMLButtonElement;
const press = async (b: HTMLElement) => { await act(async () => b.click()); await settle(); };
const rows = () => [...document.querySelectorAll(".kd-filerow")].map((r) => `${r.querySelector(".kd-row-title")!.textContent}: ${r.querySelector(".kd-status")!.textContent!.trim()}`);
const result = () => document.querySelector(".kd-batch-result")?.textContent ?? "";

const PHOTOS = ["a", "b"].map((n) => ({ path: `/가온/${n}.jpg`, format: "image" }));
async function finished() {
  eng.files = PHOTOS;
  intent.nonce++;
  Element.prototype.scrollIntoView = () => {};
  Element.prototype.scrollTo = (() => {}) as never;
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<BatchScreen active />));
  await settle();
  await press(button("시작"));
  await act(async () => {
    eng.calls[0].done({ output_dir: "/결과", results: [
      { path: "/가온/a.jpg", ok: true, output_path: "/결과/a_1920px.jpg", note: "1920×1440" },
      { path: "/가온/b.jpg", ok: false, error: "그림을 읽지 못했습니다. 파일이 손상됐는지 확인하세요." },
    ] });
  });
  await settle();
}

describe.skipIf(!hasDom)("끝난 일의 결과", () => {
  it("이미 고른 할 일을 다시 눌러도 결과 카드와 줄의 결과가 남는다", async () => {
    await finished();
    expect(rows()).toEqual(["a.jpg: 1920×1440", "b.jpg: 실패"]);
    expect(result()).toContain("1개 완료, 1개 실패");
    await press(document.querySelector<HTMLElement>('[data-task="imgresize"]')!);
    expect(rows()).toEqual(["a.jpg: 1920×1440", "b.jpg: 실패"]);
    expect(result()).toContain("1개 완료, 1개 실패");
  });

  it("다른 할 일로 바꾸면 앞 결과를 지운다 (그대로)", async () => {
    await finished();
    await press(document.querySelector<HTMLElement>('[data-task="imgshrink"]')!);
    expect(rows()).toEqual(["a.jpg: 대기", "b.jpg: 대기"]);
    expect(result()).toBe("");
  });
});
