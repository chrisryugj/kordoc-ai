/** 접수함 기한 칸 — 달력의 "삭제"로 비운 기한도 저장한다 */

import { describe, it, expect } from "vitest";
import { dueBadge, dueToSave, offDaysOf, urgentCount, workDue, workdaysLeft, type InboxItem } from "./dday";

/** 62차 리뷰 L: 주말에 끝나는 기한이 마지막 근무일(금요일)에 급한 공문으로 안 잡혔고, 급함 기준이 배지 7일·요약 3일·탐색 배지 1일로 갈렸다 */
describe("주말 기한과 급함 기준 하나", () => {
  const item = (due: string) => ({ id: due, path: `/x/${due}.hwpx`, name: "a", added_at: "", status: "todo", requests: [], due }) as InboxItem;
  const fri = "2026-12-11";

  it("주말 기한은 앞 금요일까지", () => {
    expect(workDue("2026-12-13")).toBe("2026-12-11");
    expect(workDue("2026-12-12")).toBe("2026-12-11");
    expect(workDue("2026-12-14")).toBe("2026-12-14");
  });

  it("금요일에 일요일·월요일 기한은 급한 공문 (남은 근무일 0·1)", () => {
    expect(workdaysLeft("2026-12-13", fri)).toBe(0);
    expect(workdaysLeft("2026-12-14", fri)).toBe(1);
    expect(urgentCount([item("2026-12-13")], fri)).toBe(1);
    expect(urgentCount([item("2026-12-14")], fri)).toBe(1);
    expect(dueBadge("2026-12-13", fri)).toEqual({ label: "D-2", tone: "err", tip: "기한이 주말이라 앞 근무일 12. 11.(금)까지 처리해야 합니다" });
  });

  it("토요일에 본 일요일 기한도 빨강, 다음 주 월요일에 보면 지남", () => {
    expect(dueBadge("2026-12-13", "2026-12-12").tone).toBe("err");
    expect(dueBadge("2026-12-13", "2026-12-14")).toEqual({ label: "1일 지남", tone: "err" });
  });

  it("배지 주황·탐색 배지는 같은 기준(3근무일): 수요일에 다음 주 월요일은 급함, 화요일은 아님", () => {
    const wed = "2026-12-09";
    expect(workdaysLeft("2026-12-14", wed)).toBe(3);
    expect(dueBadge("2026-12-14", wed).tone).toBe("warn");
    expect(urgentCount([item("2026-12-14")], wed)).toBe(1);
    expect(dueBadge("2026-12-15", wed).tone).toBeUndefined();
    expect(urgentCount([item("2026-12-15")], wed)).toBe(0);
    // 몇 주 뒤도 근무일로 센다
    expect(workdaysLeft("2027-01-08", wed)).toBe(22);
  });
});

/** 63차: 공휴일이 빠져 설 연휴 다음날 기한이 연휴 앞 금요일에 "4근무일"(급하지 않음)으로 보였고, 공휴일 기한의 앞 근무일을 알리지 않았다.
 *  엔진 inbox_list 의 holidays(관공서 공휴일·대체공휴일·기관 휴일)로 센다 */
describe("공휴일을 뺀 근무일", () => {
  const item = (due: string) => ({ id: due, path: `/x/${due}.hwpx`, name: "a", added_at: "", status: "todo", requests: [], due }) as InboxItem;
  // 2026 설 연휴(2.16~18)와 기관이 더한 지방선거일(6.3)
  const off = offDaysOf([
    { date: "2026-02-16", name: "설날 전날" }, { date: "2026-02-17", name: "설날" }, { date: "2026-02-18", name: "설날 다음날" },
    { date: "2026-06-03", name: "지방선거" },
  ]);
  const fri = "2026-02-13";

  it("설 연휴 다음날(목) 기한은 연휴 앞 금요일에 1근무일 남음: 급한 공문", () => {
    expect(workdaysLeft("2026-02-19", fri, off)).toBe(1);
    expect(dueBadge("2026-02-19", fri, off).tone).toBe("warn");
    // 다음 주 월요일(2.23)도 3근무일, 화요일(2.24)은 4근무일
    expect(urgentCount([item("2026-02-19"), item("2026-02-23"), item("2026-02-24")], fri, off)).toBe(2);
  });

  it("공휴일 기한은 앞 근무일까지, 까닭과 날짜를 알린다", () => {
    expect(workDue("2026-02-17", off)).toBe("2026-02-13");
    expect(dueBadge("2026-02-17", fri, off)).toEqual({ label: "D-4", tone: "err", tip: "기한이 공휴일(설날)이라 앞 근무일 2. 13.(금)까지 처리해야 합니다" });
    // 주말과 이어진 연휴: 일요일 기한도 연휴 앞 금요일까지
    expect(workDue("2026-02-15", off)).toBe("2026-02-13");
  });

  it("기관이 더한 날(선거일)도 뺀다", () => {
    expect(workdaysLeft("2026-06-04", "2026-06-01", off)).toBe(2);
    expect(workDue("2026-06-03", off)).toBe("2026-06-02");
  });

  it("공휴일을 모르면(목록 없음) 예전처럼 주말만", () => {
    expect(workdaysLeft("2026-02-19", fri)).toBe(4);
    expect(workDue("2026-02-17")).toBe("2026-02-17");
  });
});

describe("dueToSave", () => {
  it("달력의 삭제로 비우면 기한 지우기로 저장한다", () => {
    expect(dueToSave("", false, "2026-11-20")).toBe("");
  });

  it("칸을 덜 채운 중의 빈 값은 저장하지 않는다 (치던 날짜가 지워지지 않게)", () => {
    expect(dueToSave("", true, "2026-11-20")).toBeNull();
  });

  it("기한이 없던 칸을 비우면 저장할 것이 없다", () => {
    expect(dueToSave("", false, null)).toBeNull();
    expect(dueToSave("", false, "")).toBeNull();
  });

  it("고른 날짜는 저장하고, 연도를 치는 중의 날짜와 같은 날짜는 저장하지 않는다", () => {
    expect(dueToSave("2026-12-01", false, "2026-11-20")).toBe("2026-12-01");
    expect(dueToSave("0202-12-01", false, "2026-11-20")).toBeNull();
    expect(dueToSave("2026-11-20", false, "2026-11-20")).toBeNull();
  });
});
