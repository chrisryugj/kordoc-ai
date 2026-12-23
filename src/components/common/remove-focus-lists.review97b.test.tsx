/** 97차 2회 접근성: 1회차가 고친 AI 입력창·파일 넣는 칸과 같은 꼴의 목록이 더 있었다. 줄의 빼기를 키보드로 누르면
 *  누른 단추가 줄과 함께 사라져 초점이 본문(body)으로 빠졌다: 문서에 묻기의 붙인 문서, 홈 "문서로 할 일"의 넣은 문서,
 *  새로 쓰기 AI 초안·서식 칸 채우기·서식대로 쓰기의 참고 문서, 합치기 차례 창의 줄.
 *  그 자리에 온 줄(마지막이면 앞 줄)의 빼기로, 다 뺐으면 붙이는 단추로 옮긴다 (lib/focus-after-remove 의 함께 쓰는 꼴) */
import { hasDom, focusName } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const FILES = ["/가온/가.hwpx", "/가온/나.hwpx", "/가온/다.hwpx"];
const drops = new Map<string, (p: string[]) => void>();
const app = {
  ready: true, uiMode: "full", docs: [] as unknown[], dragTarget: null, assistantIntent: null as null | { nonce: number; value: { paths: string[] } },
  ai: { configured: true, provider: "openai", is_cloud: false } as { configured: boolean; provider: string; is_cloud: boolean },
  settings: { org: { agency: "", name: "가온시", approval_line: [] }, ai: { local: { base_url: "" }, redact_before_cloud: true } },
  registerDrop: (name: string, fn: (p: string[]) => void) => { drops.set(name, fn); return () => {}; },
  toast: () => {}, openSettings: () => {}, openDocs: () => {}, startBatch: () => {}, startCreate: () => {}, go: () => {},
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
vi.mock("../../state/chats", () => ({ useChats: () => ({ chats: [], busy: false, runningId: null, start: () => {}, stop: () => {}, openChat: () => {} }) }));
vi.mock("./file-menu", () => ({ useFileMenu: () => ({ open: () => {} }) }));
vi.mock("../../lib/rpc", () => ({ rpc: vi.fn(async () => ({ values: {} })), errorText: String, isAbort: () => false }));
vi.mock("../../lib/native", () => ({ FILTERS: { hangul: [] }, pickFiles: vi.fn(async () => FILES), pickFolder: vi.fn(async () => null) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => null) }));
vi.mock("../create/session", () => ({ useCreate: () => ({ openInEditor: async () => true }), workingFile: async (name: string) => `/작업/${name}` }));
vi.mock("../../lib/rhwp", () => ({ b64ToBytes: () => new Uint8Array() }));
vi.mock("../../hooks/useGongmunMeta", () => ({ useGongmunMeta: () => null }));
vi.mock("../../hooks/useOrgCorpus", () => ({ useOrgReference: () => undefined }));
vi.mock("./usePagePreview", () => ({ usePagePreview: () => ({ open: async () => false, error: "", pageCount: 0, sizes: [], pages: {}, need: () => {} }) }));
vi.mock("../workbench/tools/ReviewTool", () => ({ LintList: () => null }));
const { AssistantScreen } = await import("../assistant/AssistantScreen");
const { HomeAgent } = await import("../home/HomeAgent");
const { DraftComposer } = await import("../create/DraftComposer");
const { TemplateForm } = await import("../create/TemplateForm");
const { TemplateWrite } = await import("../create/TemplateWrite");
const { MergeOrderDialog } = await import("../pipeline/MergeOrderDialog");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; app.ai = { configured: true, provider: "openai", is_cloud: false }; app.assistantIntent = null; });
const show = async (el: React.ReactNode) => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(el));
};
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });
const remove = async (name: string) => {
  const b = document.querySelector<HTMLButtonElement>(`button[aria-label="${name} 빼기"]`)!;
  b.focus();
  await act(async () => b.click());
};
const press = async (text: string) => {
  const b = [...document.querySelectorAll("button")].find((x) => x.textContent?.trim() === text)!;
  await act(async () => b.click());
  await settle();
};
/** 가운데 줄 → 그 자리에 온 줄, 마지막 줄 → 앞 줄, 하나 남은 줄 → 다 빠졌을 때 갈 곳 */
const walk = async (last: string) => {
  await remove("나.hwpx");
  expect(focusName()).toBe("다.hwpx 빼기");
  await remove("다.hwpx");
  expect(focusName()).toBe("가.hwpx 빼기");
  await remove("가.hwpx");
  expect(focusName()).toBe(last);
};

describe.skipIf(!hasDom)("목록의 빼기 뒤 초점", () => {
  it("문서에 묻기의 붙인 문서: 다 빼면 문서 붙이기", async () => {
    app.assistantIntent = { nonce: 1, value: { paths: FILES } };
    await show(<AssistantScreen active />);
    await walk("문서 붙이기");
  });

  it("홈 문서로 할 일의 넣은 문서: 다 빼면 문서 고르기", async () => {
    app.ai = { configured: false, provider: "none", is_cloud: false };
    await show(<HomeAgent />);
    await act(async () => drops.get("home")!(FILES));
    await walk("문서 고르기");
  });

  it("AI 초안의 참고 문서: 다 빼면 부탁 글 칸", async () => {
    await show(<DraftComposer seed={{ references: FILES, nonce: 1 }} />);
    await settle();
    await walk("AI에게 부탁할 내용");
  });

  it("서식 칸 채우기의 참고 문서: 다 빼면 참고 문서 붙이기", async () => {
    await show(<TemplateForm name="회신" fields={[{ name: "제목" }]} onFinish={async () => true} finishLabel="편집기로" />);
    await press("참고 문서 붙이기");
    await walk("참고 문서 붙이기");
  });

  it("서식대로 쓰기의 참고 문서: 다 빼면 참고 문서 붙이기", async () => {
    await show(<TemplateWrite path="/서식/보고.hwpx" name="보고.hwpx" />);
    await press("참고 문서 붙이기");
    await walk("참고 문서 붙이기");
  });

  it("합치기 차례 창: 그 자리에 온 줄로, 더 뺄 수 없는 수(둘)가 되면 그 줄의 옮기기 단추로", async () => {
    const files = [...FILES, "/가온/라.hwpx"].map((p) => ({ path: p, name: p.split("/").pop()!, type: "hwpx" }));
    await show(<MergeOrderDialog files={files as never} uniformType="hwpx" outputDir="" onConfirm={() => {}} onCancel={() => {}} />);
    await remove("나.hwpx");
    expect(focusName()).toBe("다.hwpx 빼기");
    // 둘이 남으면 빼기가 모두 꺼진다: 꺼진 단추는 초점을 받지 못한다
    await remove("라.hwpx");
    expect(focusName()).toBe("다.hwpx 끌어서 순서 바꾸기");
  });
});
