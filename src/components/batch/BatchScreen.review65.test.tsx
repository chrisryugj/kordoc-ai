/** 65차 여러 파일 화면. rpc 는 실제 것, 엔진 자리는 mock-sidecar
 *  - screens-7: 일괄 작업을 멈추고 다른 할 일로 바꾸면, 앞 일의 늦은 결과가 새 할 일의 줄에 "완료"로 적혔다(가리기를 시작도 안 했는데 1개 완료) */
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
type Dispatch = (n: { method: string; params: Record<string, unknown> }) => void;
type Call = { method: string; params: Record<string, unknown>; send: (item: unknown) => void; done: (r: unknown) => void };
const eng = { files: [] as Array<{ path: string; format: string }>, calls: [] as Call[] };
vi.mock("../../lib/mock-sidecar", () => ({
  mockCommand: () => null,
  mockPickFiles: () => ["/가온/더"],
  mockCall: (method: string, params: Record<string, unknown>, dispatch: Dispatch) => {
    if (method === "scan_paths") {
      const list = (params.paths as string[])[0] === "/가온/더" ? [{ path: "/가온/더.jpg", format: "image" }] : eng.files;
      return Promise.resolve({ files: list.map((f) => ({ ...f, name: f.path.split("/").pop(), size: 1 })), skipped: 0, truncated: false });
    }
    if (!/_batch$/.test(method)) return Promise.resolve({});
    return new Promise((done) => eng.calls.push({ method, params, done, send: (item) => dispatch({ method: "progress", params: { stream: params.__stream, current: 1, total: 3, message: "", item } }) }));
  },
}));
vi.mock("./WatchPanel", () => ({ WatchPanel: () => null }));
vi.mock("../receipt/ReceiptEditor", () => ({ ReceiptEditor: () => null }));
vi.mock("../common/file-menu", () => ({ useFileMenu: () => ({ open: () => {} }) }));
const { BatchScreen } = await import("./BatchScreen");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; eng.calls.length = 0; });
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith(text)) as HTMLButtonElement;
const press = async (b: HTMLElement) => { await act(async () => b.click()); await settle(); };
const rows = () => [...document.querySelectorAll(".kd-filerow")].map((r) => `${r.querySelector(".kd-row-title")!.textContent}: ${r.querySelector(".kd-status")!.textContent!.trim()}`);
const goText = () => document.querySelector(".kd-batch-go-msg")?.textContent ?? "";

async function open(task: string, files: typeof eng.files) {
  eng.files = files;
  intent.nonce++;
  intent.value = { paths: ["/가온"], task };
  Element.prototype.scrollIntoView = () => {};
  Element.prototype.scrollTo = (() => {}) as never;
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<BatchScreen active />));
  await settle();
}
const PHOTOS = ["a", "b", "c"].map((n) => ({ path: `/가온/${n}.jpg`, format: "image" }));

describe.skipIf(!hasDom)("멈춘 일의 늦은 결과", () => {
  const stopFirst = async () => {
    await open("imgresize", PHOTOS);
    await press(button("시작"));
    expect(rows()[0]).toBe("a.jpg: 하는 중");
    await press(button("멈추기"));
    expect(rows()[0]).toBe("a.jpg: 대기");
    return () => act(async () => { eng.calls[0].send({ path: "/가온/a.jpg", ok: true, output_path: "/결과/a_1920px.jpg", note: "1920×1440" }); });
  };

  it("같은 일을 보고 있으면 만든 파일의 줄을 완료로 채운다", async () => {
    const late = await stopFirst();
    await late();
    expect(rows()[0]).toBe("a.jpg: 1920×1440");
    expect(goText()).toContain("완료 1");
  });

  it("다른 할 일로 바꿨으면 새 할 일의 줄에 적지 않는다", async () => {
    const late = await stopFirst();
    await press(document.querySelector<HTMLElement>('[data-task="redact"]')!);
    await late();
    expect(rows()).toEqual(["a.jpg: 대기", "b.jpg: 대기", "c.jpg: 대기"]);
    expect(goText()).not.toContain("완료");
  });

  it("바꾼 할 일을 시작한 뒤에 와도 그 일의 줄을 덮지 않는다", async () => {
    const late = await stopFirst();
    await press(document.querySelector<HTMLElement>('[data-task="redact"]')!);
    await press(button("시작"));
    await late();
    expect(rows()[0]).toBe("a.jpg: 하는 중");
  });

  it("파일을 더 넣어 줄을 비운 뒤에도 적지 않는다", async () => {
    const late = await stopFirst();
    await press(button("파일 추가"));
    await late();
    expect(rows()).toEqual(["a.jpg: 대기", "b.jpg: 대기", "c.jpg: 대기", "더.jpg: 대기"]);
  });
});
