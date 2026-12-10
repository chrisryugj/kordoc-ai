/** 59차 L5: 한글 편집기의 복구 사본을 못 써도(디스크 참·권한) 알리지 않아, 꺼지면 되살릴 것이 없는 줄 몰랐다.
 *  잇달아 세 번 못 쓰면 한 번만 알리고, 다시 쓰면 센 것을 지운다 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../../lib/rpc", () => ({ rpc: vi.fn(), errorText: (e: unknown) => String(e), isAbort: () => false, callRaw: vi.fn() }));
const { recoveryStreak, RECOVERY_FAILED } = await import("./session");

describe("복구 사본 잇단 실패 알림", () => {
  it("세 번째 실패에 한 번, 그 뒤 실패에는 다시 알리지 않는다. 한 번 쓰면 다시 센다", () => {
    const r = { fails: 0, warned: false };
    expect([false, false, false].map((ok) => recoveryStreak(r, ok))).toEqual([false, false, true]);
    expect(recoveryStreak(r, false)).toBe(false);
    expect(recoveryStreak(r, true)).toBe(false);
    expect([false, false, false].map((ok) => recoveryStreak(r, ok))).toEqual([false, false, true]);
    // 사이에 한 번 쓰면 잇단 실패가 아니다
    const s = { fails: 0, warned: false };
    expect([false, false, true, false, false].map((ok) => recoveryStreak(s, ok))).toEqual([false, false, false, false, false]);
  });

  it("알림 문장은 할 일까지 적는다", () => {
    expect(RECOVERY_FAILED).toMatch(/지금 저장하세요/);
    expect(RECOVERY_FAILED).not.toMatch(/[—–]/);
  });
});
