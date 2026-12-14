/** 65차 screens-1: 양식 칸 채우기·눌러 고치기 창이 열린 채 같은 파일이 다른 곳에서 저장되면(한글에서 열어 저장, 동기화 프로그램이 수정 시각만 바꿈)
 *  앱으로 돌아오는 순간 문서 정보를 비우면서 창이 묻지 않고 내려가 넣던 값이 사라졌다. 창은 그대로 두고, 닫은 뒤 다시 읽고 알린다 */
import { hasDom } from "../../test/dom";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const P = "/가온시/신청서.hwpx";
const disk = { mtime: 1000 };
const calls = { info: 0 };
vi.mock("../../lib/rpc", () => ({
  rpc: vi.fn(async (m: string) => {
    if (m === "doc_info") { calls.info++; return { path: P, format: "hwpx", size: 10, mtime_ms: disk.mtime, page_count: 1, warnings: [], encrypted: false }; }
    if (m === "scan_paths") return { files: [{ path: P, name: "신청서.hwpx", format: "hwpx", size: 10, modified: disk.mtime }], skipped: 0, truncated: false };
    if (m === "get_settings") return { org: { name: "가온시", person: "김가온" }, convert: { output_dir: "" } };
    return {};
  }),
  callRaw: vi.fn(async () => ({})),
  errorText: (e: unknown) => String(e), isEngineDead: () => false, isAbort: () => false, onNotify: () => () => {},
  invokeCmd: vi.fn(async () => null), listenEvent: () => () => {},
}));
vi.mock("../../lib/native", () => ({ notifySystem: vi.fn(), pickFiles: vi.fn(async () => []), pickFolder: vi.fn(), pickSavePath: vi.fn() }));
vi.mock("../../hooks/useSidecar", () => ({ useSidecar: () => ({ status: "ready", errorMessage: "", restart: () => {} }) }));
vi.mock("./DocViewer", () => ({ DocViewer: () => null }));
const win = (name: string) => ({ onClose }: { onClose: () => void }) => (
  <div role="dialog" aria-label={name}><input defaultValue="" /><button type="button" onClick={onClose}>창 닫기</button></div>
);
vi.mock("../fill/FillWizard", () => ({ FillWizard: win("양식 채우기") }));
vi.mock("../edit/DocEditor", () => ({ DocEditor: win("눌러 고치기") }));
const { AppProvider, useApp } = await import("../../state/app");
const { DocWorkspace } = await import("./DocWorkspace");

let root: Root | null = null;
const toast = vi.fn();
let app: ReturnType<typeof useApp>;
function Screen() {
  app = useApp();
  return <>{app.docs.map((d) => <DocWorkspace key={d.path} doc={d} active hidden={false} live />)}</>;
}
const settle = async () => { for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(text)) as HTMLButtonElement;
const press = async (text: string) => { await act(async () => button(text).click()); await settle(); };
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const told = () => toast.mock.calls.filter(([m]) => /신청서\.hwpx/.test(String(m)) && /바뀌/.test(String(m)));
const focusBack = async () => { await act(async () => { window.dispatchEvent(new Event("focus")); }); await settle(); };

beforeEach(async () => {
  disk.mtime = 1000; calls.info = 0; toast.mockClear();
  window.matchMedia = (() => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollTo = (() => {}) as never;
  root = createRoot(document.body.appendChild(document.createElement("div")));
  // 앱과 같은 StrictMode: 효과가 붙었다 떼였다 다시 붙어도 창을 붙든 표시가 남아야 한다
  await act(async () => root!.render(<StrictMode><AppProvider toast={toast}><Screen /></AppProvider></StrictMode>));
  await act(async () => app.openDocs([P]));
  await settle();
  await press("고치기");
});
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

describe.skipIf(!hasDom)("채우기·고치기 창이 열린 채 파일이 다른 곳에서 바뀜", () => {
  for (const [open, name] of [["양식 칸 채우기", "양식 채우기"], ["미리보기에서 눌러 고치기", "눌러 고치기"]]) {
    it(`${name}: 창과 넣던 값이 남고, 닫으면 다시 읽고 바뀌었다고 알린다`, async () => {
      await press(open);
      expect(dialog()?.getAttribute("aria-label")).toBe(name);
      dialog()!.querySelector("input")!.value = "김가온";
      const before = calls.info;
      disk.mtime = 2000;
      await focusBack();
      // 편집기 저장 알림·같은 파일 다시 열기도 같은 함수를 부른다
      await act(async () => { window.dispatchEvent(new CustomEvent("kordoc:file-written", { detail: [P] })); });
      await act(async () => app.openDocs([P]));
      await settle();
      expect(dialog()?.querySelector("input")?.value).toBe("김가온");
      expect(calls.info).toBe(before);
      expect(told()).toHaveLength(0);

      await press("창 닫기");
      expect(dialog()).toBeNull();
      expect(calls.info).toBeGreaterThan(before);
      expect(app.docs[0].info?.mtime_ms).toBe(2000);
      expect(told()).toHaveLength(1);
      // 한 번만 알린다
      await focusBack();
      expect(told()).toHaveLength(1);
    });
  }

  it("안 바뀐 파일이면 창을 닫아도 다시 읽지 않고 알리지 않는다", async () => {
    const before = calls.info;
    await press("양식 칸 채우기");
    await press("창 닫기");
    expect(calls.info).toBe(before);
    expect(told()).toHaveLength(0);
  });

  it("창이 없을 때 바뀐 문서는 앞처럼 바로 다시 읽는다", async () => {
    disk.mtime = 3000;
    await focusBack();
    expect(app.docs[0].info?.mtime_ms).toBe(3000);
    expect(told()).toHaveLength(0);
  });
});
