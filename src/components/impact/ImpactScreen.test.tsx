/** 51차 리뷰 UI-10: 효과 화면 기준 시간 칸을 비운 채 저장하면 Number("") 가 0 이라 0분으로 저장됐고,
 *  안 고친 칸까지 모두 설정에 써서 기본 가정치가 "기관에서 정한 값"으로 굳었다. 빈 칸은 막고 알리며, 고친 칸만 쓴다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const saveSettings = vi.fn(async (_patch: unknown) => true);
const app = { go: () => {}, ready: true, settings: { impact: { baselines: { seal: 4 } } }, saveSettings, toast: () => {} };
vi.mock("../../state/app", () => ({ useApp: () => app }));
vi.mock("../../hooks/useGongmunMeta", () => ({ useGongmunMeta: () => null }));
vi.mock("../common/file-menu", () => ({ useFileMenu: () => ({ open: () => {} }) }));
const report = {
  range: "month", since: "2026-12-01", total_count: 3, total_saved_min: 40,
  items: [
    { key: "convert", label: "문서를 글로 바꾸기", unit: "건", count: 2, baseline_min: 10, saved_min: 20 },
    { key: "merge", label: "문서 합치기", unit: "건", count: 1, baseline_min: 20, saved_min: 20 },
  ],
};
vi.mock("../../lib/rpc", () => ({ rpc: async () => report, errorText: String }));
const { ImpactScreen } = await import("./ImpactScreen");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; saveSettings.mockClear(); });

const show = async () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<ImpactScreen active />));
};
const input = (label: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${label} 한 건 기준 분"]`)!;
/** 사람이 친 것처럼 값을 바꾼다 (React 는 value 설정자를 가로채므로 원래 설정자로) */
const type = (el: HTMLInputElement, v: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, v);
  el.dispatchEvent(new Event("input", { bubbles: true }));
});
const save = () => act(async () => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("기준 시간 저장"))!.click());

describe.skipIf(!hasDom)("효과 화면 기준 시간 저장", () => {
  it("비운 칸이 있으면 저장하지 않고 어느 칸인지 알리며 그 칸으로 초점을 옮긴다", async () => {
    await show();
    type(input("문서를 글로 바꾸기"), "");
    await save();
    expect(saveSettings).not.toHaveBeenCalled();
    expect(document.querySelector("[role=alert]")?.textContent).toContain("문서를 글로 바꾸기");
    expect(document.activeElement).toBe(input("문서를 글로 바꾸기"));
  });

  it("고친 칸만 설정에 쓴다 (안 고친 칸·이미 정한 값은 그대로)", async () => {
    await show();
    type(input("문서 합치기"), "25");
    await save();
    expect(saveSettings).toHaveBeenCalledWith({ impact: { baselines: { seal: 4, merge: 25 } } });
  });
});
