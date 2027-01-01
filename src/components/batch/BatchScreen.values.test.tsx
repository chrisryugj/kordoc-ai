/** 바뀐 값 맞추기: 바뀔 곳을 먼저 보이고, 뺀 곳은 두고 사본을 만든다. 값을 고친 뒤에는 다시 찾아야 만들 수 있다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const intent = { nonce: 1, value: { paths: ["/가온"] as string[], task: "values" as string } };
const app = {
  get batchIntent() { return { ...intent }; }, registerDrop: () => () => {}, dragTarget: null, setBadge: () => {}, openDocs: () => {},
  ai: null, toast: () => {}, settings: { org: {}, convert: { output_dir: "" } }, startCompare: () => {}, startPdf: () => {}, uiMode: "full", openSettings: () => {},
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
const calls: Array<Record<string, unknown>> = [];
const FILES = [["계획.hwpx", "hwpx"], ["안내.hwp", "hwp"], ["공고.pdf", "pdf"], ["사진.jpg", "image"]].map(([name, format]) => ({ path: `/가온/${name}`, name, format, size: 1 }));
const hit = (at: number, before: string, after: string) => ({ at, before, after, left: "일시", right: "" });
vi.mock("../../lib/mock-sidecar", () => ({
  mockCommand: () => null,
  mockCall: async (method: string, p: { paths: string[]; dry_run?: boolean; except?: unknown[] }) => {
    if (method === "scan_paths") return { files: FILES, skipped: 0, truncated: false };
    if (method === "values_scan") return { values: [{ value: "2027. 3. 13.(토)", kind: "date", docs: 3, count: 5 }], failed: 0 };
    if (method !== "values_replace") return {};
    calls.push(p);
    return {
      output_dir: "/결과",
      results: p.paths.map((path) => (path.endsWith(".pdf")
        ? { path, ok: true, found: 0, hits: [], manual: [{ text: "접수 2027. 3. 13.", reason: "한글 문서와 글 파일만 고칩니다" }] }
        : { path, ok: true, found: 2, hits: [hit(0, "2027. 3. 13.(토)", "2027. 3. 16.(화)"), hit(1, "3월 13일", "3월 16일")], manual: [], ...(p.dry_run ? {} : { output_path: path.replace(/\.(\w+)$/, "_수정.$1"), replaced: 2 }) })),
    };
  },
}));
vi.mock("./WatchPanel", () => ({ WatchPanel: () => null }));
vi.mock("../receipt/ReceiptEditor", () => ({ ReceiptEditor: () => null }));
vi.mock("../common/file-menu", () => ({ useFileMenu: () => ({ open: () => {} }) }));
vi.mock("../../lib/native", () => ({ notifySystem: async () => true, pickFiles: async () => [], pickFolder: async () => null }));
const { BatchScreen } = await import("./BatchScreen");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; calls.length = 0; });
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith(text)) as HTMLButtonElement;
const press = async (b: HTMLElement) => { await act(async () => b.click()); await settle(); };
const type = (side: "from" | "to", v: string) => act(async () => {
  const el = document.querySelector<HTMLInputElement>(`[data-row="0"] [data-side="${side}"]`)!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, v);
  el.dispatchEvent(new Event("input", { bubbles: true }));
});
const result = () => document.querySelector(".kd-batch-result")?.textContent ?? "";
async function open() {
  intent.nonce++;
  Element.prototype.scrollIntoView = () => {};
  Element.prototype.scrollTo = (() => {}) as never;
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<BatchScreen active />));
  await settle();
}

describe.skipIf(!hasDom)("바뀐 값 맞추기", () => {
  it("적은 값의 종류가 다르거나 없는 날짜면 시작하지 못하고 이유를 보인다", async () => {
    await open();
    expect(document.querySelector("#task-block")!.textContent).toBe("바뀐 값을 적으세요.");
    await type("from", "3. 13.");
    await type("to", "14:00");
    expect(document.querySelector("#task-block")!.textContent).toContain("같은 종류");
    await type("to", "2. 30.");
    expect(document.querySelector("#task-block")!.textContent).toContain("없는 날짜");
    expect(button("바뀔 곳 보기").disabled).toBe(true);
    await type("to", "3. 20.");
    expect(button("바뀔 곳 보기").disabled).toBe(false);
  });

  it("문서에서 고른 값이 옛 값 칸에 들어가고, 뺀 곳은 두고 사본을 만든다", async () => {
    await open();
    await press(button("문서에서 고르기"));
    await press(button("2027. 3. 13.(토)"));
    await type("to", "3/16");
    await press(button("바뀔 곳 보기"));
    // 그림은 이 일에 쓰지 않는다
    expect(calls[0]).toMatchObject({ dry_run: true, paths: ["/가온/계획.hwpx", "/가온/안내.hwp", "/가온/공고.pdf"], changes: [{ from: "2027. 3. 13.(토)", to: "3/16" }] });
    expect(result()).toContain("문서 2개에서 바뀔 곳 4곳");
    expect(button("고친 사본 만들기").textContent).toContain("(4곳)");

    const boxes = () => [...document.querySelectorAll<HTMLInputElement>(".kd-values-hits input")];
    await press(boxes()[1]);
    expect(button("고친 사본 만들기").textContent).toContain("(3곳)");
    // 문서째 빼면 그 문서는 만들지 않는다
    await press(document.querySelectorAll<HTMLInputElement>(".kd-values-doc input")[1]);
    expect(button("고친 사본 만들기").textContent).toContain("(1곳)");
    await press(button("고친 사본 만들기"));
    expect(calls[1]).toMatchObject({ paths: ["/가온/계획.hwpx", "/가온/공고.pdf"], except: [{ path: "/가온/계획.hwpx", at: 1, before: "3월 13일" }] });
    expect(calls[1].dry_run).toBeUndefined();
    expect(result()).toContain("고친 사본 1개를 만들었습니다");
    expect(result()).toContain("직접 고칠 곳이 1곳");
    expect(button("바뀔 곳 보기")).toBeTruthy();
  });

  it("찾은 뒤 값을 고치면 앞 값으로 만들지 못하고 다시 찾게 한다", async () => {
    await open();
    await type("from", "2027. 3. 13.");
    await type("to", "2027. 3. 16.");
    await press(button("바뀔 곳 보기"));
    expect(button("고친 사본 만들기")).toBeTruthy();
    await type("to", "2027. 3. 17.");
    expect(button("고친 사본 만들기")).toBeUndefined();
    expect(document.querySelector(".kd-batch-go")!.textContent).toContain("다시 찾으세요");
  });
});
