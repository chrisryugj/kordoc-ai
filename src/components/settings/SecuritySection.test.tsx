import "../../test/dom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const cleared = vi.hoisted(() => vi.fn());
vi.mock("../../state/app", () => ({ useApp: () => ({ uiMode: "full", clearRecent: cleared }) }));
vi.mock("../../lib/quit", () => ({ canQuit: async () => true }));
vi.mock("../../lib/rpc", () => ({
  rpc: async () => ({ external_sent: 2, ai_provider: "none", recent: [], data_dir: "시험" }),
}));
vi.mock("../../lib/wipe", () => ({ wipeTraces: async () => ({ removed: 3, skipped: 1 }) }));
const { SecuritySection } = await import("./SecuritySection");

it("외부 요청 수는 허용 횟수로 표시하고 지우지 못한 흔적은 확인 창에 알린다", async () => {
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  const click = (label: string) => act(async () => {
    const button = [...box.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
    button!.click();
  });
  try {
    await act(async () => root.render(<SecuritySection active />));
    expect(box.textContent).toContain("허용한 외부 요청 2건");
    expect(box.textContent).toContain("실제 전송 여부는 확인할 수 없습니다");
    await click("모두 지우기");
    await click("지우기");
    expect(box.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain("1건을 지우지 못했습니다");
  } finally {
    act(() => root.unmount());
    box.remove();
  }
});

it("66차: 최근 문서 기록을 끄면 목록을 지우고 다음부터 적지 않게 표시한다", async () => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
  const { recentOff } = await import("../../lib/recent");
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  try {
    await act(async () => root.render(<SecuritySection active />));
    const sw = [...box.querySelectorAll<HTMLInputElement>('input[role="switch"]')].find((i) => i.closest("label")?.textContent?.includes("최근 문서 기록"));
    expect(sw?.checked).toBe(true);
    await act(async () => { sw!.click(); });
    expect(recentOff()).toBe(true);
    expect(cleared).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    box.remove();
    vi.unstubAllGlobals();
  }
});
