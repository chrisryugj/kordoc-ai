/** 97차 k30: 기한 칸에서 날짜를 고르면 0.6초 뒤에 저장한다. 그 사이 "기한 지우기"(또는 "뽑은 기한으로")를 누르면
 *  지우기가 먼저 저장되고, 기다리던 날짜가 뒤따라 저장돼 지운 기한이 고른 날짜로 되살아났다.
 *  → 두 단추는 기다리던 날짜를 버리고 제 일만 한다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const app = {
  ready: true, registerDrop: () => () => {}, dragTarget: null, setBadge: () => {}, toast: vi.fn(),
  ai: { configured: true }, startCreate: () => {}, openDocs: () => {},
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
const listed = vi.hoisted(() => ({ items: [] as Array<Record<string, unknown>> }));
const rpc = vi.fn(async (method: string, p: Record<string, unknown>) => {
  if (method === "inbox_list") return listed;
  if (method === "inbox_update") {
    const at = listed.items.findIndex((x) => x.id === p.id);
    const due = p.due === null ? "2026-12-30" : p.due === "" ? undefined : (p.due as string | undefined) ?? listed.items[at].due;
    listed.items[at] = { ...listed.items[at], due };
    return listed.items[at];
  }
  return {};
});
vi.mock("../../lib/rpc", () => ({ rpc, errorText: (e: unknown) => (e instanceof Error ? e.message : String(e)), isAbort: () => false }));
vi.mock("../../lib/native", () => ({ pickFiles: vi.fn(async () => []) }));
vi.mock("../../lib/quit", () => ({ markWork: () => () => {} }));
vi.mock("../common/file-menu", () => ({ useFileMenu: () => ({ open: () => {} }) }));
vi.mock("../workbench/tools/LawResults", () => ({ LawResults: () => null }));
vi.mock("../ui/ConfirmRemove", () => ({ ConfirmRemove: () => null }));
const { InboxScreen } = await import("./InboxScreen");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; rpc.mockClear(); app.toast.mockClear(); });

describe.skipIf(!hasDom)("접수함 기한: 고른 날짜를 기다리는 동안 누른 단추", () => {
  const open = async (due: string) => {
    listed.items = [{
      id: "a", path: "/가온/받은공문/협조.hwpx", name: "협조.hwpx", added_at: "2026-12-01T00:00:00Z", status: "todo", sender: "가온도", title: "자료 제출 협조",
      requests: [{ text: "자료 제출", due: "2026-12-30" }], due,
    }];
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<InboxScreen active />));
    await act(async () => { document.querySelector<HTMLButtonElement>(".kd-inbox-toggle")!.click(); });
    return document.querySelector<HTMLInputElement>('input[type="date"]')!;
  };
  const pickDate = (input: HTMLInputElement, v: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, v);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const press = (label: RegExp) => act(async () => {
    [...document.querySelectorAll<HTMLButtonElement>("button.kd-link")].find((b) => label.test(b.textContent ?? ""))!.click();
  });
  const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
  const dueCalls = () => rpc.mock.calls.filter((c) => c[0] === "inbox_update").map((c) => c[1].due);

  it("날짜를 고르고 바로 기한 지우기를 누르면 지운 채로 남는다", async () => {
    const input = await open("2026-12-30");
    await pickDate(input, "2026-12-24");
    await press(/기한 지우기/);
    await wait(800);
    expect(dueCalls()).toEqual([""]);
    expect(listed.items[0].due).toBeUndefined();
    expect(input.value).toBe("");
  });

  it("날짜를 고르고 바로 뽑은 기한으로를 누르면 뽑은 기한으로 남는다", async () => {
    const input = await open("2026-12-20");
    await pickDate(input, "2026-12-24");
    await press(/뽑은 기한/);
    await wait(800);
    expect(dueCalls()).toEqual([null]);
    expect(listed.items[0].due).toBe("2026-12-30");
  });

  it("단추를 누르지 않으면 고른 날짜를 0.6초 뒤 저장한다", async () => {
    const input = await open("2026-12-30");
    await pickDate(input, "2026-12-24");
    await wait(800);
    expect(dueCalls()).toEqual(["2026-12-24"]);
  });
});
