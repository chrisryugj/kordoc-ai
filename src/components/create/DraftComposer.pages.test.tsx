/** AI 초안의 쪽 수 제한: 한 장 보고는 1쪽이 기본이고, 넘친 초안은 줄인 뒤 한 줄 맞춤을 한다. 줄인 곳을 보이고 되돌릴 수 있다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const app = {
  ready: true, ai: { configured: true, is_cloud: false, provider: "openai" }, docs: [], openSettings: () => {}, toast: vi.fn(),
  settings: { org: { agency: "", name: "가온시", approval_line: [] }, ai: { local: { base_url: "" }, redact_before_cloud: true } },
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
vi.mock("./session", () => ({ useCreate: () => ({ openInEditor: async () => true }), workingFile: async (name: string) => `/작업/${name}` }));
const engine = vi.hoisted(() => ({ pages: null as null | ((p: Record<string, unknown>) => Promise<unknown>) }));
const DRAFT = "# 시설 점검 보고\n\n□ 점검 결과\n  ㅇ 경로당 점검 완료\n  ㅇ 공원 점검 완료";
const SHORT = "# 시설 점검 보고\n\n□ 점검 결과\n  ㅇ 경로당 점검 완료";
const preview = vi.hoisted(() => ({ open: async () => true, error: "", pageCount: 1, sizes: [], pages: {}, need: () => {} }));
const rpc = vi.fn(async (method: string, p: Record<string, unknown>) => {
  if (method === "ai_draft") return { markdown: DRAFT, redacted: 0 };
  if (method === "ai_fit_pages") return engine.pages!(p);
  if (method === "ai_fit_lines") return { markdown: p.markdown, changes: [], remaining: 0 };
  if (method === "generate_hwpx") return { lint: [], preview_hwpx_b64: "AA==" };
  return {};
});
vi.mock("../../lib/rpc", () => ({ rpc, errorText: (e: unknown) => (e instanceof Error ? e.message : String(e)), isAbort: (e: unknown) => (e as Error)?.name === "AbortError" }));
vi.mock("../../lib/native", () => ({ FILTERS: { hangul: [] }, pickFiles: vi.fn(async () => []) }));
vi.mock("../../lib/rhwp", () => ({ b64ToBytes: () => new Uint8Array() }));
vi.mock("../../hooks/useGongmunMeta", () => ({ useGongmunMeta: () => ({ presets: [{ id: "report", label: "보고서" }, { id: "official", label: "기안문" }], agencies: [], kind_presets: { onepage: "report", reply: "official" } }) }));
vi.mock("../../hooks/useOrgCorpus", () => ({ useOrgReference: () => undefined }));
vi.mock("../common/usePagePreview", () => ({ usePagePreview: () => preview }));
vi.mock("../common/PageStack", () => ({ PageStack: () => null }));
vi.mock("../workbench/tools/ReviewTool", () => ({ LintList: () => null }));
const { DraftComposer } = await import("./DraftComposer");

let root: Root | null = null;
beforeEach(() => { preview.pageCount = 1; engine.pages = async () => ({ markdown: SHORT, pages_before: 2, pages: 1, changes: [{ before: "공원 점검 완료", after: "" }] }); });
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; rpc.mockClear(); });

const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(label)) as HTMLButtonElement | undefined;
const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const click = async (label: string) => { await act(async () => { button(label)!.click(); }); await settle(); };
const text = () => (document.querySelector('textarea[aria-label="공문서 글"]') as HTMLTextAreaElement).value;
const goal = () => [...document.querySelectorAll("select")].find((s) => [...s.options].some((o) => o.text === "1쪽 이내"))!;
const methods = () => rpc.mock.calls.map((c) => c[0]).filter((m) => m.startsWith("ai_"));
const show = async (kind: "onepage" | "reply") => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<DraftComposer seed={{ kind, references: ["/가온/점검 계획.hwpx"], nonce: 1 }} />));
  await settle();
};

describe.skipIf(!hasDom)("AI 초안 쪽 수 제한", () => {
  it("한 장 보고는 1쪽으로 초안을 쓰고, 줄인 글로 한 줄 맞춤을 한다", async () => {
    await show("onepage");
    expect(goal().value).toBe("1");
    expect(methods()).toEqual(["ai_draft", "ai_fit_pages", "ai_fit_lines"]);
    expect(rpc.mock.calls.find((c) => c[0] === "ai_draft")![1]).toMatchObject({ kind: "onepage", pages: 1, preset: "report" });
    expect(rpc.mock.calls.find((c) => c[0] === "ai_fit_pages")![1]).toMatchObject({ markdown: DRAFT, pages: 1, preset: "report" });
    expect(rpc.mock.calls.find((c) => c[0] === "ai_fit_lines")![1].markdown).toBe(SHORT);
    expect(text()).toBe(SHORT);
    expect(document.body.textContent).toContain("2쪽에서 1쪽으로 줄임: 1줄 뺌");
    await click("줄인 곳 보기");
    expect([...document.querySelectorAll(".kd-cut-list li")].map((l) => l.textContent)).toEqual(["뺌공원 점검 완료"]);
    await click("줄이기 전으로");
    expect(text()).toBe(DRAFT);
    expect(document.body.textContent).not.toContain("줄임:");
  });

  it("다른 갈래는 제한이 없고, 한 장 보고에서 나오면 제한도 풀린다", async () => {
    await show("reply");
    expect(methods()).toEqual(["ai_draft", "ai_fit_lines"]);
    expect(rpc.mock.calls.find((c) => c[0] === "ai_draft")![1].pages).toBeUndefined();
    await click("한 장 보고");
    expect(goal().value).toBe("1");
    expect(button("짧게")).toBeUndefined();
    await click("민원 답변");
    expect(goal().value).toBe("0");
    expect(button("짧게")).toBeDefined();
  });

  it("다시 줄여도 처음 글로 되돌리고, 제한을 풀어도 줄인 곳이 남는다", async () => {
    preview.pageCount = 2;
    const MID = `${DRAFT}\n  ㅇ 도서관 점검 완료`;
    engine.pages = async () => ({ markdown: MID, pages_before: 3, pages: 2, changes: [{ before: "시장 점검 완료", after: "" }] });
    await show("onepage");
    await settle(700);
    engine.pages = async () => ({ markdown: SHORT, pages_before: 2, pages: 1, changes: [{ before: "공원 점검 완료", after: "" }] });
    await click("1쪽 안으로 줄이기");
    expect(document.body.textContent).toContain("3쪽에서 1쪽으로 줄임: 2줄 뺌");
    const select = goal();
    await act(async () => { select.value = "0"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    await settle();
    expect(goal().value).toBe("0");
    await click("줄이기 전으로");
    expect(text()).toBe(DRAFT);
  });

  it("줄이지 못하면 초안을 그대로 두고 알린다", async () => {
    engine.pages = async () => { throw new Error("AI 연결이 끊겼습니다."); };
    await show("onepage");
    expect(text()).toBe(DRAFT);
    expect(document.body.textContent).toContain("쪽 수를 줄이지 못해 초안은 그대로 두었습니다. AI 연결이 끊겼습니다.");
  });

  it("미리보기가 정한 쪽을 넘으면 줄이기 단추를, 다 빼도 안 되면 할 일을 보인다", async () => {
    preview.pageCount = 2;
    engine.pages = async (p) => ({ markdown: p.markdown, pages_before: 2, pages: 2, changes: [] });
    await show("onepage");
    await settle(700);
    expect(document.body.textContent).toContain("1쪽 이내로 정했는데 지금 2쪽입니다");
    engine.pages = async (p) => ({ markdown: p.markdown, pages_before: 2, pages: 2, changes: [], stuck: true });
    await click("1쪽 안으로 줄이기");
    expect(document.body.textContent).toContain("글을 줄여도 1쪽에 들어가지 않습니다");
    expect(button("1쪽 안으로 줄이기")).toBeUndefined();
  });
});
