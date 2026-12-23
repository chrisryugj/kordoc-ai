/** 97차 k26: 접수함 기한 칸(type=date)은 연도를 여섯 자리까지 받는다(Windows 화면 엔진: 상한이 없으면 연도 칸이 네 자리에서 다음 칸으로 넘어가지 않는다).
 *  "20261224"를 이어 치면 연도가 202612년이 되고, 그 날짜를 엔진에 보내 "바꾸지 못했습니다: 기한은 2026-10-23처럼 연-월-일로 넣으세요"가 떴다.
 *  → 칸의 상한을 9999-12-31 로 두어 연도를 네 자리에서 넘기고, 네 자리 연도가 아닌 날짜는 저장하지 않는다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const app = {
  ready: true, registerDrop: () => () => {}, dragTarget: null, setBadge: () => {}, toast: vi.fn(),
  ai: { configured: true }, startCreate: () => {}, openDocs: () => {},
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
const listed = vi.hoisted(() => ({ items: [] as unknown[] }));
const rpc = vi.fn(async (method: string, p: Record<string, unknown>) => {
  if (method === "inbox_list") return listed;
  if (method === "inbox_update") {
    // 엔진 isIsoDate 와 같은 검사
    if (typeof p.due === "string" && p.due !== "" && !/^\d{4}-\d{2}-\d{2}$/.test(p.due)) throw new Error("기한은 2026-10-23처럼 연-월-일로 넣으세요.");
    return { ...(listed.items as Array<{ id: string }>).find((x) => x.id === p.id), ...(typeof p.due === "string" ? { due: p.due } : {}) };
  }
  return {};
});
vi.mock("../../lib/rpc", () => ({ rpc, errorText: (e: unknown) => (e instanceof Error ? e.message : String(e)), isAbort: () => false }));
vi.mock("../../lib/native", () => ({ pickFiles: vi.fn(async () => []) }));
vi.mock("../../lib/quit", () => ({ markWork: () => () => {} }));
vi.mock("../common/file-menu", () => ({ useFileMenu: () => ({ open: () => {} }) }));
vi.mock("../workbench/tools/LawResults", () => ({ LawResults: () => null }));
vi.mock("../ui/ConfirmRemove", () => ({ ConfirmRemove: () => null }));
const { dueToSave } = await import("./dday");
const { InboxScreen } = await import("./InboxScreen");

describe("dueToSave: 연도 자릿수", () => {
  it("다섯·여섯 자리 연도는 저장하지 않는다 (네 자리 연도를 이어 치는 중)", () => {
    expect(dueToSave("20261-12-24", false, "2026-11-20")).toBeNull();
    expect(dueToSave("202612-02-04", false, "2026-11-20")).toBeNull();
    expect(dueToSave("2026-12-24", false, "2026-11-20")).toBe("2026-12-24");
  });
});

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; rpc.mockClear(); app.toast.mockClear(); });

describe.skipIf(!hasDom)("접수함 기한 칸", () => {
  const open = async () => {
    listed.items = [{
      id: "a", path: "/가온/받은공문/협조.hwpx", name: "협조.hwpx", added_at: "2026-12-01T00:00:00Z", status: "todo", sender: "가온도", title: "자료 제출 협조",
      requests: [{ text: "자료 제출", due: "2026-12-30" }], due: "2026-12-30",
    }];
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<InboxScreen active />));
    await act(async () => { document.querySelector<HTMLButtonElement>(".kd-inbox-toggle")!.click(); });
    return document.querySelector<HTMLInputElement>('input[type="date"]')!;
  };
  const type = async (input: HTMLInputElement, v: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, v);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 700));
    });
  };

  it("연도는 네 자리까지만 받게 상한을 둔다", async () => {
    const input = await open();
    expect(input.max).toBe("9999-12-31");
  });

  it("연도가 다섯 자리가 된 날짜는 엔진에 보내지 않는다", async () => {
    const input = await open();
    await type(input, "20261-12-30");
    expect(rpc.mock.calls.filter((c) => c[0] === "inbox_update")).toEqual([]);
    expect(app.toast).not.toHaveBeenCalled();
    await type(input, "2026-12-24");
    expect(rpc).toHaveBeenCalledWith("inbox_update", { id: "a", due: "2026-12-24" });
  });
});
