/** 97차 2회 검증: 1회차의 "이미 고른 할 일을 다시 눌러도 결과를 지우지 않는다" 뒤에도 처음부터 다시 하는 길(한 번 더 하기)이 남아 있는지,
 *  그리고 홈의 할 일 카드처럼 파일 없이 다른 할 일로 넘어온 요청: 왼쪽 목록에서 바꿀 때와 달리 앞 일의 결과 카드와 줄 결과가
 *  새 할 일 화면에 그대로 남아, 하지도 않은 일이 "완료"로 보이고 "한 번 더 하기"가 다른 일을 돌렸다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const intent = { nonce: 1, value: { paths: ["/가온"] as string[], task: "imgresize" as string } };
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

describe.skipIf(!hasDom)("끝난 일의 결과와 다른 할 일", () => {
  beforeEach(() => { intent.value = { paths: ["/가온"], task: "imgresize" }; });
  it("같은 할 일을 다시 눌러 결과가 남아도 한 번 더 하기로 처음부터 다시 한다", async () => {
    await finished();
    await press(document.querySelector<HTMLButtonElement>('.kd-tasklist [data-task="imgresize"]')!);
    expect(result()).not.toBe("");
    await press(button("한 번 더 하기"));
    expect(eng.calls.length).toBe(2);
    // 다시 도는 동안 줄은 앞 결과가 아니라 새 실행의 상태다
    expect(rows().some((r) => r.includes("실패"))).toBe(false);
  });

  it("파일 없이 다른 할 일로 넘어오면(홈의 할 일 카드) 앞 일의 결과를 지운다", async () => {
    await finished();
    expect(rows()).toEqual(["a.jpg: 1920×1440", "b.jpg: 실패"]);
    intent.nonce++;
    intent.value = { paths: [], task: "pdf" };
    await act(async () => root!.render(<BatchScreen active />));
    await settle();
    expect(document.querySelector('.kd-tasklist [aria-pressed="true"]')?.getAttribute("data-task")).toBe("pdf");
    expect(result()).toBe("");
    expect(rows().join()).not.toMatch(/1920|실패/);
    expect(button("한 번 더 하기")).toBeUndefined();
  });

  it("같은 할 일로 파일 없이 넘어오면 결과를 그대로 둔다", async () => {
    await finished();
    intent.nonce++;
    intent.value = { paths: [], task: "imgresize" };
    await act(async () => root!.render(<BatchScreen active />));
    await settle();
    expect(rows()).toEqual(["a.jpg: 1920×1440", "b.jpg: 실패"]);
    expect(result()).not.toBe("");
  });
});
