/** 62차 리뷰 의심: 기한 알림은 보내기 전에 "오늘 보냄"을 먼저 적어, 못 보냈으면 그날 다시 보내지 않았다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const app = vi.hoisted(() => ({ ready: true, setBadge: () => {} }));
vi.mock("../../state/app", () => ({ useApp: () => app }));
vi.mock("../../lib/rpc", () => ({
  rpc: async () => ({ items: [{ id: "a", path: "/가온/a.hwpx", name: "a.hwpx", added_at: "", status: "todo", requests: [], due: "2000-01-01" }] }),
}));
const notify = vi.hoisted(() => ({ results: [] as boolean[], calls: 0 }));
vi.mock("../../lib/native", () => ({ notifySystem: async () => { notify.calls++; return notify.results.shift() ?? true; } }));
const { useInboxReminder } = await import("./reminder");

let root: Root | null = null;
const realFocus = document.hasFocus;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  document.hasFocus = realFocus;
  vi.unstubAllGlobals();
});

function Reminder() {
  useInboxReminder();
  return null;
}
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });

describe.skipIf(!hasDom)("기한 알림", () => {
  it("못 보낸 알림은 그날 다음 확인 때 다시 보내고, 보낸 뒤에는 그날 다시 안 보낸다", async () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
    document.hasFocus = () => false;
    notify.results = [false, true];
    notify.calls = 0;
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<Reminder />));
    await settle();
    expect(notify.calls).toBe(1);
    expect(store.size).toBe(0);
    window.dispatchEvent(new Event("kordoc:inbox"));
    await settle();
    expect(notify.calls).toBe(2);
    expect(store.size).toBe(1);
    window.dispatchEvent(new Event("kordoc:inbox"));
    await settle();
    expect(notify.calls).toBe(2);
  });
});
