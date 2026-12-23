/** 97차 5회: 파싱한 문서의 고칠 값에 역슬래시가 보였다("2026-06-11\~06-15 → 바르게: 2026. 6. 11.\~6. 15.").
 *  문서에 넣는 값(fix.from·to)은 표기가 있어야 하고, 화면과 편집기 AI 에는 엔진이 푼 글(fix.shown)을 쓴다 */
import { hasDom } from "../../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { precheckTask } from "../../../lib/hwp-agent/precheck-task";

vi.mock("../../../lib/rpc", () => ({ rpc: vi.fn(async () => ({})), errorText: (e: unknown) => String(e), isAbort: () => false }));
vi.mock("../../../state/app", () => ({ useApp: () => ({ ai: null, settings: null, openSettings: () => {}, openDocs: () => {}, startCreate: () => {}, toast: () => {} }) }));
vi.mock("../../common/AiGate", () => ({ AiWhere: () => null }));
vi.mock("../../common/file-menu", () => ({ useFileMenu: () => ({ open: () => {} }) }));
const { LintList } = await import("./ReviewTool");

const finding = {
  rule: "DATE_HYPHEN", severity: "warning" as const, category: "날짜 표기", message: "날짜는 하이픈 대신 온점으로 구분합니다.", excerpt: "2026-06-11",
  fix: { from: "2026-06-11\\~06-15", to: "2026. 6. 11.\\~6. 15.", shown: { from: "2026-06-11~06-15", to: "2026. 6. 11.~6. 15." } },
};

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

describe.skipIf(!hasDom)("고칠 값의 보일 글", () => {
  it("지적 목록은 표기를 푼 글을 보인다", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<LintList findings={[finding]} picked={new Set([0])} onToggle={() => {}} />));
    const text = document.body.textContent ?? "";
    expect(text).toContain("2026-06-11~06-15 → 바르게: 2026. 6. 11.~6. 15.");
    expect(text).not.toContain("\\");
    expect(document.querySelector("input")?.getAttribute("aria-label")).toBe("2026-06-11~06-15을(를) 2026. 6. 11.~6. 15.(으)로 고치기");
  });
});

describe("편집기 AI 에 넘기는 고칠 값", () => {
  it("문서에서 찾을 수 있게 표기를 푼 글을 싣는다", () => {
    const t = precheckTask([finding]);
    expect(t).toContain('바르게: "2026-06-11~06-15" → "2026. 6. 11.~6. 15."');
    expect(t).not.toContain("\\~");
  });
});
