/** 97차 k30: 편집 보조 점검의 지적을 누르면 편집기에서 그 글을 찾아간다. 못 찾으면 "편집기에서 그 글자를 찾지 못했습니다"만 떠서
 *  무엇을 해야 하는지 알 수 없었다(표 칸의 지적은 늘 그랬다: 중계 페이지가 본문 문단만 찾았다).
 *  → 표 칸·글상자 안이면 그 표 자리로 옮겼다고 알리고, 못 찾았으면 다시 점검하라고 알린다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const toast = vi.fn();
vi.mock("../../state/app", () => ({ useApp: () => ({ toast, ai: { configured: false }, settings: null }) }));
const answer = vi.hoisted(() => ({ find: { found: true } as { found: boolean; inside?: boolean } }));
const call = vi.fn(async (op: string) => (op === "text" ? { text: "제출 기한: 2026.10.5까지" } : op === "find" ? answer.find : {}));
vi.mock("./session", () => ({ useCreate: () => ({ call, editorState: "ready", docSeq: 1, outputFile: async () => "" }), visibleField: () => true }));
vi.mock("../../lib/rpc", () => ({
  rpc: async (m: string) => (m === "lint" ? { findings: [{ rule: "DATE_FORMAT", severity: "error", category: "날짜", message: "날짜 표기", excerpt: "2026.10.5" }], counts: { error: 1, warning: 0, info: 0 } } : {}),
  errorText: (e: unknown) => (e instanceof Error ? e.message : String(e)), isAbort: () => false,
}));
vi.mock("../../lib/quit", () => ({ markWork: () => () => {} }));
vi.mock("./AgentChat", () => ({ AgentChat: () => null }));
vi.mock("./TemplateForm", () => ({ TemplateForm: () => null }));
const { EditorAssist } = await import("./EditorAssist");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; toast.mockClear(); call.mockClear(); });
const click = (label: string, sel = "button") => act(async () => {
  [...document.querySelectorAll<HTMLElement>(sel)].find((b) => b.textContent?.includes(label))!.click();
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
});
const pickFinding = async (found: { found: boolean; inside?: boolean }) => {
  answer.find = found;
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<EditorAssist />));
  await click("점검");
  await click("검사하기");
  await click("2026.10.5", "button.kd-finding");
  expect(call).toHaveBeenCalledWith("find", { text: "2026.10.5" });
};

describe.skipIf(!hasDom)("편집 보조 점검: 지적한 글로 가기", () => {
  it("본문에서 찾았으면 알림이 없다", async () => {
    await pickFinding({ found: true });
    expect(toast).not.toHaveBeenCalled();
  });

  it("표 칸·글상자 안이면 그 표 자리로 옮겼다고 알린다", async () => {
    await pickFinding({ found: true, inside: true });
    expect(toast).toHaveBeenCalledWith("표나 글상자 안의 글입니다. 그 표가 놓인 자리로 옮겼으니 그 안에서 찾으세요.", "info");
  });

  it("찾지 못했으면 할 일까지 알린다", async () => {
    await pickFinding({ found: false });
    expect(toast).toHaveBeenCalledWith("편집기에서 그 글자를 찾지 못했습니다. 점검한 뒤 문서를 고쳤으면 다시 점검하세요.", "info");
  });
});
