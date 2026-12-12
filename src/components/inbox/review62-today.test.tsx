/** 62차 리뷰 의심: useToday 자정 타이머가 시계를 뒤로 돌린 PC 에서 같은 날짜에 울리면 다시 걸리지 않아 날짜가 멈췄다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useToday } from "./useToday";

let root: Root | null = null;
const real = { setTimeout: window.setTimeout, clearTimeout: window.clearTimeout };
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.useRealTimers();
  Object.assign(window, real);
});

function Today() {
  return <span id="today">{useToday()}</span>;
}

describe.skipIf(!hasDom)("useToday", () => {
  it("시계를 뒤로 돌려 자정 타이머가 같은 날짜에 울려도, 다음 자정에 날짜가 바뀐다", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    // jsdom 창의 타이머도 가짜로 (화면 코드가 window.setTimeout 을 쓰든 setTimeout 을 쓰든)
    Object.assign(window, { setTimeout, clearTimeout });
    vi.setSystemTime(new Date(2026, 11, 12, 23, 0));
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<Today />));
    const shown = () => document.getElementById("today")!.textContent;
    expect(shown()).toBe("2026-12-12");
    // 사용자가 시계를 하루 뒤로 돌림 (타이머는 그대로 한 시간 뒤에 울린다)
    vi.setSystemTime(new Date(2026, 11, 11, 23, 0));
    await act(async () => { vi.advanceTimersByTime(60 * 60_000 + 2000); });
    expect(shown()).toBe("2026-12-12");
    // 다음 자정이 지나면 13일
    await act(async () => { vi.advanceTimersByTime(24 * 60 * 60_000); });
    expect(shown()).toBe("2026-12-13");
  });
});
