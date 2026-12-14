/** 65차 screens-2: 서식함에서 칸을 채우다 다른 서식을 누르거나(접수함의 "서식으로 회신 쓰기"도) 완전 종료하면 친 내용이 묻지 않고 사라졌다.
 *  한 번 연 서식은 숨겨 두고 살려 두고, 문서로 만들지 않은 값이 있으면 끄기 전에 묻는다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canQuit } from "../../lib/quit";

const app = {
  ready: true, ai: null, uiMode: "full", dragTarget: null, toast: vi.fn(), openSettings: () => {}, registerDrop: () => () => {},
  settings: { org: { agency: "" }, convert: { output_dir: "" } },
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
const entry = (id: string, name: string) => ({ id, template: id, source: "builtin", name, category: "기안문", format: "hwpx", description: "", has_fields: true, field_count: 2 });
const rpc = vi.fn(async (method: string, _p?: unknown) => {
  if (method === "template_library") return { templates: [entry("draft", "일반기안문"), entry("short", "간이기안문"), { ...entry("blank", "빈 기안문"), source: "starter", category: "보고서" }] };
  if (method === "template_fields") return { fields: [{ name: "제목" }, { name: "본문", multiline: true }] };
  if (method === "org_autofill") return { values: {} };
  if (method === "template_fill") return { output_path: "/작업/a.hwpx" };
  if (method === "template_starter") return { output_path: "/작업/b.hwpx" };
  return {};
});
vi.mock("../../lib/rpc", () => ({ rpc, errorText: (e: unknown) => String(e), callRaw: vi.fn(), isAbort: () => false }));
vi.mock("../../lib/native", () => ({ FILTERS: { hangul: [] }, pickFiles: vi.fn(async () => []) }));
vi.mock("../../hooks/useOrgCorpus", () => ({ useOrgCorpus: () => null, useOrgReference: () => undefined }));
vi.mock("../../hooks/useGongmunMeta", () => ({ useGongmunMeta: () => null }));
const openInEditor = vi.fn(async () => true);
vi.mock("./session", () => ({ useCreate: () => ({ openInEditor }), visibleField: () => true, workingFile: async (n: string) => n }));
vi.mock("../fill/FillWizard", () => ({ FillWizard: () => null }));
const { TemplateLibrary } = await import("./TemplateLibrary");

let root: Root | null = null;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const shown = <T extends Element>(sel: string) => [...document.querySelectorAll<T>(sel)].filter((e) => !e.closest("[hidden]"));
const button = (label: string) => shown<HTMLButtonElement>("button").find((b) => b.textContent?.trim().startsWith(label))!;
const press = async (label: string) => { await act(async () => button(label).click()); await settle(); };
const box = (name: string) => shown<HTMLInputElement | HTMLTextAreaElement>("input, textarea").find((e) => e.getAttribute("aria-label") === name)!;
const type = async (name: string, v: string) => act(async () => {
  const el = box(name);
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, v);
  el.dispatchEvent(new Event("input", { bubbles: true }));
});
const render = (focus?: { id: string; nonce: number }) => act(async () => root!.render(<TemplateLibrary focus={focus} onStyleSample={() => {}} onDraft={() => {}} />));
/** 완전 종료를 눌러 본다: 물음이 떴으면 그 글과 함께 취소를 고른다 */
const quit = async () => {
  let ok: boolean | null = null;
  const asked = canQuit().then((v) => { ok = v; });
  await settle();
  const dialog = document.querySelector('[role="dialog"]')?.textContent ?? "";
  if (dialog) await press("취소");
  await asked;
  return { ok, dialog };
};

beforeEach(async () => {
  openInEditor.mockClear(); openInEditor.mockImplementation(async () => true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await render();
  await settle();
});
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

describe.skipIf(!hasDom)("서식함에서 친 값", () => {
  it("다른 서식을 눌렀다 돌아와도 남아 있다 (아래 고정 줄은 보이는 서식 하나만)", async () => {
    await type("제목", "직원 체육대회 개최 계획");
    await type("본문", "1. 관련: 총무과-1234");
    await press("간이기안문");
    expect(box("제목").value).toBe("");
    expect(document.querySelectorAll(".kd-actionbar")).toHaveLength(1);
    await press("일반기안문");
    expect(box("제목").value).toBe("직원 체육대회 개최 계획");
    expect(box("본문").value).toBe("1. 관련: 총무과-1234");
    expect(document.body.textContent).toContain("직접 입력");
  });

  it("다른 화면이 넘긴 서식으로 바뀌어도 남아 있다", async () => {
    await type("제목", "직원 체육대회 개최 계획");
    await render({ id: "short", nonce: 1 });
    await settle();
    expect(box("제목").value).toBe("");
    await press("일반기안문");
    expect(box("제목").value).toBe("직원 체육대회 개최 계획");
  });

  it("문서로 만들지 않은 값이 있으면 완전 종료 전에 어느 서식인지 묻는다. 다른 서식을 보고 있어도 묻는다", async () => {
    expect((await quit()).ok).toBe(true);
    await type("제목", "직원 체육대회 개최 계획");
    await press("간이기안문");
    const q = await quit();
    expect(q.ok).toBe(false);
    expect(q.dialog).toContain("일반기안문");
  });

  it("편집기로 넘긴 뒤에는 묻지 않고, 넘기지 못했거나 그 뒤 또 고쳤으면 묻는다", async () => {
    await type("제목", "직원 체육대회 개최 계획");
    openInEditor.mockImplementationOnce(async () => false);
    await press("채워서 편집기로");
    expect((await quit()).ok).toBe(false);
    await press("채워서 편집기로");
    expect((await quit()).ok).toBe(true);
    await type("본문", "1. 관련");
    expect((await quit()).ok).toBe(false);
  });

  it("AI 에게 적은 부탁 글도 남고, 편집기로 넘긴 서식은 다시 고르면 빈칸부터다", async () => {
    app.ai = { configured: true } as never;
    await render();
    await type("문서 설명", "직원 체육대회 안내");
    await press("간이기안문");
    await press("일반기안문");
    expect(box("문서 설명").value).toBe("직원 체육대회 안내");
    await type("문서 설명", "");
    await type("제목", "직원 체육대회 개최 계획");
    await press("채워서 편집기로");
    await press("간이기안문");
    await press("일반기안문");
    expect(box("제목").value).toBe("");
    app.ai = null;
  });

  // 모두 살려 두면 다시 고를 때 새로 읽던 것이 앱을 끌 때까지 처음 값으로 남았다 (앱은 알림 영역에서 며칠씩 켜져 있다)
  it("친 것이 없는 서식은 다시 고르면 새로 읽는다: 못 읽은 칸, 오늘 날짜·내 기관 정보, 빈 문서의 기관 서식", async () => {
    let day = "2026. 12. 14.";
    let broken = true;
    rpc.mockImplementation(async (method: string, p?: unknown) => {
      if (method === "template_library") return { templates: [entry("draft", "일반기안문"), entry("short", "간이기안문"), { ...entry("blank", "빈 기안문"), source: "starter", category: "보고서" }] };
      if (method === "template_fields") {
        if ((p as { template: string }).template === "short" && broken) throw new Error("문서 엔진이 멈췄습니다");
        return { fields: [{ name: "제목" }, { name: "시행일" }] };
      }
      if (method === "org_autofill") return { values: { 시행일: day } };
      if (method === "template_starter") return { output_path: "/작업/b.hwpx" };
      return {};
    });
    await press("간이기안문");
    expect(document.body.textContent).toContain("문서 엔진이 멈췄습니다");
    await press("일반기안문");
    broken = false;
    await press("간이기안문");
    expect(box("시행일").value).toBe("2026. 12. 14.");

    await press("보고서");
    await press("일반기안문");
    day = "2026. 12. 15.";
    app.settings = { ...app.settings, org: { agency: "가온시" } };
    await press("간이기안문");
    expect(box("시행일").value).toBe("2026. 12. 15.");
    await press("보고서");
    await press("이 서식으로 시작");
    expect(rpc).toHaveBeenCalledWith("template_starter", expect.objectContaining({ agency: "가온시" }));
  });
});
