/** 60차 리뷰 L8: 여러 파일 목록에서 키보드로 빼기·모두 빼기를 누르면 누른 단추가 줄과 함께 사라져 초점이 본문(body)으로 빠졌다
 *  (화면 읽기 사용자가 자리를 잃는다). 그 자리에 온 다음 줄의 빼기로, 마지막 줄이었으면 앞 줄로, 다 빠지면 "파일 고르기"로 */
import { hasDom, focusName } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const intent = { nonce: 1, value: { paths: ["/가온"], task: "convert" } };
const app = {
  get batchIntent() { return intent; }, registerDrop: () => () => {}, dragTarget: null, setBadge: () => {},
  ai: null, toast: vi.fn(), settings: { org: {}, convert: { output_dir: "" } }, startCompare: () => {}, startPdf: () => {}, uiMode: "full", openSettings: () => {},
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
const FILES = ["1.hwpx", "2.hwpx", "3.hwpx"].map((name) => ({ path: `/가온/${name}`, name, format: "hwpx", size: 1 }));
const rpc = vi.fn(async (m: string) => {
  if (m === "scan_paths") return { files: FILES, skipped: 0 };
  if (m === "list_printers") return [];
  return {};
});
vi.mock("../../lib/rpc", () => ({ rpc, errorText: (e: unknown) => String(e), isAbort: () => false, onNotify: () => () => {} }));
vi.mock("../../lib/native", () => ({ FILTERS: {}, notifySystem: vi.fn(), pickFiles: vi.fn(async () => []), pickFolder: vi.fn(async () => null) }));
vi.mock("../../lib/quit", () => ({ onQuitGuard: () => () => {} }));
vi.mock("./WatchPanel", () => ({ WatchPanel: () => null }));
vi.mock("../receipt/ReceiptEditor", () => ({ ReceiptEditor: () => null }));
const { BatchScreen } = await import("./BatchScreen");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
const byLabel = (label: string) => [...document.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === label || b.textContent?.trim() === label) as HTMLButtonElement;
/** 키보드로 누른 것처럼: 그 단추에 초점을 두고 누른다 */
const press = async (label: string) => { const b = byLabel(label); act(() => b.focus()); await act(async () => b.click()); await settle(); };

async function open(task: string) {
  intent.value.task = task;
  intent.nonce++;
  Element.prototype.scrollIntoView = () => {};
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<BatchScreen active />));
  await settle();
  expect(byLabel("2.hwpx 빼기")).toBeTruthy();
}

describe.skipIf(!hasDom)("여러 파일 목록에서 뺀 뒤 초점", () => {
  it("줄을 빼면 그 자리에 온 줄, 마지막 줄이면 앞 줄, 다 빼면 파일 고르기", async () => {
    await open("convert");
    await press("2.hwpx 빼기");
    expect(focusName()).toBe("3.hwpx 빼기");
    await press("3.hwpx 빼기");
    expect(focusName()).toBe("1.hwpx 빼기");
    await press("1.hwpx 빼기");
    expect(focusName()).toContain("파일 고르기");
  });

  it("모두 빼기를 누르면 파일 고르기로", async () => {
    await open("convert");
    await press("모두 빼기");
    expect(document.querySelectorAll(".kd-filerow").length).toBe(0);
    expect(focusName()).toContain("파일 고르기");
  });

  it("순서를 정하는 목록(합본 PDF)도 다음 줄, 다 빼면 파일 고르기", async () => {
    await open("bundle");
    await press("1.hwpx 빼기");
    expect(focusName()).toBe("2.hwpx 빼기");
    await press("3.hwpx 빼기");
    expect(focusName()).toBe("2.hwpx 빼기");
    await press("2.hwpx 빼기");
    expect(focusName()).toContain("파일 고르기");
  });
});
