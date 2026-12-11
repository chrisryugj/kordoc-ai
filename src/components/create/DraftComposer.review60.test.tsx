/** 60차 리뷰 M2: 초안 2단계(표기법 고쳐 쓰기)에서 멈추면 화면에 다듬기 전 토큰 글(가림 ● 그대로·날짜 줄이 번호 문단으로 깨지는 꼴)이
 *  남고 그 글로 한글 문서를 만들었다. 엔진이 2단계 전에 보낸 다듬은 첫 초안(ai_replace)으로 바꿔 둔다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const app = {
  ready: true, ai: { configured: true, is_cloud: false, provider: "openai" }, docs: [], openSettings: () => {}, toast: vi.fn(),
  settings: { org: { agency: "", name: "가온시", approval_line: [] }, ai: { local: { base_url: "" }, redact_before_cloud: true } },
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
const openInEditor = vi.fn(async () => true);
vi.mock("./session", () => ({ useCreate: () => ({ openInEditor }), workingFile: async (name: string) => `/작업/${name}` }));
type Opts = { signal?: AbortSignal; onToken?: (t: string) => void; onReplace?: (t: string) => void };
const engine = vi.hoisted(() => ({ draft: null as null | ((o: Opts) => Promise<unknown>), fit: null as null | (() => Promise<unknown>) }));
const rpc = vi.fn(async (method: string, _p: Record<string, unknown>, o: Opts = {}) => {
  if (method === "ai_draft") return engine.draft!(o);
  if (method === "ai_fit_lines") return engine.fit!();
  if (method === "generate_hwpx") return _p.output_path ? { output_path: _p.output_path } : { lint: [], preview: [] };
  return {};
});
vi.mock("../../lib/rpc", () => ({ rpc, errorText: (e: unknown) => (e instanceof Error ? e.message : String(e)), isAbort: (e: unknown) => (e as Error)?.name === "AbortError" }));
vi.mock("../../lib/native", () => ({ FILTERS: { hangul: [] }, pickFiles: vi.fn(async () => []) }));
vi.mock("../../lib/rhwp", () => ({ b64ToBytes: () => new Uint8Array() }));
vi.mock("../../hooks/useGongmunMeta", () => ({ useGongmunMeta: () => null }));
vi.mock("../../hooks/useOrgCorpus", () => ({ useOrgReference: () => undefined }));
const preview = { open: async () => false, error: "", pageCount: 0, sizes: [], pages: {}, need: () => {} };
vi.mock("../common/usePagePreview", () => ({ usePagePreview: () => preview }));
vi.mock("../workbench/tools/ReviewTool", () => ({ LintList: () => null }));
const { DraftComposer } = await import("./DraftComposer");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; rpc.mockClear(); });

const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(label)) as HTMLButtonElement;
const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const SEED = { kind: "reply" as const, references: ["/가온/받은공문.hwpx"], nonce: 1 };

const RAW = "# 체육대회 참가 회신\n\n2026. 10. 5.\n\n1. 참가 인원을 회신합니다. 문의: 010-●●●●-6789";
const FIRST = "# 체육대회 참가 회신\n\n2026\\. 10. 5.\n\n1. 참가 인원을 회신합니다. 문의: 010-2345-6789";

describe.skipIf(!hasDom)("60차 M2: 초안 고쳐 쓰기에서 멈춤", () => {
  it("엔진이 보낸 다듬은 첫 초안을 들고 있다가 그 글로 한글 문서를 만든다", async () => {
    engine.draft = (o) => new Promise((_res, rej) => {
      o.onToken?.(RAW);
      o.onReplace?.(FIRST);
      o.signal?.addEventListener("abort", () => rej(Object.assign(new Error("멈췄습니다"), { name: "AbortError" })));
    });
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<DraftComposer seed={SEED} />));
    await settle();
    await act(async () => { button("멈추기").click(); });
    await settle();
    expect((document.querySelector('textarea[aria-label="공문서 글"]') as HTMLTextAreaElement).value).toBe(FIRST);
    expect(document.body.textContent).not.toContain("중간까지 받은 글");
    expect(document.body.textContent).toContain("표기법 고쳐 쓰기는 하지 못했습니다");
    await act(async () => { button("한글 문서로 만들어 편집하기").click(); });
    await settle();
    const made = rpc.mock.calls.find((c) => c[0] === "generate_hwpx" && c[1].output_path);
    expect(made?.[1].markdown).toBe(FIRST);
  });

  it("L1: 초안 뒤 한 줄 맞춤이 실패하면 알리고 초안은 그대로 둔다", async () => {
    engine.draft = async () => ({ markdown: FIRST, redacted: 0 });
    engine.fit = async () => { throw new Error("AI 답을 읽지 못했습니다. 다시 시도하세요."); };
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<DraftComposer seed={{ ...SEED, nonce: 3 }} />));
    await settle();
    expect(rpc.mock.calls.some((c) => c[0] === "ai_fit_lines")).toBe(true);
    expect(document.body.textContent).toContain("한 줄 맞춤을 하지 못해 초안은 그대로 두었습니다. AI 답을 읽지 못했습니다.");
    expect((document.querySelector('textarea[aria-label="공문서 글"]') as HTMLTextAreaElement).value).toBe(FIRST);
  });

  it("첫 초안을 받기 전에 멈추면 중간까지 받은 글이라고 알린다", async () => {
    engine.draft = (o) => new Promise((_res, rej) => {
      o.onToken?.("# 체육대회 참가");
      o.signal?.addEventListener("abort", () => rej(Object.assign(new Error("멈췄습니다"), { name: "AbortError" })));
    });
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<DraftComposer seed={{ ...SEED, nonce: 2 }} />));
    await settle();
    await act(async () => { button("멈추기").click(); });
    await settle();
    expect(document.body.textContent).toContain("중간까지 받은 글");
  });
});
