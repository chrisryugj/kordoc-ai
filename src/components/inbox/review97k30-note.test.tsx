/** 97차 k30: 접수함 메모는 칸을 벗어날 때(blur)만 저장했다. 메모를 치고 칸에 초점을 둔 채 앱을 끄거나(Alt+F4·창 닫기),
 *  단축키로 다른 화면에 갔다가 끄면 blur 가 오지 않아 친 글이 사라졌다. 칸이 초점을 쥔 채 화면에서 사라질 때(줄이 접히거나 빠짐)도 같다.
 *  → 치다가 멈추면 저장하고, 칸이 사라질 때 남은 글을 저장한다. 치는 동안에는 저장한 답(앞뒤 빈칸을 뗀 글)으로 칸을 덮지 않는다 */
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
    // 엔진처럼 앞뒤 빈칸을 떼어 적는다
    listed.items[at] = { ...listed.items[at], ...(typeof p.note === "string" ? { note: p.note.trim() } : {}) };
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

describe.skipIf(!hasDom)("접수함 메모 저장", () => {
  const open = async () => {
    listed.items = [{
      id: "a", path: "/가온/받은공문/협조.hwpx", name: "협조.hwpx", added_at: "2026-12-01T00:00:00Z", status: "todo", sender: "가온도", title: "자료 제출 협조",
      requests: [{ text: "자료 제출", due: "2026-12-30" }], due: "2026-12-30",
    }];
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<InboxScreen active />));
    await act(async () => { document.querySelector<HTMLButtonElement>(".kd-inbox-toggle")!.click(); });
    const box = document.querySelector<HTMLTextAreaElement>("textarea")!;
    await act(async () => { box.focus(); });
    return box;
  };
  const type = (box: HTMLTextAreaElement, v: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, v);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
  const notes = () => rpc.mock.calls.filter((c) => c[0] === "inbox_update").map((c) => c[1].note);

  it("치다가 멈추면 칸을 벗어나지 않아도 저장한다", async () => {
    const box = await open();
    await type(box, "담당 김가온");
    await wait(1100);
    expect(notes()).toEqual(["담당 김가온"]);
    expect(listed.items[0].note).toBe("담당 김가온");
  });

  it("치는 동안에는 저장한 답으로 칸을 덮지 않는다 (끝의 빈칸이 사라지지 않게)", async () => {
    const box = await open();
    await type(box, "담당 김가온 ");
    await wait(1100);
    expect(listed.items[0].note).toBe("담당 김가온");
    expect(box.value).toBe("담당 김가온 ");
    // 이어 친 글도 그대로 저장된다
    await type(box, "담당 김가온 주무관");
    await wait(1100);
    expect(notes()).toEqual(["담당 김가온 ", "담당 김가온 주무관"]);
  });

  it("칸이 초점을 쥔 채 사라지면 남은 글을 저장한다", async () => {
    const box = await open();
    await type(box, "12. 28. 회신 예정");
    // jsdom 의 click 은 초점을 옮기지 않는다: blur 없이 줄이 접힌다
    await act(async () => { document.querySelector<HTMLButtonElement>(".kd-inbox-toggle")!.click(); });
    expect(document.querySelector("textarea")).toBeNull();
    await wait(50);
    expect(notes()).toEqual(["12. 28. 회신 예정"]);
  });

  it("저장한 글은 칸을 벗어나거나 사라질 때 또 보내지 않는다", async () => {
    const box = await open();
    await type(box, "담당 김가온");
    await wait(1100);
    await act(async () => { box.blur(); });
    await act(async () => { document.querySelector<HTMLButtonElement>(".kd-inbox-toggle")!.click(); });
    await wait(50);
    expect(notes()).toEqual(["담당 김가온"]);
  });

  it("칸을 벗어나면 기다리지 않고 바로 저장한다", async () => {
    const box = await open();
    await type(box, "전화 확인함");
    await act(async () => { box.blur(); });
    expect(notes()).toEqual(["전화 확인함"]);
    await wait(1100);
    expect(notes()).toEqual(["전화 확인함"]);
  });
});
