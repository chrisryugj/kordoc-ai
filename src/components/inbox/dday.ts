/** 받은 공문 기한 셈 — 오늘(이 PC 날짜) 기준 남은 날, 배지, 급한 공문 수, 목록 순서 */

import type { RpcResult } from "../../lib/contract";

export type InboxItem = RpcResult<"inbox_list">["items"][number];

const pad = (n: number) => String(n).padStart(2, "0");

export function todayIso(d = new Date()): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const dayNo = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y, m - 1, d) / 86_400_000;
};

/** 기한까지 남은 날 (지났으면 음수) */
export function daysLeft(due: string, today = todayIso()): number {
  return Math.round(dayNo(due) - dayNo(today));
}

/** 기한이 가깝다고 보는 남은 근무일 수. 배지 색·요약·탐색 배지와 알림·홈 기한 공문이 모두 이것 하나로 가른다
 *  (예전엔 배지 7일·요약 3일·탐색 배지 1일로 갈려 같은 공문이 곳마다 급하기도 하고 아니기도 했다) */
export const SOON_WORKDAYS = 3;

/** 쉬는 날 날짜(YYYY-MM-DD) → 이름. 엔진 inbox_list 의 holidays(관공서 공휴일·대체공휴일·설정의 기관 휴일)로 만든다 */
export type OffDays = ReadonlyMap<string, string>;
const NO_OFF: OffDays = new Map();
export const offDaysOf = (list: ReadonlyArray<{ date: string; name: string }> | undefined): OffDays => new Map((list ?? []).map((h) => [h.date, h.name]));

const isoOfDay = (day: number) => new Date(day * 86_400_000).toISOString().slice(0, 10);
/** 토·일 */
const weekend = (day: number) => [0, 6].includes(((day % 7) + 11) % 7);
/** 근무하지 않는 날: 토·일과 공휴일 */
const offDay = (day: number, off: OffDays) => weekend(day) || off.has(isoOfDay(day));

/** 기한이 쉬는 날(주말·공휴일)이면 그 앞 근무일: 쉬는 날 기한 공문은 앞 근무일까지 처리한다 */
export function workDue(due: string, off: OffDays = NO_OFF): string {
  let day = dayNo(due);
  while (offDay(day, off)) day--;
  return isoOfDay(day);
}

/** 오늘 뒤로 기한(쉬는 날이면 앞 근무일)까지 남은 근무일 수: 0 이면 오늘이 마지막 근무일. 기한이 지났으면 지난 날 수(음수) */
export function workdaysLeft(due: string, today = todayIso(), off: OffDays = NO_OFF): number {
  const n = daysLeft(due, today);
  if (n < 0) return n;
  const from = dayNo(today);
  const span = Math.max(0, Math.round(dayNo(workDue(due, off)) - from));
  let k = Math.floor(span / 7) * 5;
  for (let d = from + Math.floor(span / 7) * 7 + 1; d <= from + span; d++) if (!weekend(d)) k++;
  // 그 사이 평일 공휴일을 뺀다 (공휴일 목록은 몇십 개라 날마다 보는 것보다 싸다)
  const last = isoOfDay(from + span);
  const first = isoOfDay(from + 1);
  for (const date of off.keys()) if (date >= first && date <= last && !weekend(dayNo(date))) k--;
  return k;
}

/** 기한이 쉬는 날이면 화면에 글로 보일 실제 처리 기한 ("공휴일(기독탄신일)이라 12. 24.(목)까지 처리"). 근무일 기한·지난 기한은 없음.
 *  말풍선(배지 data-tip)에만 두면 마우스를 올려야 보이고 키보드·화면 읽기로는 닿지 않았다 */
export function dueShift(due: string, today = todayIso(), off: OffDays = NO_OFF): string | undefined {
  if (daysLeft(due, today) < 0) return undefined;
  const work = workDue(due, off);
  if (work === due) return undefined;
  return `${weekend(dayNo(due)) ? "주말" : `공휴일(${off.get(due)})`}이라 ${dueText(work, today)}까지 처리`;
}

/** 기한 배지: 지남·오늘(쉬는 날 기한이면 앞 근무일부터)은 빨강, 3근무일 안이면 주황, 그 밖은 보통 (색만이 아니라 글자로도 남은 날을 적는다).
 *  tip: 쉬는 날 기한이면 언제까지 처리해야 하는지 */
export function dueBadge(due: string, today = todayIso(), off: OffDays = NO_OFF): { label: string; tone?: "err" | "warn"; tip?: string } {
  const n = daysLeft(due, today);
  if (n < 0) return { label: `${-n}일 지남`, tone: "err" };
  const work = workDue(due, off);
  const why = weekend(dayNo(due)) ? "주말" : `공휴일(${off.get(due)})`;
  const tip = work !== due ? `기한이 ${why}이라 앞 근무일 ${dueText(work, today)}까지 처리해야 합니다` : undefined;
  const w = workdaysLeft(due, today, off);
  const tone = w === 0 ? "err" : w <= SOON_WORKDAYS ? "warn" : undefined;
  return { label: n === 0 ? "오늘" : `D-${n}`, ...(tone ? { tone } : {}), ...(tip ? { tip } : {}) };
}

/** 할 일 가운데 기한이 가까운가: 지났거나 3근무일 안 (쉬는 날 기한은 앞 근무일 기준) */
export function isSoon(it: InboxItem, today = todayIso(), off: OffDays = NO_OFF): boolean {
  return it.status === "todo" && !!it.due && workdaysLeft(it.due, today, off) <= SOON_WORKDAYS;
}

/** 2026-10-23 → "10. 23.(금)" (올해가 아니면 연도까지) */
export function dueText(due: string, today = todayIso()): string {
  const [y, m, d] = due.split("-").map(Number);
  const wd = "일월화수목금토"[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${y !== Number(today.slice(0, 4)) ? `${y}. ` : ""}${m}. ${d}.(${wd})`;
}

/** 할 일 가운데 기한이 지났거나 3근무일 안인 것. 탐색 배지와 알림에 쓴다 */
export function urgentCount(items: InboxItem[], today = todayIso(), off: OffDays = NO_OFF): number {
  return items.filter((it) => isSoon(it, today, off)).length;
}

/** 공문 기한(due)과 같은 날 요청에 적힌 시각 "HH:MM" (없으면 undefined) */
export function dueTimeOf(it: InboxItem): string | undefined {
  return it.due ? it.requests.find((r) => r.due === it.due && r.due_time)?.due_time : undefined;
}

/** "10. 23.(금)" + 시각이 있으면 " 14:00" */
export function dueWithTime(due: string, time: string | undefined, today = todayIso()): string {
  return time ? `${dueText(due, today)} ${time}` : dueText(due, today);
}

/** 뽑은 기한 (요청 기한 중 가장 이른 것). 화면 기한이 이것과 다르면 사람이 고친 것 */
export function autoDue(it: InboxItem): string | undefined {
  return it.requests.map((r) => r.due).filter((d): d is string => Boolean(d)).sort()[0];
}

/** 기한 칸(type=date)에서 바뀐 값 → 저장할 기한, 저장할 것이 없으면 null.
 *  연도를 한 자씩 치는 동안은 0002·0020·0202년 같은 날짜가 지나가므로 2000년 이후만 받는다.
 *  연도가 네 자리를 넘은 날짜(20261-12-24)도 받지 않는다: 날짜 칸은 연도를 여섯 자리까지 받고, 엔진은 그 날짜를 거절한다.
 *  빈 값은 둘이다: 칸을 덜 채운 중(partial: 입력 칸의 badInput)이면 기다리고, 달력의 "삭제"로 비웠으면 기한 지우기("") */
export function dueToSave(v: string, partial: boolean, current: string | null | undefined): string | null {
  if (!v) return !partial && current ? "" : null;
  return v !== current && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number(v.slice(0, 4)) >= 2000 ? v : null;
}

/** 엔진(inbox_list)과 같은 순서: 할 일 먼저 기한 순(기한 없는 것 뒤), 끝난 것은 아래 */
export function sortItems(items: InboxItem[]): InboxItem[] {
  return [...items].sort((a, b) => {
    if (a.status !== b.status) return a.status === "todo" ? -1 : 1;
    if (a.due !== b.due) return !a.due ? 1 : !b.due ? -1 : a.due.localeCompare(b.due);
    return b.added_at.localeCompare(a.added_at);
  });
}
