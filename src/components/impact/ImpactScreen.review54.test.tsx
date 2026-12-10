/** 54차 리뷰 화면: 효과 화면
 *  IMPACT-HM 시간 표기가 분을 반올림하면서 시간으로 올리지 않았다 (59.5분 "60분", 119.5분 "1시간 60분", HWPX 보고서도)
 *  USAGE-UNITS "처리 문서 N건"이 쪽·장·파일을 한데 더했다 (화면 합계 줄·HWPX 보고서) */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const app = { go: () => {}, ready: true, settings: { impact: { baselines: { convert: 0.5 } } }, saveSettings: async () => true, toast: () => {} };
vi.mock("../../state/app", () => ({ useApp: () => app }));
vi.mock("../../hooks/useGongmunMeta", () => ({ useGongmunMeta: () => null }));
vi.mock("../common/file-menu", () => ({ useFileMenu: () => ({ open: () => {} }) }));
const report = {
  range: "month", since: "2026-12-01", unit_counts: [{ unit: "건", count: 149 }, { unit: "쪽", count: 300 }], total_count: 149, total_saved_min: 119.5,
  items: [
    { key: "pdf", label: "PDF로 저장", unit: "문서", count: 30, baseline_min: 2, saved_min: 60 },
    { key: "convert", label: "문서를 글로 바꾸기", unit: "문서", count: 119, baseline_min: 0.5, saved_min: 59.5 },
    { key: "ocr", label: "스캔 읽기(OCR)", unit: "쪽", count: 300, baseline_min: 0, saved_min: 0 },
  ],
};
const sent = vi.hoisted(() => ({ markdown: "" }));
vi.mock("../../lib/rpc", () => ({
  rpc: async (m: string, p: { markdown?: string }) => {
    if (m === "generate_hwpx") { sent.markdown = p.markdown ?? ""; return { output_path: "/tmp/효과.hwpx" }; }
    return report;
  },
  errorText: String,
}));
const { ImpactScreen } = await import("./ImpactScreen");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

const show = async () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<ImpactScreen active />));
};
const rowTime = (label: string) => [...document.querySelectorAll("tr")].find((tr) => tr.textContent?.includes(label))?.lastElementChild?.textContent;

describe.skipIf(!hasDom)("효과 화면 시간·건수 표기", () => {
  it("59.5분은 1시간, 119.5분은 2시간 (60분을 시간으로 올린다)", async () => {
    await show();
    expect(rowTime("문서를 글로 바꾸기")).toBe("1시간");
    expect(document.querySelector(".kd-impact-total")?.textContent).toContain("아낀 시간 약 2시간");
  });

  it("합계 줄은 건과 쪽을 더하지 않고 단위별로 적는다", async () => {
    await show();
    const total = document.querySelector(".kd-impact-total")?.textContent ?? "";
    expect(total).toContain("처리 149건 · 300쪽");
    expect(total).not.toContain("449");
  });

  it("기관 보고용 HWPX 에도 같은 시간·건수를 쓴다", async () => {
    await show();
    await act(async () => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("기관 보고용 HWPX"))!.click());
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(sent.markdown).toContain("- 처리: 149건 · 300쪽");
    expect(sent.markdown).toContain("- 아낀 시간: 약 2시간");
    expect(sent.markdown).toContain("| 문서를 글로 바꾸기 | 119문서 | 0.5분 | 1시간 |");
    expect(sent.markdown).not.toMatch(/60분/);
  });
});
