/** 관공서 공휴일: 받은 공문 기한의 근무일 셈에 쓴다 (「관공서의 공휴일에 관한 규정」)
 *
 * 양력 고정일: 1월 1일, 삼일절(3.1), 노동절(5.1), 어린이날(5.5), 현충일(6.6), 제헌절(7.17), 광복절(8.15), 개천절(10.3), 한글날(10.9), 성탄절(12.25).
 * 노동절·제헌절은 2026년부터다(2026. 4. 30. 개정 대통령령 제36290호: 노동절은 2026. 5. 1., 제헌절은 2026. 5. 11. 시행).
 * 표에 없을 때는 기한이 7월 17일인 공문을 쉬는 날 당일까지 처리해도 되는 것으로 셌다(65차).
 * 음력: 설날 전날·당일·다음날(음 1.1 앞뒤), 부처님오신날(음 4.8), 추석 전날·당일·다음날(음 8.15 앞뒤). 윤달은 보지 않는다.
 * 양력↔음력은 내장 Intl.DateTimeFormat 의 dangi(한국) 달력으로 계산한다(Node·Chromium·WebKit 모두 된다, 63차 확인).
 * 대체공휴일: 설·추석 연휴가 일요일이나 다른 공휴일과 겹치면 연휴 다음 첫 비공휴일, 삼일절·노동절·어린이날·제헌절·
 * 광복절·개천절·한글날·부처님오신날·성탄절이 토·일요일이나 다른 공휴일과 겹치면 그날 다음 첫 비공휴일. 대체공휴일끼리 겹치면 그다음 비공휴일까지.
 * 1월 1일·현충일은 대체공휴일이 없다. 선거일·임시공휴일은 계산할 수 없어 설정(org.holidays, 기관 정책으로도)에서 더한다.
 */

export interface Holiday {
  /** YYYY-MM-DD */
  date: string;
  /** 쉬는 날 이름 (같은 날 둘이면 가운뎃점으로 잇는다) */
  name: string;
}

/** sub: 토·일·다른 공휴일과 겹치면 대체공휴일, none: 대체공휴일 없음, block: 설·추석 연휴(일요일·다른 공휴일과 겹치면) */
type Kind = 'sub' | 'none' | 'block';
type Entry = { day: number; name: string; kind: Kind; blockEnd?: number };

const DAY_MS = 86_400_000;
const pad = (n: number) => String(n).padStart(2, '0');
const dayOf = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d) / DAY_MS;
const isoOf = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10);
/** 0 일요일 ~ 6 토요일 */
const weekdayOf = (day: number) => new Date(day * DAY_MS).getUTCDay();

/** [달, 날, 이름, 대체공휴일 갈래, 처음 쉬는 해(없으면 늘)] */
const FIXED: Array<[number, number, string, Kind, number?]> = [
  [1, 1, '1월 1일', 'none'], [3, 1, '삼일절', 'sub'], [5, 1, '노동절', 'sub', 2026], [5, 5, '어린이날', 'sub'], [6, 6, '현충일', 'none'],
  [7, 17, '제헌절', 'sub', 2026], [8, 15, '광복절', 'sub'], [10, 3, '개천절', 'sub'], [10, 9, '한글날', 'sub'], [12, 25, '성탄절', 'sub'],
];

/** dangi 달력 (UTC 자정 기준 날짜 → 음력 달·날). 이 달력이 없는 실행에서는 null: 음력 공휴일을 빼고 센다 */
const LUNAR: Intl.DateTimeFormat | null = (() => {
  try {
    const f = new Intl.DateTimeFormat('en-US-u-ca-dangi', { timeZone: 'UTC', month: 'numeric', day: 'numeric' });
    return f.resolvedOptions().calendar === 'dangi' ? f : null;
  } catch {
    return null;
  }
})();

/** 이 실행에서 음력 공휴일을 계산할 수 있는가 */
export const lunarSupported = (): boolean => LUNAR !== null;

/** 양력 날(UTC 일 번호) → 음력 [달, 날]. 윤달이면("6bis") null */
function lunarOf(day: number): [number, number] | null {
  let month = '';
  let date = '';
  for (const p of LUNAR!.formatToParts(new Date(day * DAY_MS))) {
    if (p.type === 'month') month = p.value;
    else if (p.type === 'day') date = p.value;
  }
  return /^\d+$/.test(month) && /^\d+$/.test(date) ? [Number(month), Number(date)] : null;
}

/** 그 해(양력)에 든 음력 날의 양력 날. 설은 1월 중순~2월 하순, 부처님오신날은 4월 하순~6월 초, 추석은 9월~10월 중순 안에서 찾는다 */
function solarOfLunar(year: number, month: number, date: number, from: [number, number], to: [number, number]): number | undefined {
  for (let d = dayOf(year, ...from); d <= dayOf(year, ...to); d++) {
    const l = lunarOf(d);
    if (l && l[0] === month && l[1] === date) return d;
  }
  return undefined;
}

function entriesOf(year: number): Entry[] {
  const out: Entry[] = FIXED.filter(([, , , , from]) => year >= (from ?? 0)).map(([m, d, name, kind]) => ({ day: dayOf(year, m, d), name, kind }));
  if (!LUNAR) return out;
  const seol = solarOfLunar(year, 1, 1, [1, 15], [2, 28]);
  if (seol !== undefined) {
    out.push({ day: seol - 1, name: '설날 전날', kind: 'block', blockEnd: seol + 1 }, { day: seol, name: '설날', kind: 'block', blockEnd: seol + 1 },
      { day: seol + 1, name: '설날 다음날', kind: 'block', blockEnd: seol + 1 });
  }
  const buddha = solarOfLunar(year, 4, 8, [4, 15], [6, 15]);
  if (buddha !== undefined) out.push({ day: buddha, name: '부처님오신날', kind: 'sub' });
  const chuseok = solarOfLunar(year, 8, 15, [9, 1], [10, 15]);
  if (chuseok !== undefined) {
    out.push({ day: chuseok - 1, name: '추석 전날', kind: 'block', blockEnd: chuseok + 1 }, { day: chuseok, name: '추석', kind: 'block', blockEnd: chuseok + 1 },
      { day: chuseok + 1, name: '추석 다음날', kind: 'block', blockEnd: chuseok + 1 });
  }
  return out;
}

const cache = new Map<number, Holiday[]>();

/** 그 해의 관공서 공휴일 (일요일 빼고, 대체공휴일 포함, 날짜 순) */
export function holidaysOf(year: number): Holiday[] {
  const hit = cache.get(year);
  if (hit) return hit;
  // 연말 공휴일의 대체공휴일은 다음 해로 넘어갈 수 있고(12.25 토요일 → 12.27), 다음 해 설 연휴 앞은 이 해에 안 든다: 그 해 것만 셈한 뒤 그 해 날짜만 둔다
  const entries = entriesOf(year).sort((a, b) => a.day - b.day);
  const byDay = new Map<number, Entry[]>();
  for (const e of entries) byDay.set(e.day, [...(byDay.get(e.day) ?? []), e]);
  const taken = new Set(byDay.keys());
  const subs: number[] = [];
  for (const [day, list] of [...byDay].sort((a, b) => a[0] - b[0])) {
    const wd = weekdayOf(day);
    const lost = list.filter((e) => e.kind !== 'none' && (list.length > 1 || wd === 0 || (wd === 6 && e.kind === 'sub')));
    // 평일에 겹치면 그날 하나는 쉬는 날로 남는다(어린이날과 부처님오신날이 같은 월요일이면 대체공휴일은 하루)
    const n = wd === 0 || wd === 6 ? lost.length : Math.min(lost.length, list.length - 1);
    for (let k = 0; k < n; k++) {
      // 설·추석 연휴 안이면 연휴 다음부터, 그 밖은 그날 다음부터: 토·일, 공휴일, 이미 정한 대체공휴일이 아닌 첫날
      let d = Math.max(day, ...list.map((e) => e.blockEnd ?? day)) + 1;
      while (weekdayOf(d) === 0 || weekdayOf(d) === 6 || taken.has(d)) d++;
      taken.add(d);
      subs.push(d);
    }
  }
  const out: Holiday[] = [
    ...[...byDay].map(([day, list]) => ({ date: isoOf(day), name: list.map((e) => e.name).join('·') })),
    ...subs.map((day) => ({ date: isoOf(day), name: '대체공휴일' })),
  ].filter((h) => h.date.startsWith(`${year}-`)).sort((a, b) => a.date.localeCompare(b.date));
  cache.set(year, out);
  return out;
}

/** 기관 휴일 한 줄의 글자 상한 (설정 목록 항목 상한과 같다) */
export const MAX_HOLIDAY_LINE = 200;

/** 설정의 기관 휴일 한 줄: "2026-06-03" 또는 "2026-06-03 지방선거" (이름이 없으면 "기관 지정 휴일").
 *  끝 빈칸을 먼저 걷고 이름은 빈칸 뒤 첫 글자부터 읽는다: 예전 꼴 (?:\s+(.+?))?\s*$ 는 이름 뒤 긴 빈칸에 제곱으로 걸려
 *  빈칸 3만 2천 자 한 줄에 0.5초, 4천 자 100줄에 0.8초 멈췄다(64차). 상한을 넘는 줄은 날로 보지 않는다 */
export function parseExtraHoliday(line: string): Holiday | undefined {
  if (line.length > MAX_HOLIDAY_LINE) return undefined;
  const m = /^\s*(\d{4})-(\d{2})-(\d{2})(?:\s+(\S.*))?$/.exec(line.trimEnd());
  if (!m) return undefined;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return undefined;
  return { date: `${y}-${pad(mo)}-${pad(d)}`, name: m[4] || '기관 지정 휴일' };
}

/** from~to 해의 공휴일과 기관이 더한 날(같은 날이면 이름을 잇는다), 날짜 순 */
export function holidaysBetween(from: number, to: number, extra: readonly string[] = []): Holiday[] {
  const byDate = new Map<string, string[]>();
  const add = (h: Holiday) => {
    const names = byDate.get(h.date) ?? [];
    if (!names.includes(h.name)) byDate.set(h.date, [...names, h.name]);
  };
  for (let y = from; y <= to; y++) holidaysOf(y).forEach(add);
  for (const line of extra) {
    // 손으로 고친 설정의 글자 아닌 항목은 건너뛴다
    const h = typeof line === 'string' ? parseExtraHoliday(line) : undefined;
    if (h) add(h);
  }
  return [...byDate].map(([date, names]) => ({ date, name: names.join('·') })).sort((a, b) => a.date.localeCompare(b.date));
}
