/** 97차 2회 접근성: 문서 카드(문서 여러 개)의 펼친 "붙인 문서" 목록에서 빼기를 키보드로 누르면
 *  누른 단추가 줄과 함께 사라져 초점이 본문(body)으로 빠졌다. 그 자리에 온 줄(마지막이면 앞 줄)의 빼기로,
 *  하나만 남아 빼기가 없어지면 목록 접기 단추로 옮긴다 */
import { hasDom, focusName } from "../test/dom";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const app = { ready: true, toast: () => {}, ai: { configured: true, provider: "openai", is_cloud: false }, registerDrop: () => () => {}, dragTarget: null, openSettings: () => {}, startCreate: () => {} };
vi.mock("../state/app", () => ({ useApp: () => app, AppProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("../hooks/useWorkAgent", () => ({
  useWorkAgent: () => {
    const [paths, setPaths] = useState<string[]>([]);
    return { paths, setPaths, busy: false, elsewhere: false, turns: [], stopForClose: () => {}, newChat: (p: string[]) => setPaths(p), send: () => {}, stop: () => {} };
  },
}));
vi.mock("@tauri-apps/api/webviewWindow", () => ({ getCurrentWebviewWindow: () => ({ listen: async () => () => {} }) }));
vi.mock("../lib/rpc", () => ({ rpc: vi.fn(async () => ({})), errorText: String, invokeCmd: vi.fn(async () => null), isTauri: false, isAbort: () => false }));
vi.mock("../lib/zoom", () => ({ applyCardZoom: async () => {} }));
vi.mock("../components/common/file-menu", () => ({ useFileMenu: () => ({ open: () => {} }) }));
vi.mock("./ReceiptCard", () => ({ ReceiptCard: () => null }));
const { CardApp } = await import("./CardApp");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });
const FILES = ["/가온/가.hwpx", "/가온/나.hwpx", "/가온/다.hwpx"];
/** 머리의 붙인 문서 목록에 있는 빼기 (입력창의 칩에도 같은 이름의 빼기가 있다) */
const remove = async (name: string) => {
  const b = document.querySelector<HTMLButtonElement>(`.kd-card-files button[aria-label="${name} 빼기"]`)!;
  b.focus();
  await act(async () => b.click());
};
const inList = () => !!document.activeElement?.closest(".kd-card-files");

describe.skipIf(!hasDom)("문서 카드: 붙인 문서 빼기 뒤 초점", () => {
  it("그 자리에 온 줄 → 마지막이면 앞 줄, 하나만 남으면 접기 단추", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<CardApp raw={JSON.stringify({ action: "ask", paths: FILES })} />));
    await act(async () => document.querySelector<HTMLButtonElement>(".kd-card-fold")!.click());
    await remove("나.hwpx");
    expect([focusName(), inList()]).toEqual(["다.hwpx 빼기", true]);
    await remove("다.hwpx");
    // 하나만 남으면 그 줄에는 빼기가 없다
    expect(document.querySelectorAll(".kd-card-files li").length).toBe(1);
    expect(document.activeElement?.className).toContain("kd-card-fold");
  });
});
