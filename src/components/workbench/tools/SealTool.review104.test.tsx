/** 104차: 도장이 글자에서 벗어났을 수 있다는 엔진의 알림을 도장 찍기 결과에 보인다 */
import { hasDom } from "../../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

let reply: Record<string, unknown> = {};
vi.mock("../../../lib/rpc", () => ({
  rpc: vi.fn(async () => reply), errorText: (e: unknown) => (e instanceof Error ? e.message : String(e)), isAbort: () => false,
}));
vi.mock("../../../state/app", () => ({ useApp: () => ({ settings: { org: { seal_image: "/가온/관인.png" } }, openSettings: () => {}, openDocs: () => {}, toast: () => {} }) }));
vi.mock("../../common/file-menu", () => ({ useFileMenu: () => ({ open: () => {} }) }));
const { SealTool } = await import("./SealTool");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });
const flush = async () => { for (let i = 0; i < 10; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };

async function stamp() {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<SealTool doc={{ path: "/가온/신청서.hwpx", name: "신청서.hwpx" } as never} info={{ format: "hwpx" } as never} />));
  await act(async () => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("도장 찍기"))!.click());
  await flush();
  return document.body.textContent ?? "";
}

describe.skipIf(!hasDom)("도장 찍기 결과", () => {
  it("엔진이 준 자리 확인 알림을 사본 카드와 함께 보인다", async () => {
    reply = { output_path: "/가온/신청서_날인.hwpx", placed: 1, anchor: "(인)", note: "사본을 열어 자리를 확인하세요." };
    const text = await stamp();
    expect(text).toContain("1곳에 찍은 사본을 저장했습니다");
    expect(text).toContain("사본을 열어 자리를 확인하세요.");
  });
});
