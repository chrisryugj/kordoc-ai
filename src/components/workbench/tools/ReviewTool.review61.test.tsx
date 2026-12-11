/** 61차 L: 결재 전 점검에서 법제처와 대조하지 못한 법령 인용이 있어도 초록 "점검 결과: 고칠 것 0" 으로 보였다.
 *  확인 못 한 수가 있으면 주의 표시와 "n건 확인 못 함" 안내, 법령 근거를 본 것에 넣지 않는다 */
import { hasDom } from "../../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const cite = (status: string, text: string) => ({ text, law: "개인정보 보호법", article: "제17조", status });
let law: Record<string, unknown> = {};
vi.mock("../../../lib/rpc", () => ({
  rpc: vi.fn(async (method: string) => {
    if (method === "precheck") return { items: [], checked: ["표기법", "날짜와 요일"], skipped: [], page_fit: 0 };
    if (method === "law_check") return law;
    if (method === "find_pages") return { pages: [] };
    return {};
  }),
  errorText: (e: unknown) => String(e),
  isAbort: () => false,
}));
vi.mock("../../../state/app", () => ({ useApp: () => ({ ai: null, settings: null, openSettings: () => {}, openDocs: () => {}, startCreate: () => {}, toast: () => {} }) }));
vi.mock("../../common/AiGate", () => ({ AiWhere: () => null }));
vi.mock("../../common/file-menu", () => ({ useFileMenu: () => ({ open: () => {} }) }));
const { ReviewTool, lawUncheckedCount } = await import("./ReviewTool");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

async function run() {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<ReviewTool doc={{ path: "/가온/계획.hwpx", name: "계획.hwpx" } as never} info={{ format: "hwpx", page_count: 2 } as never} />));
  await act(async () => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("결재 전 한 번에 점검"))!.click());
  for (let i = 0; i < 10; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}
const notes = () => [...document.querySelectorAll<HTMLElement>(".kd-note")].map((n) => ({ tone: n.dataset.tone, text: n.textContent ?? "" }));
const seen = () => [...document.querySelectorAll('[aria-label="본 것"] li')].map((li) => li.textContent);

describe.skipIf(!hasDom)("결재 전 점검의 법령 근거", () => {
  it("확인 못 한 인용이 있으면 초록 고칠 것 0 이 아니라 주의와 n건 확인 못 함", async () => {
    law = { checked: true, citations: [cite("ok", "「개인정보 보호법」 제17조"), cite("unchecked", "「가온시 조례」 제3조"), cite("unchecked", "「지방자치법」 제9조")], unchecked: 2 };
    await run();
    const summary = notes().find((n) => n.text.includes("점검 결과"));
    expect(summary?.tone).toBe("warn");
    expect(summary?.text).toContain("법령 인용 2건 확인 못 함");
    expect(document.body.textContent).toContain("인용 3건 가운데 2건 확인 못 함");
    expect(seen()).not.toContain("법령 근거");
    expect(document.body.textContent).toContain("못 본 것: 법령 인용 2건");
  });

  it("옛 엔진(unchecked 없음)도 인용 상태로 센다, 다 확인했으면 초록 그대로", async () => {
    expect(lawUncheckedCount({ checked: true, citations: [cite("unchecked", "a"), cite("ok", "b")] } as never)).toBe(1);
    expect(lawUncheckedCount({ checked: true, citations: [cite("ok", "b")], unchecked: 0 } as never)).toBe(0);
    law = { checked: true, citations: [cite("ok", "「개인정보 보호법」 제17조")], unchecked: 0 };
    await run();
    const summary = notes().find((n) => n.text.includes("점검 결과"));
    expect(summary?.tone).toBe("ok");
    expect(summary?.text).not.toContain("확인 못 함");
    expect(seen()).toContain("법령 근거");
  });
});
