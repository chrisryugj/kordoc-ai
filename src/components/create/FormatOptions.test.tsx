/** 서식 옵션: 그 갈래의 서식에 자리가 있는 것만 보이고, 만들기 요청에도 그것만 싣는다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FormatOpts } from "./FormatOptions";

vi.mock("../../hooks/useGongmunMeta", () => ({ useGongmunMeta: () => null }));
vi.mock("../../lib/native", () => ({ FILTERS: { hwpx: [] }, pickFiles: vi.fn(async () => []) }));
const { FormatOptions, formatParams } = await import("./FormatOptions");

const LETTER = { approval: true }, REPORT = { cover: false, toc: false, approval: true };
const GAEJOSIK = { cover: true, toc: true, approval: true }, MINISTRY = { ...GAEJOSIK, approval: false };
const base: FormatOpts = { agency: "", coverOrg: "가온시", coverDate: "2026. 11. 5.", approval: "담당, 과장", pageNumbers: true, endMark: true, levelsFrom: "", profileFrom: "" };

describe("서식 옵션을 만들기 요청으로", () => {
  it("자리가 없는 갈래에는 켜 둔 표지·목차·결재란을 싣지 않는다", () => {
    const on = { ...base, cover: true, toc: true };
    expect(formatParams(on, LETTER)).toMatchObject({ cover: false, toc: false, approval: ["담당", "과장"] });
    expect(formatParams(on, REPORT)).toMatchObject({ cover: { org: "가온시", date: "2026. 11. 5." }, toc: true, approval: ["담당", "과장"] });
    expect(formatParams(on, MINISTRY)).toMatchObject({ toc: true, approval: [] });
  });
  it("고르지 않았으면 그 갈래의 처음 값, 끄면 끈 대로", () => {
    expect(formatParams(base, REPORT)).toMatchObject({ cover: false, toc: false });
    expect(formatParams(base, GAEJOSIK)).toMatchObject({ cover: { org: "가온시", date: "2026. 11. 5." }, toc: true });
    expect(formatParams({ ...base, cover: false, toc: false }, GAEJOSIK)).toMatchObject({ cover: false, toc: false });
  });
});

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });
const show = async (value: FormatOpts, parts: Parameters<typeof formatParams>[1], onChange = vi.fn()) => {
  root ??= createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<FormatOptions value={value} onChange={onChange} parts={parts} open onToggle={() => {}} />));
  return onChange;
};
const check = (label: string) => [...document.querySelectorAll("label")].find((l) => l.textContent?.startsWith(label))?.querySelector("input") ?? null;
const summary = () => document.querySelector(".kd-fold-head .kd-muted")!.textContent;

describe.skipIf(!hasDom)("서식 옵션 화면", () => {
  it("기안문에는 표지와 목차가, 업무보고에는 결재란이 보이지 않는다", async () => {
    await show({ ...base, cover: true, toc: true }, LETTER);
    expect([check("표지"), check("목차")]).toEqual([null, null]);
    expect(document.querySelector('[aria-label="표지 기관명"]')).toBeNull();
    expect(document.querySelector('[aria-label="결재란 직위"]')).not.toBeNull();
    expect(summary()).toBe("공통 서식 · 결재 2칸");
    await show(base, MINISTRY);
    expect(document.querySelector('[aria-label="결재란 직위"]')).toBeNull();
    expect(summary()).toBe("공통 서식 · 표지 · 목차");
  });
  it("개조식 보고서는 표지와 목차가 켜진 채로 보이고 끌 수 있다", async () => {
    const onChange = await show(base, GAEJOSIK);
    expect([check("표지")?.checked, check("목차")?.checked]).toEqual([true, true]);
    expect(document.querySelector('[aria-label="표지 기관명"]')).not.toBeNull();
    await act(async () => { check("표지")!.click(); });
    expect(onChange).toHaveBeenCalledWith({ ...base, cover: false });
    await show(base, REPORT);
    expect([check("표지")?.checked, check("목차")?.checked]).toEqual([false, false]);
  });
});
