/** 63차 리뷰 M12: 기관이 고정한 효과 기준 시간을 효과 화면에서 고칠 수 있었고, 저장하면 "저장했습니다" 뒤 값이 되돌아갔다.
 *  고정된 칸은 잠금 표시와 함께 끄고, 저장에도 싣지 않는다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const saveSettings = vi.fn(async () => true);
const app = {
  go: () => {}, ready: true, saveSettings, toast: vi.fn(),
  settings: { impact: { baselines: { draft: 45 } }, policy: { source: "/정책/policy.json", locked: ["impact.baselines.draft"] } },
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
vi.mock("../../hooks/useGongmunMeta", () => ({ useGongmunMeta: () => null }));
const report = {
  range: "month", since: "2026-12-01", unit_counts: [{ unit: "건", count: 3 }], total_count: 3, total_saved_min: 155,
  items: [
    { key: "draft", label: "공문서 작성", unit: "건", count: 1, baseline_min: 45, saved_min: 45 },
    { key: "lint", label: "표기법 검사", unit: "건", count: 2, baseline_min: 10, saved_min: 20 },
  ],
};
vi.mock("../../lib/rpc", () => ({ rpc: vi.fn(async () => report), errorText: String, isAbort: () => false }));
const { ImpactScreen } = await import("./ImpactScreen");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

describe.skipIf(!hasDom)("기관이 고정한 기준 시간", () => {
  it("고정된 칸은 잠금 표시와 함께 꺼지고, 다른 칸만 고쳐 저장한다", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<ImpactScreen active />));
    const draft = document.querySelector<HTMLInputElement>('input[data-base="draft"]')!;
    const lint = document.querySelector<HTMLInputElement>('input[data-base="lint"]')!;
    expect(draft.disabled).toBe(true);
    expect(draft.closest("td")?.textContent).toContain("기관에서 정함");
    expect(lint.disabled).toBe(false);
    // 칸을 바꾸는 이벤트를 보내도(React 가 받는 입력) 고정 칸은 바뀌지 않는다
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => { setValue.call(lint, "12"); lint.dispatchEvent(new Event("input", { bubbles: true })); });
    const save = [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("기준 시간 저장"))!;
    await act(async () => save.click());
    expect(saveSettings).toHaveBeenCalledWith({ impact: { baselines: { draft: 45, lint: 12 } } });
  });
});
