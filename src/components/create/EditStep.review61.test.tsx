/** 61차 L: 큰 문서를 한글 편집기로 여는 동안 멈추기가 없었고, "여는 중" 알림이 스튜디오 메뉴·도구 줄을 덮었으며,
 *  빈 편집기의 상태 줄("HWP 파일을 선택해주세요.")과 켜진 되돌리기 단추가 그대로 보였다.
 *  한글 문서를 여는 동안은 편집기를 덮고 멈추기를 두며, PDF 가져오기(편집기 안 창에서 골라야 함)는 덮지 않고 위 줄에 멈추기를 둔다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const toast = vi.fn();
vi.mock("../../state/app", () => ({ useApp: () => ({ settings: null, toast }) }));
const rpc = vi.fn(async (method: string, p?: { path?: string }) => {
  if (method === "editor_server") return { host_url: "http://127.0.0.1:1/host.html" };
  if (method === "doc_info") return { page_count: 3 };
  if (method === "recovery_list") return { entries: [] };
  if (method === "editor_open") return { data_b64: "", name: (p?.path ?? "").split("/").pop(), size: 0, token: "t1", tracked: false };
  return {};
});
vi.mock("../../lib/rpc", () => ({ rpc, errorText: (e: unknown) => (e instanceof Error ? e.message : String(e)), isAbort: (e: unknown) => e instanceof Error && e.name === "AbortError" }));
vi.mock("../../lib/native", () => ({ b64ToBuffer: () => new ArrayBuffer(0), bytesToB64: () => "", pickSavePath: vi.fn() }));
vi.mock("../../lib/quit", () => ({ onQuitGuard: () => () => {} }));
vi.mock("./EditorAssist", () => ({ EditorAssist: () => null }));

/** 편집기 연결 흉내: 열기는 끝나지 않고, 편집기를 내리면(destroy) 그 열기가 실패한다 */
const opened: string[] = [];
let destroyed = 0;
class FakeClient {
  private pend: Array<(e: Error) => void> = [];
  on() { return () => {}; }
  attach(_f: unknown, url: string) { return url; }
  ready() { return Promise.resolve("test"); }
  call(op: string) { return Promise.resolve(op === "state" ? { dirty: false, changeSeq: 0 } : {}); }
  open(_b: Uint8Array, name: string) { opened.push(name); return new Promise<number>((_, reject) => { this.pend.push(reject); }); }
  save() { return Promise.resolve(new Uint8Array()); }
  destroy() { destroyed++; for (const r of this.pend) r(new Error("편집기를 닫았습니다")); this.pend = []; }
}
vi.mock("../../lib/hwp-editor", async () => ({ ...(await vi.importActual<object>("../../lib/hwp-editor")), HwpEditorClient: FakeClient }));

const { CreateProvider, useCreate, OPEN_STOPPED } = await import("./session");
const { EditStep } = await import("./EditStep");

let ctx: ReturnType<typeof useCreate> | null = null;
function Probe() { ctx = useCreate(); return null; }

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; ctx = null; opened.length = 0; destroyed = 0; toast.mockClear(); });

const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
async function waitFor(ok: () => boolean) {
  for (let i = 0; i < 100 && !ok(); i++) await tick();
  expect(ok()).toBe(true);
}
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(label) || b.getAttribute("aria-label") === label) as HTMLButtonElement | undefined;

async function mount() {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<CreateProvider><EditStep visible /><Probe /></CreateProvider>));
}

describe.skipIf(!hasDom)("편집기로 여는 동안", () => {
  it("한글 문서: 편집기를 덮고 멈추기를 두며, 되돌리기를 끈다. 멈추면 편집기를 내리고 실패로 알리지 않는다", async () => {
    await mount();
    let done: Promise<boolean> | null = null;
    act(() => { done = ctx!.openInEditor("/가온/큰 문서.hwpx", { existing: true }); });
    await waitFor(() => opened.length === 1);
    // 덮개가 편집기를 가리고(스튜디오 메뉴 위 작은 알림이 아니다), 여는 문서 이름과 멈추기가 보인다
    const cover = document.querySelector(".kd-editor-cover");
    expect(cover?.textContent).toContain("큰 문서.hwpx");
    expect(cover?.querySelector("button")?.textContent).toContain("멈추기");
    expect(document.querySelector("iframe")?.tabIndex).toBe(-1);
    expect(button("실행 취소")?.disabled).toBe(true);
    expect(button("다시 실행")?.disabled).toBe(true);

    await act(async () => { button("멈추기")!.click(); });
    await act(async () => { await done; });
    // 한글 문서는 세션을 두어 "고치지 않은 그대로" 저장·출력할 수 있다
    expect(await done).toBe(true);
    expect(destroyed).toBeGreaterThan(0);
    expect(ctx!.editorState).toBe("error");
    expect(ctx!.editorError).toBe(OPEN_STOPPED);
    expect(ctx!.busyText).toBe("");
    expect(ctx!.session?.path).toBe("/가온/큰 문서.hwpx");
    expect(document.querySelector(".kd-editor-cover")?.textContent).toContain("문서 열기를 멈췄습니다");
    expect(toast).toHaveBeenCalledWith("문서 열기를 멈췄습니다.", "info");
    expect(toast.mock.calls.some(([m]) => String(m).includes("열지 못했습니다"))).toBe(false);
  });

  it("PDF 가져오기: 편집기를 덮지 않고(가져오기 창에서 골라야 한다) 위 줄에 멈추기, 멈추면 작성 단계로", async () => {
    await mount();
    // 앞서 편집기를 한 번 띄워 둔다 (PDF 는 이미 뜬 편집기 위에서 가져오기 창을 띄운다)
    let first: Promise<boolean> | null = null;
    act(() => { first = ctx!.openInEditor("/가온/앞 문서.hwpx", { existing: true }); });
    await waitFor(() => opened.length === 1);
    await act(async () => { button("멈추기")!.click(); });
    await act(async () => { await first; });

    let done: Promise<boolean> | null = null;
    act(() => { done = ctx!.openInEditor("/가온/스캔.pdf"); });
    await waitFor(() => opened.length === 2 && ctx!.editorState === "ready");
    expect(ctx!.openingPdf).toBe(true);
    expect(document.querySelector(".kd-editor-cover")).toBeNull();
    expect(document.querySelector(".kd-edit-bar")?.textContent).toContain("가져오기 창에서 고르세요");
    expect(button("실행 취소")?.disabled).toBe(true);
    await act(async () => { button("멈추기")!.click(); });
    await act(async () => { await done; });
    expect(await done).toBe(false);
    expect(ctx!.session).toBeNull();
    expect(ctx!.step).toBe("compose");
  });
});
