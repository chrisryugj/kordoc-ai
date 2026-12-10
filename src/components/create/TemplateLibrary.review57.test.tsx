/** 57차 리뷰 M9·L13(서식함): 서식함에서 연 칸 채우기 도우미가 사본 파일 이름(내부 id "a1b2c3d4.hwpx")을 서식 이름으로 썼다
 *  (제목 "양식 채우기: a1b2c3d4.hwpx", 저장 이름 "a1b2c3d4_채움.hwpx"). 서식 등록은 진행 표시가 없고 끌어 놓기가 겹쳐 돌았다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let drop: ((paths: string[]) => void) | null = null;
const app = {
  ready: true, dragTarget: null, toast: vi.fn(), openSettings: () => {}, settings: { org: { agency: "" }, convert: { output_dir: "" } },
  registerDrop: (key: string, fn: (paths: string[]) => void) => { if (key === "templates") drop = fn; return () => {}; },
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
const entry = { id: "a1b2c3d4", source: "user", name: "출장 신청서", category: "신청서", format: "hwpx", path: "/앱/templates/a1b2c3d4.hwpx", description: "", has_fields: true, field_count: 3 };
const adds = vi.hoisted(() => ({ pending: [] as Array<() => void> }));
const rpc = vi.fn(async (method: string, _p?: unknown) => {
  if (method === "template_library") return { templates: [entry] };
  if (method === "template_analyze") return { strategy: "fill_labels", fields: [], label_fields: [{ label: "성명" }] };
  if (method === "template_add") return new Promise((r) => adds.pending.push(() => r({ id: "user:1" })));
  return {};
});
vi.mock("../../lib/rpc", () => ({ rpc, errorText: (e: unknown) => String(e), callRaw: vi.fn(), isAbort: () => false }));
vi.mock("../../lib/native", () => ({ FILTERS: { hangul: [] }, pickFiles: vi.fn(async () => []) }));
vi.mock("../../hooks/useOrgCorpus", () => ({ useOrgCorpus: () => null, useOrgReference: () => undefined }));
vi.mock("../../hooks/useGongmunMeta", () => ({ useGongmunMeta: () => null }));
vi.mock("./session", () => ({ useCreate: () => ({ openInEditor: vi.fn() }), visibleField: () => true, workingFile: async (n: string) => n }));
vi.mock("./TemplateWrite", () => ({ TemplateWrite: () => null }));
const wizard = vi.hoisted(() => ({ props: null as null | { file: { name: string } } }));
vi.mock("../fill/FillWizard", () => ({ FillWizard: (p: { file: { name: string } }) => { wizard.props = p; return null; } }));
const { TemplateLibrary } = await import("./TemplateLibrary");

let root: Root | null = null;
beforeEach(() => { app.toast.mockClear(); rpc.mockClear(); adds.pending.length = 0; wizard.props = null; });
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(label)) as HTMLButtonElement;

async function mount() {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<TemplateLibrary onStyleSample={() => {}} onDraft={() => {}} />));
  await settle();
}

describe.skipIf(!hasDom)("서식함", () => {
  it("칸 채우기 도우미에 서식 이름을 넘긴다 (사본 파일 이름이 아니라)", async () => {
    await mount();
    await act(async () => { button("칸 채우기 도우미").click(); });
    expect(wizard.props?.file.name).toBe("출장 신청서.hwpx");
  });

});
