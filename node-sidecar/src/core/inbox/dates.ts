/** 받은 공문 날짜 읽기 — 공문 날짜 표기(2026. 10. 23.(금) · '26.6.18. · 10월 23일 · 10. 23.)를 YYYY-MM-DD 로
 *
 * 연도가 없으면 기준일(시행일, 없으면 오늘)의 연도. 그 해로는 기준일보다 반년 넘게 앞이면 다음 해(12월 시행 공문의 "1. 5.까지").
 * 연도 없이 요일이 적혀 있으면 요일이 맞는 해(기준일 앞뒤 한 해 가운데 가까운 쪽)를 고른다(10. 30.(토) → 2027년).
 * 연도가 적혀 있으면 요일이 날짜와 어긋나도 날짜를 믿는다.
 */

/** 날짜 하나 — 캡처하면 (4자리 연도)('26 꼴 연도)(월)(일).
 *  월과 일 사이 줄표는 연도가 앞에 있을 때만 받는다(2026-10-23). 연도 없는 "2-3"은 날짜보다 번호일 때가 많다
 *  ("서식 2-1부터 2-3까지"를 2월 3일 기한으로 읽으면 안 된다).
 *  두 자리 연도는 작은따옴표가 있거나('26.6.18.), 없으면 점으로 붙여 쓴 세 마디(25.10.23.)·첫 마디가 13 이상인 세 마디(26. 10. 30.)일 때만 연도로 읽는다 */
function datePattern(capture: boolean): string {
  const g = capture ? '(' : '(?:';
  const year = String.raw`(?:\d{4}|['‘’]?\d{2})\s*[.년/-]\s*`;
  // 띄어 쓴 세 마디("26. 10. 30.")는 첫 마디가 달일 수 없을 때(13 이상)만: "10. 11. 12." 는 연도가 아니다
  const bareYear = String.raw`(?=\d{2}\.(?:0?[1-9]|1[0-2])\.(?:0?[1-9]|[12]\d|3[01])(?!\d)|(?:1[3-9]|[2-9]\d)\.\s+(?:0?[1-9]|1[0-2])\.\s*(?:0?[1-9]|[12]\d|3[01])(?!\d))`;
  return String.raw`(?<![\d.])(?:${g}\d{4})\s*[.년/-]\s*|(?:['‘’]|${bareYear})${g}\d{2})\s*[.년/-]\s*)?${g}\d{1,2})\s*(?:[.월/]|-(?<=${year}\d{1,2}\s*-))\s*${g}\d{1,2})(?:\s*일|\.(?!\d))?`;
}

const DATE = datePattern(true);
const DATE_NC = datePattern(false);
/** 괄호 속 요일 글자: 한글과 한자("(金)") */
const WD = '[월화수목금토일月火水木金土日]';
/** 한자 요일 → 한글 (요일로 해를 고를 때) */
const HANJA_WDAY: Record<string, string> = { 日: '일', 月: '월', 火: '화', 水: '수', 木: '목', 金: '금', 土: '토' };
/** (금) · （금） · (金) · (금요일) · 금요일. 전각 괄호·한자 요일은 PDF 글 뽑기·옛 서식에서 나온다(못 받으면 "…까지" 기한이 빠졌다) */
const WDAY = String.raw`(?:\s*[(（]\s*${WD}(?:요일)?\s*[)）]|\s*[월화수목금토일]요일)?`;
/** 같은 꼴, 요일 글자를 잡는다 (기한 날짜 바로 뒤, 묶음 둘 중 하나) */
const WDAY_C = String.raw`(?:\s*[(（]\s*(${WD})(?:요일)?\s*[)）]|\s*([월화수목금토일])요일)?`;
/** 18:00 · 오후 6시 · 18시 30분. 날짜와 시각 사이 쉼표("12. 18.(금), 18:00까지")도 받는다: 실제 문서 490건 가운데 11건이 이렇게 쓰는데
 *  못 받으면 "…까지" 가 통째로 기한에서 빠졌다(65차) */
const COMMA = String.raw`\s*(?:[,，]\s*)?`;
/** 시각 앞의 때 말: 오전·오후와 "낮 12시"·"밤 12시"·"저녁 6시"·"아침 9시" */
const AMPM = '오전|오후|낮|밤|저녁|아침';
/** 시각에 괄호로 덧붙인 풀이: "12:00(정오)" · "정오(12:00)" */
const NOON_NOTE = String.raw`(?:\s*[(（]\s*(?:자정|정오)\s*[)）])?`;
const CLOCK_NOTE = String.raw`(?:\s*[(（]\s*\d{1,2}\s*:\s*\d{2}\s*[)）])?`;
/** 시각 하나: 18:00 · 18:00시 · 오후 6시 · 낮 12시 · 18시 30분 · 12:00(정오) · 자정 · 정오 */
const ONE_TIME = String.raw`(?:(?:${AMPM})\s*)?\d{1,2}\s*(?::\s*\d{2}(?:\s*시(?!간))?|시(?!간)(?:\s*\d{1,2}\s*분)?)${NOON_NOTE}|(?:자정|정오)${CLOCK_NOTE}`;
/** 기한 날짜 뒤 시각. 여는 시각부터의 범위("09:00~18:00까지"·"오전 9시부터 오후 6시까지")와 "18:00 이전까지" 도 받는다:
 *  시각 하나만 받아 날짜와 "까지" 사이에 범위가 끼면 기한이 통째로 빠졌다(줄로 쓴 "제출기한: … 09:00~18:00" 은 잡혔다) */
const TIME = String.raw`(?:${COMMA}(?:(?:${ONE_TIME})\s*(?:부터|[~∼～-])\s*)?(?:${ONE_TIME})(?:\s*이전)?)?`;
/** 범위의 앞 날짜(9월 28일~ · 10. 1.부터) — 지울 때 같이 지운다 */
// 앞 날짜 뒤 시각(10. 5.(월) 09:00 ~)도 받는다: 안 받으면 기간 끝 날짜를 기한으로 못 읽었다
const RANGE_HEAD = String.raw`(?:${DATE_NC}${WDAY}${TIME}\s*(?:부터|[~∼～-])\s*)?`;

/** "~까지" 기한: 범위 앞 날짜 + 날짜 + 요일 + 시각 + 까지(PDF 글은 "까 지"로 갈라지기도 한다). 마지막 네 묶음이 기한 날짜 */
/** 요청하는 말 — "…까지" 뒤에 이런 말이 이어지면 기한이다 */
const REQUEST = '제출|회신|통보|신청|접수|등록|송부|보내|알려|납부|참석|입력|작성|완료|마감|회보|보고|요청|주시기|바랍니다|바람';
/** "…까지" 앞의 한 자리 두 마디(4.5)는 소수일 때가 많다("평점 4.5까지 인정"). 끝 점·"일"·요일이 없고 앞에 기간 표시(~·부터)도 없으면,
 *  뒤에 요청하는 말이 이어질 때만 날짜로 읽는다("5.9까지 제출하여 주시기 바랍니다"). 기한 이름표·물결 뒤의 날짜에는 이 판정을 쓰지 않는다 */
const NOT_DECIMAL = String.raw`(?:(?<=(?:부터|[~∼～-])\s*)|(?!\d\.\d(?![\d.]|\s*일|\s*[(（]\s*${WD}|\s*[월화수목금토일]요일)(?!${TIME}\s*까\s?지[^\n]{0,40}?(?:${REQUEST}))))`;
// "9. 30.까지의 실적"은 기한이 아니라 실적의 범위다(붙여 쓴 꾸밈 "의"): 기한으로 잡으면 진짜 기한 "10. 15.까지 제출"이 빠졌다.
// 띄어 쓴 "까지 의견"은 그대로 기한
/** "까지" 자리의 "한"·"限"("12. 18.(금)한 제출"·"17:00 한"): 날짜 끝이나 시각에 바로 붙은 "한"("한·미 회의"는 아니다)과, 요일 괄호·시각 뒤에
 *  띄어 쓴 "한" 가운데 거기서 글이 끝나거나 요청하는 말이 바로 이어지는 것만(사이에는 "결과를"·"공문으로" 같은 목적어·보내는 길까지).
 *  띄어 쓴 "한"은 하나·'하다'일 때도 많다: 스무 글자 안의 요청 말만 보면 "14:00 한 자리에 모여 … 참석"의 모이는 날과 "(화) 한 회의 결과를 제출"의 회의 날이
 *  기한이 되고 요청 글은 "자리에 모여 참석"으로 잘렸다(65차 재검토). 뒤에 "까지"가 따로 있으면 그쪽이 기한이다 */
const HAN_ONE = '(?:차례|번|명|분|건|곳|개|부|장|팀|사람|기관|부서|장소|자리|시민|주민|민원)(?:[을를로씩만]|으로|\\s)';
const HAN_OBJ = String.raw`\S{1,20}[을를]\s`;
const HAN_WAY = String.raw`(?:\S{1,20}\s)?\S{0,20}(?:공문|메일|우편|팩스|시스템|온라인|서면|방문)\S{0,20}\s`;
const HAN = String.raw`(?<=[)）.시분일]|:\s?\d{2})한(?![가-힣·ㆍ・/-])|\s(?<=(?:[)）]|요일|시|분|:\s?\d{2})\s)한(?=\s*(?:[).,）(（]|(?![^\n]))|\s(?!${HAN_ONE})(?![^\n]{0,80}까\s?지)(?:${HAN_OBJ}|${HAN_WAY}){0,2}(?:${REQUEST})(?![을를의은는이가에와과도서내]))`;
const END = String.raw`(?:\s*까\s?지(?!의(?![가-힣]))|\s*限|${HAN})`;
/** 날짜·시각과 "까지" 사이의 때 말: "오전까지"·"오전 중까지"(낮 12시로 읽는다), "업무시간 종료 전까지"·"근무시간 내까지"·"퇴근 전까지"(시각은 적지 않는다).
 *  이런 말이 끼면 "…까지" 가 통째로 기한에서 빠져 기한 없는 요청으로 들어갔다. 바로 뒤가 "까지" 일 때만("오전 회의 결과까지 반영" 은 아니다) */
const SOFT = String.raw`(?:(?:\s*(?:오전|오후)(?:\s*중)?|\s*(?:업무|근무|일과)\s*(?:시간)?\s*(?:종료|마감)?\s*(?:전|시|내|중)|\s*퇴근\s*(?:전|시간?))(?=\s*까\s?지))?`;
export const UNTIL_SRC = `${RANGE_HEAD}${NOT_DECIMAL}${DATE}${WDAY_C}${TIME}${SOFT}${END}`;
/** 물결 기한 "~10.16." · "~ 2026. 10. 16." — 앞에 날짜·요일 괄호가 없는 물결만 (있으면 "10. 1.(목) ~ 10. 5." 같은 기간).
 *  괄호 속 물결("확정통보(~10월 28일)" · "과제공고(~5월4주)")은 보내는 쪽 일정이 많아 기한으로 보지 않는다 */
// "11월 2일 ~ 11월 6일 교육에 참석"처럼 "일" 로 끝난 날짜 뒤 물결도 기간이다(교육 기간 끝을 기한으로 잡았다)
const TILDE_SRC = `(?<![\\d.)(]\\s*|\\d\\s*일\\s*)[~∼～]\\s*${DATE}${WDAY_C}${TIME}(?![\\d.가-힣]|\\s*까\\s?지)`;
/** "제출기한: 날짜" · "기한 : 날짜" · "마감일: 날짜" (까지는 있어도 없어도) — 1묶음이 앞말(제출·납부…) */
// "제출기한: 10. 12.(월) ~ 10. 23.(금)" 처럼 범위로 적었으면 끝 날짜가 기한(앞 날짜를 기한으로 잡았다)
// "제출기일"은 표 머리(DUE_HEAD)에서만 받고 줄에서는 못 읽었다. "만기일"·"변론기일"은 할 일의 기한이 아니라 내는 말 뒤의 기일만
const LABEL_SRC = String.raw`(?:^|[\s(·:])([가-힣]{0,6}?)\s*(?:기\s*한|마감(?:\s*일(?:시)?)?|(?<=(?:제출|회신|보고|신청|접수|등록|송부|납부)\s?)기일)\s*(?:은|는)?\s*[:：]?\s*(?:${DATE_NC}${WDAY}${TIME}\s*[~∼～-]\s*)?${DATE}${WDAY_C}`;
/** "설문조사: ~10.23." — 쌍점 뒤 물결 날짜, 1묶음이 앞말 */
const TILDE_LABEL_SRC = String.raw`^(?:[가-하]\.\s*|\d{1,2}\)\s*|[-·○ㅇ]\s*)?([가-힣A-Za-z0-9·]{2,12}(?:\s[가-힣A-Za-z0-9·]{1,12}){0,2})\s*[:：]\s*[~∼～]\s*${DATE}${WDAY_C}`;
/** "신청기간: 10. 1. ~ 10. 23." — 끝 날짜가 기한 */
const PERIOD_SRC = String.raw`(신청|접수|제출|등록|모집)\s*기\s*간\s*(?:은|는)?\s*[:：]?\s*${DATE_NC}${WDAY}${TIME}\s*[~∼～-]\s*${DATE}${WDAY_C}`;

const pad = (n: number) => String(n).padStart(2, '0');

const WEEKDAYS = '일월화수목금토';
const DAY_MS = 86_400_000;

/** 기준일이 시행일이 아니라 공문을 넣은 날(오늘)이라는 표지: 연도 없는 날짜가 기준일 앞뒤 어느 쪽에도 올 수 있다 */
export const aroundDay = (iso: string) => `${iso}~`;

/** 넣은 날 기준일 때 지난 날짜로 볼 창(일). 받은 공문의 기한은 거의 앞으로 올 날이다: 늦게 넣은 공문의 지난 기한만 이 안에 든다 */
const PAST_WINDOW = 60;

/** 연도 없는 날짜의 해 — 기준 해로 두되 기준일보다 반년(183일) 넘게 앞이면 다음 해.
 *  기준일이 넣은 날(aroundDay)이면 지난 쪽은 60일 창만 본다: 그보다 앞이면 다음 해, 앞으로 305일 넘게 뒤면 지난해
 *  (1월 3일에 넣은 "12. 30.까지" 는 지난해 12월. 앞뒤 반년으로 가르면 6월 20일에 넣은 "12. 31.까지" 가 지난해가 되어 "171일 지남"으로 보였다).
 *  시행일이 기준이면 기한은 시행일 뒤에 오니 그대로 둔다.
 *  요일이 있으면 그 해가 요일과 맞는지 보고, 안 맞으면 기준일 앞뒤 한 해에서 요일이 맞는 가까운 해 */
function guessYear(month: number, day: number, refRaw: string, wday?: string): number {
  const around = refRaw.endsWith('~');
  const ref = around ? refRaw.slice(0, -1) : refRaw;
  const refYear = Number(ref.slice(0, 4));
  const refT = Date.UTC(refYear, Number(ref.slice(5, 7)) - 1, Number(ref.slice(8, 10)));
  const at = (y: number) => Date.UTC(y, month - 1, day);
  const year = around
    ? refT - at(refYear) > PAST_WINDOW * DAY_MS ? refYear + 1 : at(refYear) - refT > (365 - PAST_WINDOW) * DAY_MS ? refYear - 1 : refYear
    : refT - at(refYear) > 183 * DAY_MS ? refYear + 1 : refYear;
  if (!wday) return year;
  const fits = (y: number) => {
    const dt = new Date(at(y));
    return dt.getUTCMonth() === month - 1 && WEEKDAYS[dt.getUTCDay()] === wday;
  };
  if (fits(year)) return year;
  // 넣은 날 기준으로 지난 날짜라 다음 해로 올렸는데 요일은 올해와 맞으면 올해(지난 기한): 시행일을 못 읽은 공문의 "10. 16.(금)까지" 를
  // 12월에 넣으면 다음 해 토요일이 기한이 되어 "기한 지남"에서 빠졌다
  if (around && year !== refYear && fits(refYear)) return refYear;
  // 기본 해의 날짜가 기준일 뒤(앞으로 올 날)면 요일이 달라도 그 해를 둔다. 날짜만 하루 당기고 요일을 안 고친 공문이 흔하다
  // ("11. 19.(금)", 실제는 목요일): 요일에 맞추면 기한이 다음 해로 가서 접수함에서 한 해 뒤 일로 밀린다.
  // 요일로 해를 고르는 것은 기본 해의 날짜가 이미 지났을 때만 한다
  if (at(year) >= refT) return year;
  // 기준일(시행일)보다 한 달 넘게 앞선 해는 고르지 않는다. 요일을 하루 틀리게 적은 공문("11. 20.(목)", 실제는 금요일)의
  // 기한이 지난해로 잡히면 안 된다. 요일이 맞는 해가 없으면 기본 해를 둔다
  const near = [refYear - 1, refYear, refYear + 1]
    .filter((y) => y !== year && fits(y) && at(y) >= refT - 31 * DAY_MS)
    .sort((a, b) => Math.abs(at(a) - refT) - Math.abs(at(b) - refT));
  return near[0] ?? year;
}

/** 묶음 값 → YYYY-MM-DD (없는 날짜면 undefined). ref 는 기준일 YYYY-MM-DD, wday 는 날짜 뒤에 적힌 요일 글자(일~토) */
export function isoOf(y4: string | undefined, y2: string | undefined, m: string, d: string, ref: string, wday?: string): string | undefined {
  const month = Number(m);
  const day = Number(d);
  const year = y4 ? Number(y4) : y2 ? 2000 + Number(y2) : guessYear(month, day, ref, wday && (HANJA_WDAY[wday] ?? wday));
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (year < 2000 || year > 2099 || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) return undefined;
  return `${year}-${pad(month)}-${pad(day)}`;
}

/** 오늘 (이 PC 시각 기준) YYYY-MM-DD */
export function todayIso(now = new Date()): string {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** YYYY-MM-DD 이고 실제 있는 날짜인가 */
export function isIsoDate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  return Boolean(m && isoOf(m[1], undefined, m[2], m[3], s) === s);
}

/** 표의 기한 칸 값: 기간("12. 14.(월) ~ 12. 18.(금)")이면 끝 날짜, 물결로 시작하면("~12. 18.(금)") 물결 뒤 날짜.
 *  칸의 첫 날짜만 읽어 기간의 시작일이 기한이 되거나, 물결로 시작하는 칸은 기한을 못 잡았다 */
export function dueInCell(text: string, ref: string): string | undefined {
  const m = new RegExp(`^\\s*(?:${DATE_NC}${WDAY}${TIME}\\s*(?:부터|[~∼～-])\\s*|[~∼～]\\s*)?${DATE}${WDAY_C}`).exec(text);
  return m ? isoOf(m[1], m[2], m[3], m[4], ref, m[5] ?? m[6]) : undefined;
}

/** 글 첫머리의 날짜 (표 칸·시행일) — 연도가 꼭 있어야 하면 needYear */
export function dateAtStart(text: string, ref: string, needYear = false): string | undefined {
  const m = new RegExp(`^\\s*${DATE}${WDAY_C}`).exec(text);
  if (!m || (needYear && !m[1] && !m[2])) return undefined;
  return isoOf(m[1], m[2], m[3], m[4], ref, m[5] ?? m[6]);
}

const CLOCK = String.raw`(${AMPM})?\s*(\d{1,2})\s*(?::\s*(\d{2})(?:\s*시(?!간))?|시(?!간)(?:\s*(\d{1,2})\s*분)?)`;
/** 기한 글 끝(까지 앞)의 시각 ("18:00 이전까지" 의 이전도) */
const CLOCK_END = new RegExp(`${CLOCK}${NOON_NOTE}\\s*(?:이전\\s*)?(?:까\\s?지|한|限)?$`);
/** 자정·정오로 적은 기한 시각 */
const NOON_END = new RegExp(`(자정|정오)${CLOCK_NOTE}\\s*(?:이전\\s*)?(?:까\\s?지|한|限)?$`);
/** "오전까지"·"오전 중까지" 는 낮 12시 */
const AM_END = /오전(?:\s*중)?\s*까\s?지$/;
/** 기한 날짜 바로 뒤의 시각 ("제출기한: 2026. 10. 23.(금) 18:00"). "접수기간: … ~ 12. 18.(금), 09:00~18:00"은 끝 시각이 기한이다:
 *  쉼표 뒤 시각을 받으면서 여는 시각이 기한 시각("09:00까지")이 됐다. "24시간 접수"의 24시는 시각이 아니다(65차 재검토) */
const CLOCK_HEAD = new RegExp(`^${COMMA}(?:(?:(?:오전|오후)\\s*)?\\d{1,2}\\s*(?::\\s*\\d{2}|시(?:\\s*\\d{1,2}\\s*분)?)\\s*(?:부터|[~∼～-])\\s*)?${CLOCK}`);

/** 글에서 시각 → "HH:MM". "14:00" · "오후 2시" · "18시 30분". 오전·오후 없이 1~6시로 적은 것은 근무 시간의 오후로 읽는다("5시까지" 는 17:00) */
function clockIn(re: RegExp, s: string): string | undefined {
  const m = re.exec(s);
  if (!m) return undefined;
  const min = m[3] ?? m[4];
  let hour = Number(m[2]);
  // "저녁 6시"·"밤 10시" 는 오후, "밤 12시" 는 자정(24:00), "낮 1시" 는 13:00
  if ((m[1] === '오후' || m[1] === '저녁' || (m[1] === '밤' && hour >= 6)) && hour < 12) hour += 12;
  else if (m[1] === '밤' && hour === 12) hour = 24;
  else if (m[1] === '오전' && hour === 12) hour = 0;
  // "5시 30분까지" 도 오후로 (쌍점 꼴 "05:30" 만 적힌 그대로: 분이 있으면 오전으로 읽어 05:30 이었다)
  else if ((!m[1] || m[1] === '낮') && m[3] === undefined && hour >= 1 && hour <= 6) hour += 12;
  if (hour > 24 || Number(min ?? 0) > 59 || (hour === 24 && Number(min ?? 0) > 0)) return undefined;
  return `${pad(hour)}:${pad(Number(min ?? 0))}`;
}

/** 기한 하나: 날짜와 적혀 있으면 시각("HH:MM") */
export interface DueHit {
  due: string;
  time?: string;
}

/** 글 속 "~까지"·"(금)한"·"~10.16." 기한 전부 (시각까지) */
export function untilHits(text: string, ref: string): DueHit[] {
  const out: DueHit[] = [];
  const push = (iso: string | undefined, whole: string) => {
    if (!iso) return;
    const noon = NOON_END.exec(whole)?.[1];
    const time = noon ? (noon === '자정' ? '24:00' : '12:00') : AM_END.test(whole) ? '12:00' : clockIn(CLOCK_END, whole);
    out.push(time ? { due: iso, time } : { due: iso });
  };
  for (const src of [UNTIL_SRC, TILDE_SRC]) {
    for (const m of text.matchAll(new RegExp(src, 'g'))) push(isoOf(m[1], m[2], m[3], m[4], ref, m[5] ?? m[6]), m[0]);
  }
  // 끝 날짜를 일만 적은 범위: 앞 날짜의 달(끝 일이 앞 일보다 작으면 다음 달은 드물어 넘긴다)
  for (const m of text.matchAll(new RegExp(DAY_END_SRC, 'g'))) {
    if (Number(m[5]) <= Number(m[4])) continue;
    push(isoOf(m[1], m[2], m[3], m[5], ref, m[6] ?? m[7]), m[0]);
  }
  return out;
}

/** 글 속 "~까지"·"~10.16." 기한 전부 */
export function untilDates(text: string, ref: string): string[] {
  return untilHits(text, ref).map((h) => h.due);
}

/** 끝 날짜를 일만 적은 범위 "10월 19일부터 23일까지" · "10. 19.(월) ~ 23.(금)까지": 1~4묶음 앞 날짜, 5묶음 끝 일, 6·7묶음 요일.
 *  끝 일 뒤에 숫자가 오면("~ 11. 6.") 월·일 날짜라 이 꼴이 아니다 */
const DAY_END_SRC = String.raw`${DATE}${WDAY}${TIME}\s*(?:부터|[~∼～-])\s*(\d{1,2})\s*(?:일|\.)(?!\s*\d)${WDAY_C}${TIME}${END}`;

/** "~까지"·"~10.16." 기한 표현을 지운 글 (요청 문장 다듬기) */
export function stripUntil(text: string): string {
  return text.replace(new RegExp(`${DAY_END_SRC}\\s*`, 'g'), '').replace(new RegExp(`${UNTIL_SRC}\\s*`, 'g'), '').replace(new RegExp(`${TILDE_SRC}\\s*`, 'g'), '');
}

/** 상대 쪽 일정을 뜻하는 기한 앞말. 이행·검수·사용은 넣지 않는다: 감사 처분요구·시정의 "이행기한"은 받은 기관이 할 일이다 */
const THEIR_SCHEDULE = /^(?:납품|납기|준공|착공|완공|계약|공사|하자|보증|유효|만료)/;

/** 기한 칸 한 줄: "제출기한: 날짜" · "신청기간: 날짜~날짜" · "설문조사: ~날짜". label 은 앞말(제출·납부…, 없으면 빈 문자열), 날짜 뒤에 시각이 있으면 time */
export function labeledDue(line: string, ref: string): { label: string; due: string; time?: string } | undefined {
  const hit = (label: string, due: string, m: RegExpExecArray) => {
    const time = clockIn(CLOCK_HEAD, line.slice(m.index + m[0].length));
    return time ? { label, due, time } : { label, due };
  };
  const p = new RegExp(PERIOD_SRC).exec(line);
  if (p) {
    const due = isoOf(p[2], p[3], p[4], p[5], ref, p[6] ?? p[7]);
    if (due) return hit(p[1], due, p);
  }
  const m = new RegExp(LABEL_SRC).exec(line);
  // 납품·준공·계약 기한처럼 상대(업체·사업자) 일정은 우리가 할 일의 기한이 아니다 (조달청 공문의 "납품기한: 2028.09.30" 이 받은 공문 기한으로 붙었다)
  if (m && THEIR_SCHEDULE.test(m[1])) return undefined;
  if (m) {
    const due = isoOf(m[2], m[3], m[4], m[5], ref, m[6] ?? m[7]);
    return due ? hit(m[1], due, m) : undefined;
  }
  const t = new RegExp(TILDE_LABEL_SRC).exec(line);
  // "운영기간: ~12. 31." · "일시: ~" 같은 기간·일시 줄은 기한이 아니다
  const due = t && !/(?:기\s?간|일\s?시|일\s?정|시\s?간)$/.test(t[1]) ? isoOf(t[2], t[3], t[4], t[5], ref, t[6] ?? t[7]) : undefined;
  return t && due ? hit(t[1], due, t) : undefined;
}
