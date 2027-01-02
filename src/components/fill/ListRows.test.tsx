/** 글자로 적은 변수("{{성명}}")와 목록("{{#명단}} … {{/명단}}")이 있는 서식: 양식 채우기 창·서식함·명부로 여러 장의 화면 */
import { focusName, hasDom } from "../../test/dom";
import { act, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ListValue } from "./list-rows";

const LIST = { name: "명단", fields: ["성명", "소속"] };
const roster = { header: ["성 명", "연락처"], rows: [{ row: 2, cells: ["홍가온", "02-0000-0001"] }, { row: 3, cells: [" ", ""] }, { row: 4, cells: ["박하늘", ""] }] };
const entry = { id: "u1", source: "user", name: "교육 명단", category: "명단", format: "hwpx", path: "/앱/templates/u1.hwpx", description: "", has_fields: true, field_count: 2 };
const plan = {
  rows: 5, rejected: [], fields: [{ name: "과정명", column: "과정명" }],
  columns: [{ name: "과정명", fields: ["과정명"], sample: "기록물 교육", groups: 2 }, { name: "성명", fields: [], list: "명단", sample: "홍가온", groups: 5 }, { name: "비고", fields: [], groups: 1 }],
  lists: [{ name: "명단", fields: [{ name: "성명", column: "성명" }, { name: "소속" }] }],
};
let libraryFields: unknown[] = [];
const answers: Record<string, () => unknown> = {
  org_autofill: () => ({ values: {} }),
  roster_read: () => roster,
  list_printers: () => [],
  template_library: () => ({ templates: [entry] }),
  template_analyze: () => ({ strategy: "fill_fields", fields: libraryFields, label_fields: [], vars: true, lists: [LIST] }),
  template_fill: () => ({ output_path: "/작업/교육 명단.hwpx", filled: [], unmatched: [], left: ["과정명"] }),
  mail_merge_plan: () => plan,
  form_schema: () => ({
    success: true, fillable: true, confidence: 1, doc_b64: "AA==", lists: [LIST],
    fields: [
      { label: "과정명", value: "", type: "text", empty: true, row: -1, col: -1, var: "value" },
      { label: "붙임", value: "", type: "text", empty: true, row: -1, col: -1, var: "lines" },
      { label: "비고", value: "", type: "text", empty: true, row: -1, col: -1, var: "condition" },
      { label: "교재 제공", value: "", type: "checkbox", empty: true, row: -1, col: -1, var: "check" },
    ],
  }),
  form_fill: () => ({
    success: true, filled: [{ label: "과정명", value: "기록물 교육", source: "var" }], filled_lists: [{ name: "명단", rows: 2 }], left_vars: ["붙임"],
    unmatched: [], output_path: "", verification: { reparse_ok: true, changed_blocks: 3 },
  }),
};
const call = vi.fn(async (m: string, _p?: Record<string, unknown>) => answers[m]?.() ?? {});
const toast = vi.fn();
const openInEditor = vi.fn(async (_path: string, _o?: unknown) => true);
const app = { ready: true, ai: null, uiMode: "full", dragTarget: null, toast, openSettings: () => {}, settings: { org: { agency: "" }, convert: { output_dir: "" } }, registerDrop: () => () => {} };
vi.mock("../../state/app", () => ({ useApp: () => app }));
vi.mock("../../lib/rpc", () => ({ rpc: call, callRaw: call, errorText: (e: unknown) => (e instanceof Error ? e.message : String(e)), isAbort: () => false }));
vi.mock("../../lib/native", () => ({ FILTERS: { roster: [], hangul: [] }, pickFiles: vi.fn(async () => ["/가온/명부.xlsx"]), pickSavePath: async () => null }));
vi.mock("../../lib/kordoc-preview", () => ({
  KordocPreview: class {
    async open() { return { pageCount: 1 }; }
    async render() { return { text: async () => "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>" }; }
    dispose() {}
  },
}));
vi.mock("../../lib/rhwp", () => ({ b64ToBytes: () => new Uint8Array() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: async () => null }));
vi.mock("../../hooks/useOrgCorpus", () => ({ useOrgCorpus: () => null, useOrgReference: () => undefined }));
vi.mock("../../hooks/useGongmunMeta", () => ({ useGongmunMeta: () => null }));
vi.mock("../create/session", () => ({ useCreate: () => ({ openInEditor }), visibleField: () => true, workingFile: async (n: string) => `/작업/${n}` }));
vi.mock("../create/TemplateWrite", () => ({ TemplateWrite: () => null }));
const { rowsFromRoster, rowsToSend } = await import("./list-rows");
const { ListRows } = await import("./ListRows");
const { FillWizard } = await import("./FillWizard");
const { TemplateLibrary } = await import("../create/TemplateLibrary");
const { MailMergeOptions, MailMergeResult } = await import("../batch/MailMerge");
const { DEFAULT_OPTS, mergeDocsOf } = await import("../batch/tasks");

let root: Root | null = null;
beforeAll(() => { if (hasDom) Element.prototype.scrollIntoView = () => {}; });
beforeEach(() => { call.mockClear(); toast.mockClear(); openInEditor.mockClear(); });
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });
const show = async (el: ReactNode) => {
  root ??= createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(el));
};
const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(text))!;
const press = async (text: string) => { await act(async () => button(text).click()); await settle(); };
const input = (label: string) => document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
const type = (el: HTMLInputElement | HTMLTextAreaElement, v: string) => act(() => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, v);
  el.dispatchEvent(new Event("input", { bubbles: true }));
});
const last = (method: string) => call.mock.calls.filter((c) => c[0] === method).at(-1)?.[1] as Record<string, unknown>;

describe("목록 줄 셈", () => {
  it("빈 줄은 빼고, 손대지 않은 목록은 보내지 않고, 넣을 줄이 없다고 고른 목록은 빈 목록으로 보낸다", () => {
    const lists = [LIST, { name: "경비", fields: ["항목"] }, { name: "장비", fields: ["이름"] }];
    expect(rowsToSend(lists, { 명단: { rows: [{ 성명: "홍가온", 소속: "" }, { 성명: " ", 소속: "" }] }, 경비: { rows: [], none: true }, 장비: { rows: [{ 이름: "" }] } }))
      .toEqual({ 명단: [{ 성명: "홍가온", 소속: "" }], 경비: [] });
  });

  it("명부는 띄어쓰기만 다른 열까지 맞추고, 맞는 열이 없으면 null", () => {
    expect(rowsFromRoster(LIST, roster)).toEqual({ rows: [{ 성명: "홍가온", 소속: "" }, { 성명: "박하늘", 소속: "" }], missing: ["소속"] });
    expect(rowsFromRoster({ name: "경비", fields: ["항목"] }, roster)).toBeNull();
  });

  it("만들 장수: 기준이 없으면 한 장, 있으면 값마다 한 장, 목록에 맞는 열이 없으면 줄마다 한 장", () => {
    expect(mergeDocsOf(plan as never, "")).toBe(1);
    expect(mergeDocsOf(plan as never, "과정명")).toBe(2);
    expect(mergeDocsOf({ ...plan, lists: [{ name: "명단", fields: [{ name: "성명" }] }] } as never, "")).toBe(5);
  });
});

describe.skipIf(!hasDom)("목록 입력", () => {
  const mount = async (start: string[]) => {
    let now: ListValue = { rows: start.map((성명) => ({ 성명, 소속: "" })) };
    const Host = () => { const [value, set] = useState(now); return <ListRows list={LIST} value={value} onChange={(v) => { now = v; set(v); }} />; };
    await show(<Host />);
    return () => now;
  };

  it("더한 줄의 첫 입력으로, 뺀 줄은 그 자리에 온 줄의 빼기로 초점이 간다", async () => {
    const now = await mount(["가", "나", "다"]);
    await press("줄 더하기");
    expect(focusName()).toBe("명단 4번째 줄 성명");
    const del = input("2번째 줄 빼기");
    del.focus();
    await act(async () => del.click());
    await settle();
    expect(now().rows.map((r) => r.성명)).toEqual(["가", "다", ""]);
    expect(focusName()).toBe("2번째 줄 빼기");
  });

  it("명부의 줄을 적어 둔 줄 뒤에 더하고 없는 항목을 알린다", async () => {
    const now = await mount(["김가온", ""]);
    await press("명부에서 줄 가져오기");
    expect(now().rows.map((r) => r.성명)).toEqual(["김가온", "홍가온", "박하늘"]);
    expect(document.body.textContent).toContain("명부에서 2줄을 가져왔습니다. 명부에 없어 비워 둔 항목: 소속");
  });

  it("줄이 많으면 앞 50줄만 그리고 나머지도 들어간다고 알린다", async () => {
    await mount(Array.from({ length: 120 }, (_, i) => `사람${i}`));
    expect(document.querySelectorAll("tbody tr").length).toBe(50);
    expect(document.body.textContent).toContain("나머지 70줄도 문서에 들어갑니다");
    await press("50줄 더 보기");
    expect(document.querySelectorAll("tbody tr").length).toBe(100);
  });
});

describe.skipIf(!hasDom)("양식 채우기 창의 변수와 목록", () => {
  it("변수 종류마다 입력을 달리 두고, 목록 줄을 보내고, 글자가 남는 자리를 알린다", async () => {
    await show(<FillWizard file={{ name: "교육.hwpx", path: "/가온/교육.hwpx" } as never} sidecarCall={call} outputDir="" saveDir="" showToast={toast} onClose={() => {}} onOpenFolder={() => {}} />);
    await settle();
    expect(document.body.textContent).toContain("입력 항목 4개 · 목록 1개");
    expect(document.querySelector('[data-kd-field="붙임"]')?.tagName).toBe("TEXTAREA");
    expect(document.querySelector<HTMLInputElement>('[data-kd-field="비고"]')?.placeholder).toBe("비우면 이 글이 문서에서 빠집니다");
    expect(document.body.textContent).toContain("이 글을 문서에 넣기");
    await press("명부에서 줄 가져오기");
    await settle(900);
    // 값 없이 목록만 넣어도 미리보기에 반영한다
    expect(last("form_fill")).toMatchObject({ values: {}, rows: { 명단: [{ 성명: "홍가온", 소속: "" }, { 성명: "박하늘", 소속: "" }] }, dry_run: true });
    type(document.querySelector<HTMLInputElement>('[data-kd-field="과정명"]')!, "기록물 교육");
    await settle(900);
    expect(last("form_fill").values).toEqual({ 과정명: "기록물 교육" });
    const text = document.body.textContent!;
    expect(text).toContain("칸 1개 채움 · 명단 2줄");
    expect(text).toContain("넣은 곳: {{과정명}} 자리");
    expect(text).toContain("문서에 글자 그대로 남는 자리: {{붙임}}");
  });
});

describe.skipIf(!hasDom)("서식함의 변수 서식", () => {
  it("목록만 있는 서식도 폼을 보인다", async () => {
    libraryFields = [];
    await show(<TemplateLibrary onStyleSample={() => {}} onDraft={() => {}} />);
    await settle();
    expect(button("명부에서 줄 가져오기")).toBeTruthy();
    expect(document.body.textContent).not.toContain("내 기관 정보로 채우기");
  });

  it("켜고 끄는 글과 목록을 화면에서 채워 새 문서를 편집기로 연다", async () => {
    libraryFields = [{ name: "주차 안내", check: true }];
    await show(<TemplateLibrary onStyleSample={() => {}} onDraft={() => {}} />);
    await settle();
    expect(document.body.textContent).toContain("이 글을 문서에 넣기");
    act(() => input("주차 안내").click());
    await press("명부에서 줄 가져오기");
    await press("채워서 편집기로");
    expect(last("template_fill")).toMatchObject({ path: entry.path, values: { "주차 안내": "예" }, rows: { 명단: [{ 성명: "홍가온" }, { 성명: "박하늘" }] }, output_path: "/작업/교육 명단.hwpx" });
    // 편집기는 누름틀만 채운다: 서식 원본이 아니라 채운 문서를 연다
    expect(openInEditor).toHaveBeenCalledWith("/작업/교육 명단.hwpx", { title: "교육 명단", working: true });
    expect(toast).toHaveBeenCalledWith(expect.stringContaining("{{과정명}} 글자가 남아 있습니다"), "info");
  });
});

describe.skipIf(!hasDom)("명부로 여러 장: 목록 양식", () => {
  it("줄 수가 아니라 만들 장수를 보이고, 모을 기준을 고르면 장수를 다시 적는다", async () => {
    const set = vi.fn();
    const opts = { ...DEFAULT_OPTS, templatePath: "/가온/양식.hwpx", dataPath: "/가온/명부.xlsx" };
    await show(<MailMergeOptions opts={opts} set={set} />);
    await settle();
    expect(set).toHaveBeenCalledWith({ mergeRows: 5, mergeDocs: 1 });
    const text = document.body.textContent!;
    expect(text).toContain("명부 5줄 → 문서 1장");
    expect(text).toContain("성명 (명단 목록)");
    expect(text).toContain("명부에 없어 비워 둡니다");
    expect(text).toContain("쓰지 않는 명부 열: '비고'");
    const by = [...document.querySelectorAll("select")].find((s) => s.textContent?.includes("명부 전체를 한 장에"))!;
    expect([...by.options].map((o) => o.textContent)).toEqual(["명부 전체를 한 장에", "과정명마다 한 장 (2장)", "성명마다 한 장 (5장)", "비고마다 한 장 (1장)"]);
    act(() => { by.value = "과정명"; by.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(set).toHaveBeenLastCalledWith({ groupColumn: "과정명", mergeDocs: 2 });
  });

  it("줄마다 값이 달라 넣지 않은 열을 결과에서 알린다", async () => {
    await show(<MailMergeResult message="1장을 만들었습니다" result={{ outputs: ["/가온/가.hwpx"], failed: [], output_dir: "/가온", mixed: ["연락처"] }} />);
    expect(document.body.textContent).toContain("목록 밖의 칸에는 넣지 않은 열: '연락처'");
  });
});
