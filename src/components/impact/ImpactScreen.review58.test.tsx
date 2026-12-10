/** 58차 리뷰 USAGE-BROKEN: 처리 기록 파일(usage.json)이 깨져 옆으로 옮기고 새 기록으로 시작했으면 효과 화면이 옮긴 파일과 되살리는 방법을 알린다
 *  (받은 공문 목록 깨짐 안내와 같은 꼴. 예전에는 누적 건수가 말없이 사라졌다) */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const app = { go: () => {}, ready: true, settings: { impact: { baselines: {} } }, saveSettings: async () => true, toast: vi.fn() };
vi.mock("../../state/app", () => ({ useApp: () => app }));
vi.mock("../../hooks/useGongmunMeta", () => ({ useGongmunMeta: () => null }));
const base = {
  range: "month", since: "2026-12-01", unit_counts: [{ unit: "건", count: 1 }], total_count: 1, total_saved_min: 20,
  items: [{ key: "ai_draft", label: "AI 초안", unit: "건", count: 1, baseline_min: 20, saved_min: 20 }],
};
let report: Record<string, unknown> = base;
const rpc = vi.fn(async (m: string) => (m === "usage_dismiss_broken" ? (report = base, true) : report));
vi.mock("../../lib/rpc", () => ({ rpc, errorText: String }));
const { ImpactScreen } = await import("./ImpactScreen");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; rpc.mockClear(); });
const show = async () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<ImpactScreen active />));
  return document.body.textContent ?? "";
};

describe.skipIf(!hasDom)("깨진 처리 기록 안내", () => {
  it("옮긴 파일·틀린 곳과 되살리는 방법을 보이고, 안내 닫기는 엔진에 알린 뒤 안내를 지운다", async () => {
    report = { ...base, broken: { file: "/가온/usage.json.broken-1796872162753", at: "1번째 줄 86번째 칸 근처" } };
    const text = await show();
    expect(text).toContain("처리 기록 파일이 깨져 새 기록으로 시작했습니다(1번째 줄 86번째 칸 근처).");
    expect(text).toContain("/가온/usage.json.broken-1796872162753");
    expect(text).toMatch(/되살리려면 .*usage\.json 으로 바꿔 .*앱을 다시 켜세요/);
    expect(text).not.toMatch(/[—–]/);
    const close = [...document.querySelectorAll("button")].find((b) => b.textContent === "안내 닫기")!;
    await act(async () => { close.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(rpc).toHaveBeenCalledWith("usage_dismiss_broken", {});
    expect(document.body.textContent).not.toContain("기록 파일이 깨져");
  });

  it("빈 파일이면 되살릴 내용이 없다고 알린다", async () => {
    report = { ...base, broken: { file: "/가온/usage.json.broken-1", empty: true } };
    const text = await show();
    expect(text).toContain("처리 기록 파일이 비어 있어 새 기록으로 시작했습니다. 되살릴 내용이 없습니다.");
    expect(text).not.toContain("되살리려면");
  });

  it("표지가 없으면 안내도 없다", async () => {
    report = base;
    expect(await show()).not.toContain("기록 파일이");
  });
});
