/** 57차 리뷰 L2(화면): 명부 짝 맞추기(mail_merge_plan)를 다시 부르면(기관 정보 켜기를 바꿈) 앞 것을 엔진에서 멈춘다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const signals: AbortSignal[] = [];
vi.mock("../../state/app", () => ({ useApp: () => ({ toast: () => {} }) }));
vi.mock("../../lib/rpc", () => ({
  rpc: vi.fn((_m: string, _p: unknown, o?: { signal?: AbortSignal }) => { if (o?.signal) signals.push(o.signal); return new Promise(() => {}); }),
  errorText: (e: unknown) => String(e), isAbort: () => false,
}));
vi.mock("../../lib/native", () => ({ FILTERS: {}, pickFiles: async () => [] }));
const { MailMergeOptions } = await import("./MailMerge");
const { DEFAULT_OPTS } = await import("./tasks");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

describe.skipIf(!hasDom)("명부 짝 맞추기 멈추기", () => {
  it("기관 정보 켜기를 바꿔 다시 부르면 앞 짝 맞추기를 멈추고, 화면을 떠나면 돌던 것도 멈춘다", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    const opts = { ...DEFAULT_OPTS, dataPath: "/가온/명부.xlsx", templatePath: "/가온/양식.hwpx" };
    await act(async () => root!.render(<MailMergeOptions opts={opts} set={() => {}} />));
    await act(async () => root!.render(<MailMergeOptions opts={{ ...opts, mergeOrg: true }} set={() => {}} />));
    const last = signals.at(-1)!;
    expect(signals.length).toBeGreaterThanOrEqual(2);
    expect(signals.slice(0, -1).every((s) => s.aborted), "앞 짝 맞추기가 엔진에서 계속 돈다").toBe(true);
    expect(last.aborted).toBe(false);
    act(() => root!.unmount());
    root = null;
    expect(last.aborted).toBe(true);
  });
});
