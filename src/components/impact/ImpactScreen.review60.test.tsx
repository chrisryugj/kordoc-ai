/** 60차 리뷰 L17: 기관 보고용 HWPX 의 제목이 받은 집계가 아니라 지금 고른 기간 단추를 따랐다
 *  ("전체"를 누르고 집계가 오기 전에 저장하면 이번 달 숫자에 "○○부터" 제목). 보고서에 작성일도 없었다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const app = { go: () => {}, ready: true, settings: { impact: { baselines: {} } }, saveSettings: async () => true, toast: () => {} };
vi.mock("../../state/app", () => ({ useApp: () => app }));
vi.mock("../../hooks/useGongmunMeta", () => ({ useGongmunMeta: () => null }));
vi.mock("../common/file-menu", () => ({ useFileMenu: () => ({ open: () => {} }) }));
const month = {
  range: "month", since: "2026-12-15", unit_counts: [{ unit: "건", count: 2 }], total_count: 2, total_saved_min: 40,
  items: [{ key: "ai_draft", label: "AI 초안", unit: "건", count: 2, baseline_min: 20, saved_min: 40 }],
};
const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
const rpc = vi.fn((method: string, params: Record<string, unknown>) => {
  calls.push({ method, params });
  // 전체 기간 집계는 아직 오지 않는다 (느린 PC·큰 기록)
  if (method === "usage_report") return params.range === "month" ? Promise.resolve(month) : new Promise(() => {});
  if (method === "generate_hwpx") return Promise.resolve({ output_path: "/가온/효과.hwpx" });
  return Promise.resolve(null);
});
vi.mock("../../lib/rpc", () => ({ rpc, errorText: String, isAbort: () => false }));
const { ImpactScreen } = await import("./ImpactScreen");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; calls.length = 0; });
const click = (label: string) => act(async () => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(label))!.click());

describe.skipIf(!hasDom)("기관 보고용 HWPX 제목·작성일", () => {
  it("제목은 받은 집계의 기간을 따르고, 작성일을 적는다", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<ImpactScreen active />));
    await click("전체");
    expect(calls.filter((c) => c.method === "usage_report").map((c) => c.params.range)).toEqual(["month", "all"]);
    await click("기관 보고용 HWPX로 저장");
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    const md = String(calls.find((c) => c.method === "generate_hwpx")?.params.markdown ?? "");
    const now = new Date();
    expect(md.split("\n")[0]).toBe("# KorDoc AI 활용 효과 (2026년 12월)");
    expect(md).toContain("- 집계 시작: 2026. 12. 15.");
    expect(md).toContain(`- 작성일: ${now.getFullYear()}. ${now.getMonth() + 1}. ${now.getDate()}.`);
    expect(md).not.toMatch(/[—–]/);
  });
});
