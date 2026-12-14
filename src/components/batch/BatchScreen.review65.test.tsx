/** 65차 여러 파일 화면. rpc 는 실제 것, 엔진 자리는 mock-sidecar
 *  - screens-7: 일괄 작업을 멈추고 다른 할 일로 바꾸면, 앞 일의 늦은 결과가 새 할 일의 줄에 "완료"로 적혔다(가리기를 시작도 안 했는데 1개 완료)
 *  - screens-4: 100개를 넘는 목록에서 실패·확인할 파일이 "더 보기" 뒤에 있으면, 결과는 "2개 실패"라는데 어느 파일인지 보이지 않았다
 *  - screens-6: "그림" 거르기로 고른 BMP 가 목록에서 늘 빠져 어떤 그림 도구에도 넣을 수 없었다 */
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
      // 엔진처럼: BMP 는 pictures 를 준 목록에만
      const got = list.filter((f) => params.pictures === true || !/\.bmp$/i.test(f.path));
      return Promise.resolve({ files: got.map((f) => ({ ...f, name: f.path.split("/").pop(), size: 1 })), skipped: list.length - got.length, truncated: false });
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

describe.skipIf(!hasDom)("100개를 넘는 목록의 실패·확인할 파일", () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => ({ path: `/가온/${i}.hwpx`, format: "hwpx" }));
  const runRedact = async (n: number, item: (i: number) => Record<string, unknown>) => {
    await open("redact", many(n));
    await press(button("시작"));
    const results = many(n).map((f, i) => ({ path: f.path, ok: true, output_path: `/결과/${i}_가림.hwpx`, total: 1, ...item(i) }));
    await act(async () => eng.calls[0].done({ results, output_dir: "/결과" }));
    await settle();
  };

  it("더 보기 뒤에 있어도 까닭과 함께 보이고, 더 보기를 누르면 제자리에 한 번만 보인다", async () => {
    await runRedact(150, (i) => (i === 130 ? { ok: false, error: "열 수 없는 파일입니다" } : i === 141 ? { residual: 2 } : {}));
    expect(document.body.textContent).toContain("149개 완료, 1개 실패");
    expect(document.body.textContent).toContain("열 수 없는 파일입니다");
    const of = (name: string) => rows().filter((r) => r.startsWith(`${name}:`));
    expect(of("130.hwpx")).toEqual(["130.hwpx: 실패"]);
    expect(of("141.hwpx")[0]).toContain("남은 의심 2곳");
    expect(rows()).toHaveLength(102);
    await press(button("50개 더 보기"));
    expect(rows()).toHaveLength(150);
    expect(of("130.hwpx")).toEqual(["130.hwpx: 실패"]);
    // 새로 보인 첫 줄로 초점
    expect(document.activeElement?.closest("li")?.textContent).toContain("100.hwpx");
  });

  it("거기서 빼도 초점이 본문으로 빠지지 않는다", async () => {
    await runRedact(150, (i) => (i === 130 || i === 131 ? { ok: false, error: "열 수 없는 파일입니다" } : {}));
    const x = document.querySelector<HTMLElement>('[aria-label="130.hwpx 빼기"]')!;
    act(() => x.focus());
    await press(x);
    expect(rows().some((r) => r.startsWith("130.hwpx"))).toBe(false);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("131.hwpx 빼기");
  });

  it("아래 목록에서 빼면 모아 둔 줄이 제자리로 내려와도 초점은 바로 다음 줄로 간다", async () => {
    // 100번 파일이 실패해 위에 모여 있다가, 5번을 빼면 아래 100줄 안으로 들어와 위 목록이 사라진다
    await runRedact(150, (i) => (i === 100 ? { ok: false, error: "열 수 없는 파일입니다" } : {}));
    const x = document.querySelector<HTMLElement>('[aria-label="5.hwpx 빼기"]')!;
    act(() => x.focus());
    await press(x);
    expect(rows()).toHaveLength(100);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("6.hwpx 빼기");
  });

  it("모두 실패해도 한 번에 그리는 줄은 늘지 않게 묶는다", async () => {
    await runRedact(2000, () => ({ ok: false, error: "열 수 없는 파일입니다" }));
    expect(rows()).toHaveLength(200);
    expect(document.body.textContent).toContain("1,900개 가운데 100개");
  });
});

describe.skipIf(!hasDom)("BMP 그림", () => {
  const FILES = [{ path: "/가온/현장.bmp", format: "image" }, { path: "/가온/b.jpg", format: "image" }];
  for (const task of ["imgresize", "imgshrink", "imghwpx"]) {
    it(`${task}: 목록에 들어가고 시작하면 엔진에 간다`, async () => {
      await open(task, FILES);
      expect(document.body.textContent).not.toContain("지원하지 않는 파일");
      expect(button("시작").textContent).toContain("(2개)");
      if (task === "imghwpx") return;
      await press(button("시작"));
      expect(eng.calls[0].params.paths).toEqual(["/가온/현장.bmp", "/가온/b.jpg"]);
    });
  }

  it("다른 일에서는 쓰지 않는 형식으로 보이고 보내지 않는다", async () => {
    await open("redact", FILES);
    expect([...document.querySelectorAll(".kd-filerow")][0].textContent).toContain("이 일에는 쓰지 않는 형식");
    await press(button("시작"));
    expect(eng.calls[0].params.paths).toEqual(["/가온/b.jpg"]);
  });
});
