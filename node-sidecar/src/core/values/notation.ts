/** 글 속의 날짜·시각·금액을 값으로 읽고, 새 값을 그 자리의 표기 그대로 적는다 (바뀐 값 맞추기)
 *
 * "2027. 3. 13.(토)"·"2027-03-13"·"3월 13일" 은 같은 날이고 "1,200,000원"·"120만 원"·"금일백이십만원" 은 같은 금액이다.
 * 자리마다 숫자 사이의 글(점·빈칸·"월")을 그대로 들고 있다가 숫자만 바꿔 적는다. 괄호 안 요일은 새 날짜로 다시 계산한다.
 * 화면도 같은 함수로 적은 값을 확인하므로 의존이 없는 순수 함수만 둔다. 빈칸은 줄을 넘지 않게 [^\S\n] 로만 받는다.
 */

export type Value =
  | { kind: 'date'; y?: number; m: number; d: number }
  | { kind: 'time'; h: number; min: number }
  | { kind: 'money'; won: number }
  | { kind: 'text'; text: string };

/** note: 바꿔 적었지만 사람이 볼 것 */
export interface Written { text: string; note?: string }
export interface Spot {
  start: number;
  end: number;
  value: Value;
  /** 새 값을 이 자리의 표기로. 이 표기로는 정확히 적을 수 없으면 null */
  write(v: Value): Written | null;
}

const S = '[^\\S\\n]';
const WEEK = '일월화수목금토';

function weekday(y: number, m: number, d: number): string | undefined {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? WEEK[t.getUTCDay()] : undefined;
}

// ── 날짜 ──

const YEAR = `((?:19|20)\\d{2}|['’‘]\\d{2})`;
/** 점 날짜. kordoc 은 줄 머리의 "3." 을 "3\." 로 적는다 */
const DOT = new RegExp(`(?<![\\d.])(?:${YEAR}(${S}?\\\\?\\.${S}?))?(\\d{1,2})(${S}?\\\\?\\.${S}?)(\\d{1,2})(\\\\?\\.)?(?!\\d)`, 'g');
const HYPHEN = /(?<![\d\-/.])((?:19|20)\d{2})([-/])(\d{1,2})(\2)(\d{1,2})(?![\d\-/])/g;
const SLASH = /(?<![\d/.])(\d{1,2})(\/)(\d{1,2})(?![\d/])/g;
const KOREAN = new RegExp(`(?<!\\d)(?:${YEAR}(년도?${S}?))?(\\d{1,2})(월${S}?)(\\d{1,2})(일)`, 'g');
const WEEKDAY_PAREN = new RegExp(`(\\*{0,2}${S}?[(（]${S}?)([${WEEK}])(요일)?(?:(${S}?[)）])|(?=${S}?,|${S}\\d{1,2}(?::|시)))`, 'y');
const WEEKDAY_PLAIN = new RegExp(`(${S})([${WEEK}])(요일)`, 'y');
/** 줄 머리의 항목 번호 자리인가 ("1. 3. 13.(금)" 의 1.) */
const LINE_HEAD = new RegExp(`(?:^|\\n|\\|)${S}*(?:#{1,6}${S}+|[-*]${S}+)?$`);

function dateSpots(text: string): Spot[] {
  const out: Spot[] = [];
  const push = (start: number, p: { y?: string; sy?: string; m: string; sm: string; d: string; tail?: string }, bare: (weekday: boolean) => boolean): boolean => {
    const [m, d] = [Number(p.m), Number(p.d)];
    if (m < 1 || m > 12 || d < 1 || d > 31) return false;
    const y = p.y ? (/^\d/.test(p.y) ? Number(p.y) : 2000 + Number(p.y.slice(1))) : undefined;
    let end = start + (p.y ?? '').length + (p.sy ?? '').length + p.m.length + p.sm.length + p.d.length + (p.tail ?? '').length;
    WEEKDAY_PAREN.lastIndex = end;
    WEEKDAY_PLAIN.lastIndex = end;
    const w = WEEKDAY_PAREN.exec(text) ?? WEEKDAY_PLAIN.exec(text);
    if (!p.y && !bare(!!w)) return false;
    if (w) end += w[0].length;
    // 달과 날을 따로 본다 ("’22.04.1." 처럼 섞어 적은 곳이 있다)
    const zero = (a: string, b: string) => a.startsWith('0') || (a.length === 2 && (b.startsWith('0') || (p.sm === '-' && b.length === 2)));
    const fit = (n: number, pad: boolean) => (pad ? String(n).padStart(2, '0') : String(n));
    out.push({
      start, end, value: { kind: 'date', ...(y ? { y } : {}), m, d },
      write(v) {
        if (v.kind !== 'date') return null;
        const ny = v.y ?? y;
        const year = !p.y ? '' : /^\d/.test(p.y) ? String(ny) : `${p.y[0]}${String(ny! % 100).padStart(2, '0')}`;
        const head = `${year}${p.sy ?? ''}${fit(v.m, zero(p.m, p.d))}${p.sm}${fit(v.d, zero(p.d, p.m))}${p.tail ?? ''}`;
        if (!w) return { text: head };
        const wd = ny === undefined ? undefined : weekday(ny, v.m, v.d);
        return wd ? { text: `${head}${w[1]}${wd}${w[3] ?? ''}${w[4] ?? ''}` } : { text: head + w[0], note: '연도를 알 수 없어 요일은 그대로 두었습니다. 요일을 확인하세요.' };
      },
    });
    return true;
  };
  DOT.lastIndex = 0;
  for (let m = DOT.exec(text); m; m = DOT.exec(text)) {
    const [, y, sy, mo, sm, d, tail] = m;
    // 연도 없는 점 날짜는 소수("3.13")·항목 번호와 가르려고 요일이 있거나 "3. 13." 꼴일 때만
    const bare = (w: boolean) => w || (!!tail && /\s$/.test(sm));
    if (!y && LINE_HEAD.test(text.slice(Math.max(0, m.index - 40), m.index))) {
      // "1. 3. 13.(금)": 항목 번호 1 을 달로 읽지 않게 다음 숫자부터 다시 본다
      const next = m.index + mo.length + sm.length;
      if (new RegExp(`^\\d{1,2}${S}?\\\\?\\.${S}?\\d{1,2}\\\\?\\.?(?!\\d)`).test(text.slice(next, next + 12))) { DOT.lastIndex = next; continue; }
    }
    if (!push(m.index, { y, sy, m: mo, sm, d, tail }, bare)) DOT.lastIndex = m.index + (y ?? mo).length;
  }
  for (const m of text.matchAll(HYPHEN)) push(m.index, { y: m[1], sy: m[2], m: m[3], sm: m[4], d: m[5] }, () => true);
  for (const m of text.matchAll(SLASH)) push(m.index, { m: m[1], sm: m[2], d: m[3] }, (w) => w);
  for (const m of text.matchAll(KOREAN)) push(m.index, { y: m[1], sy: m[2], m: m[3], sm: m[4], d: m[5], tail: m[6] }, () => true);
  return out;
}

// ── 시각 ──

const HALF = '(?:(오전|오후|낮|저녁|밤|새벽|아침)([^\\S\\n]?))?';
const CLOCK = new RegExp(`(?<![\\d:.])${HALF}(\\d{1,2})(${S}?[:：]${S}?)(\\d{2})(?![\\d:])`, 'g');
/** "시" 뒤에 올 수 있는 말: "5 시작"·"4 시스템"·"3시간"·"2시도" 는 시각이 아니다 */
const HOUR_END = '(?:(?![가-힣])|(?=에|부터|까지|반|쯤|경|께|정각|전|후|이[^가-힣]|이후|이전|로|의|은|는|를|와|과))';
const HOUR = new RegExp(`(?<![\\d:.,])${HALF}(\\d{1,2})(${S}?시)${HOUR_END}(?:(${S}?)(\\d{1,2})(${S}?분)|(${S}?)반(?=\\s|부터|까지|에|[.,)~\\\\]|$))?`, 'g');

function hour24(half: string | undefined, h: number): number {
  if (!half) return h;
  if (half === '오전' || half === '새벽' || half === '아침') return h === 12 ? 0 : h;
  if (half === '낮') return h <= 5 ? h + 12 : h;
  if (half === '밤' && (h === 12 || h < 6)) return h === 12 ? 0 : h;
  return h < 12 ? h + 12 : h;
}

/** 새 시각에도 맞는 말이면 그대로 (밤 10시 → 밤 11시), 아니면 오전·오후로 */
const HALF_HOURS: Record<string, (h: number) => boolean> = {
  낮: (h) => h >= 12 && h <= 16, 저녁: (h) => h >= 17 && h <= 21, 밤: (h) => h >= 19 || h <= 3, 새벽: (h) => h <= 6, 아침: (h) => h >= 6 && h <= 10,
};

function timeSpots(text: string): Spot[] {
  const out: Spot[] = [];
  const push = (m: RegExpMatchArray, minute: number, tail: (min: number) => string, pad: boolean) => {
    const [half, gap, hText] = [m[1], m[2] ?? '', m[3]];
    const h = hour24(half, Number(hText));
    if (h > 24 || minute > 59) return;
    out.push({
      start: m.index!, end: m.index! + m[0].length, value: { kind: 'time', h, min: minute },
      write(v) {
        if (v.kind !== 'time') return null;
        const name = half && HALF_HOURS[half]?.(v.h) ? half : v.h < 12 ? '오전' : '오후';
        const shown = half ? v.h % 12 || (Number(hText) === 0 ? 0 : 12) : v.h;
        return { text: `${half ? name + gap : ''}${pad ? String(shown).padStart(2, '0') : shown}${m[4]}${tail(v.min)}` };
      },
    });
  };
  const two = (n: number) => String(n).padStart(2, '0');
  for (const m of text.matchAll(CLOCK)) push(m, Number(m[5]), two, m[3].length === 2 && (!m[1] || m[3].startsWith('0')));
  for (const m of text.matchAll(HOUR)) {
    const isHalf = m[8] !== undefined;
    push(m, isHalf ? 30 : Number(m[6] ?? 0), (min) => {
      if (isHalf && min === 30) return `${m[8]}반`;
      if (min === 0 && m[6] !== '00') return '';
      return `${m[5] ?? m[8] ?? ' '}${m[6]?.startsWith('0') ? two(min) : min}${m[7] ?? '분'}`;
    }, /^0\d/.test(m[3]));
  }
  return out;
}

// ── 금액 ──

const NUM = '(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?';
const UNITS = '(?:[천백십]?[조억만]|천|백)';
/** "1,200,000원"·"120만 원"·"3억 5천만원"·"4천5백만원"·"1,200천원". 단위 없는 수는 맨 끝에 한 번만 (되짚기가 늘지 않게 여섯 토막까지) */
const MONEY = new RegExp(`(?<![\\d,.])((?:${NUM}${S}?${UNITS}${S}?){0,6}(?:${NUM})?)(${S}?)원(?![형생소장고칙본래인])`, 'g');
const SEGMENT = new RegExp(`(${NUM})(${S}?)(${UNITS})?(${S}?)`, 'g');
const SMALL: Record<string, number> = { 천: 1000, 백: 100, 십: 10 };
const BIG: Record<string, number> = { 조: 1e12, 억: 1e8, 만: 1e4 };
const group = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/** 천·백은 뒤에 오는 만·억·조까지 묶인다: "4천5백만" 은 (4천+5백)만, "97만 7천" 은 97만+7천 */
function readUnits(segs: Array<{ n: string; unit?: string }>): number {
  let total = 0, part = 0;
  for (const { n, unit = '' } of segs) {
    const big = BIG[unit[unit.length - 1]];
    part += Number(n.replace(/,/g, '')) * (SMALL[unit[0]] ?? 1);
    if (big) { total += part * big; part = 0; }
  }
  return Math.round(total + part);
}

type Thousands = 'num' | 'mixed' | 'spell';
/** 네 자리 묶음 적기: 4,500 · 4천500 · 4천5백 */
function four(n: number, how: Thousands, comma: boolean, gap: string): string {
  const [k, h] = [Math.floor(n / 1000), Math.floor((n % 1000) / 100)];
  if (how === 'num' || (!k && (how === 'mixed' || !h))) return comma ? group(n) : String(n);
  const rest = how === 'mixed' ? n % 1000 : n % 100;
  return [k ? `${k}천` : '', how === 'spell' && h ? `${h}백` : '', rest ? String(rest) : ''].filter(Boolean).join(gap);
}
interface MoneyStyle { man: Thousands; rest: Thousands; comma: boolean; gap: string; inner: string }
/** 만 단위로 끊어 적기: 1억 2,000만 */
function composite(won: number, st: MoneyStyle): string {
  const parts: string[] = [];
  let left = won;
  for (const [name, scale] of Object.entries(BIG)) {
    const q = Math.floor(left / scale);
    left -= q * scale;
    if (q) parts.push(`${four(q, st.man, st.comma, st.inner)}${name}`);
  }
  if (left) parts.push(four(left, st.rest, st.comma, st.inner));
  return parts.join(st.gap);
}
const HOW: Thousands[] = ['num', 'mixed', 'spell'];
/** 지금 글을 그대로 다시 적는 방식을 고른다. 없으면 가장 흔한 꼴 */
function styleOf(body: string, won: number, gap: string): MoneyStyle {
  for (const comma of [true, false]) for (const inner of ['', ' ']) for (const man of HOW) for (const rest of HOW) {
    const st = { man, rest, comma, gap, inner };
    if (composite(won, st) === body) return st;
  }
  return { man: /천(?!원)/.test(body) ? 'spell' : 'num', rest: 'num', comma: true, gap, inner: '' };
}

const DIGITS = '영일이삼사오육칠팔구';
/** 한글 금액. ones: 십·백·천 앞의 "일"도 적는다 (공문서: 금일십일만삼천오백육십원) */
function hangulNumber(won: number, ones: boolean): string {
  let out = '';
  const names = ['', '만', '억', '조'];
  for (let g = names.length - 1; g >= 0; g--) {
    const n = Math.floor(won / 10 ** (g * 4)) % 10000;
    if (!n) continue;
    let s = '';
    for (const [u, scale] of [['천', 1000], ['백', 100], ['십', 10], ['', 1]] as const) {
      const d = Math.floor(n / scale) % 10;
      if (d) s += (d === 1 && u && !ones ? '' : DIGITS[d]) + u;
    }
    out += (s === '일' && g === 1 && !ones ? '' : s) + names[g];
  }
  return out;
}
function readHangul(s: string): number {
  let total = 0, part = 0, digit = 0;
  for (const c of s) {
    const d = DIGITS.indexOf(c);
    if (d >= 0) { digit = d; continue; }
    const small = { 십: 10, 백: 100, 천: 1000 }[c];
    if (small) { part += (digit || 1) * small; digit = 0; continue; }
    total += (part + digit || 1) * { 만: 1e4, 억: 1e8, 조: 1e12 }[c]!;
    part = digit = 0;
  }
  return total + part + digit;
}
const HANGUL_MONEY = new RegExp(`(?<![가-힣])((?:일금|금)${S}?)?([${DIGITS}십백천만억조](?:${S}?[${DIGITS}십백천만억조]){0,30})(${S}?원)`, 'g');

function moneySpots(text: string): Spot[] {
  const out: Spot[] = [];
  for (const m of text.matchAll(MONEY)) {
    const segs = [...m[1].matchAll(SEGMENT)];
    // "0,000,000원" 은 빈 서식의 자리 표시다
    if (!segs.length || segs.some((x) => /^0[\d,]/.test(x[1]))) continue;
    const [, num, space, unit] = segs[0];
    // "25.12원" 같은 단가는 원 단위로 읽으면 다른 값이 된다
    if (!unit && /\.\d*[1-9]/.test(num)) continue;
    const won = readUnits(segs.map((x) => ({ n: x[1], unit: x[3] })));
    // 마지막 단위와 "원" 사이의 빈칸은 단위 쪽이 먼저 가져간다
    const tail = `${segs[segs.length - 1][4]}${m[2]}원`;
    const body = m[1].trimEnd();
    out.push({
      start: m.index, end: m.index + m[0].length, value: { kind: 'money', won },
      write(v) {
        if (v.kind !== 'money') return null;
        const done = (s: string): Written => ({ text: `${s}${tail}` });
        if (segs.length > 1) {
          // "1억 53,387천원": 같은 꼴로 적을 수 없다
          if (segs.some((x) => SMALL[x[3]] && Number(x[1].replace(/,/g, '')) >= 10)) return null;
          const gap = segs.find((x) => BIG[x[3]?.slice(-1)])?.[4] ?? '';
          return done(composite(v.won, styleOf(body, won, gap)) || '0');
        }
        const comma = num.includes(',') || Number(num) < 1000;
        const digits = (s: string) => (comma ? s.replace(/^\d+/, (i) => group(Number(i))) : s);
        if (!unit) return done(digits(num.includes('.') ? v.won.toFixed(num.split('.')[1].length) : String(v.won)));
        const q = v.won / readUnits([{ n: '1', unit }]);
        const dec = num.split('.')[1] ?? '';
        const big = BIG[unit];
        if (Number.isInteger(q) && (unit !== '만' || q < 10000 || won >= 1e8)) return done(`${digits(/^0+$/.test(dec) ? q.toFixed(dec.length) : String(q))}${space}${unit}`);
        if (dec && Math.abs(q * 100 - Math.round(q * 100)) < 1e-9) return done(`${digits(String(Math.round(q * 100) / 100))}${space}${unit}`);
        // "120만원" 을 1억 5,000만원으로, "5천만원" 을 5천5백만원으로. "1,200천원" 은 천원 단위로만 적는다
        if (big) return done(composite(v.won, { man: 'num', rest: 'num', comma: true, gap: ' ', inner: '' }));
        return unit.length > 1 && Number(num) < 10 ? done(composite(v.won, { man: 'spell', rest: 'num', comma: true, gap: ' ', inner: '' })) : null;
      },
    });
  }
  for (const m of text.matchAll(HANGUL_MONEY)) {
    const word = m[2].replace(/\s/g, '');
    // "(단위: 천원)"·"만원" 은 단위 이름이다
    if (!m[1] && !new RegExp(`[${DIGITS}]`).test(word)) continue;
    if (word.length < 2) continue;
    const won = readHangul(word);
    const ones = hangulNumber(won, true) === word;
    if (!ones && hangulNumber(won, false) !== word) continue;
    out.push({
      start: m.index, end: m.index + m[0].length, value: { kind: 'money', won },
      write: (v) => (v.kind === 'money' ? { text: `${m[1] ?? ''}${hangulNumber(v.won, ones)}${m[3]}` } : null),
    });
  }
  return out;
}

// ── 낱말 (장소·이름) ──

const isWord = (c: string | undefined) => !!c && /[가-힣A-Za-z0-9]/.test(c);
const JOSA: Array<[string, string]> = [['을', '를'], ['은', '는'], ['이', '가'], ['과', '와'], ['으로', '로']];
/** 받침에 맞는 조사. 로/으로는 ㄹ 받침도 "로" */
function josaFor(word: string, josa: string): string {
  const pair = JOSA.find((p) => p.includes(josa));
  const code = word.charCodeAt(word.length - 1) - 0xac00;
  if (!pair || code < 0 || code > 11171) return josa;
  const jong = code % 28;
  return pair[jong === 0 || (pair[1] === '로' && jong === 8) ? 1 : 0];
}

/** escape: 새 낱말의 문장부호를 이 글의 표기로 (마크다운·HTML 칸) */
function textSpots(text: string, from: string, escape: (s: string, at: number) => string): Spot[] {
  const chars = [...from].filter((c) => !/\s/.test(c));
  if (!chars.length) return [];
  const re = new RegExp(chars.map((c) => (/[가-힣A-Za-z0-9]/.test(c) ? c : `\\\\?${c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}`)).join(`${S}?`), 'g');
  const out: Spot[] = [];
  for (const m of text.matchAll(re)) {
    // "대회의실" 속의 "회의실" 은 다른 낱말이다. 뒤는 조사가 올 수 있어 보지 않는다
    if (isWord(text[m.index - 1]) && isWord(chars[0])) continue;
    const end = m.index + m[0].length;
    const josa = /^(?:으로|로|[을를은는이가과와])(?![가-힣A-Za-z0-9])/.exec(text.slice(end, end + 3))?.[0] ?? '';
    out.push({
      start: m.index, end: end + josa.length, value: { kind: 'text', text: from },
      write: (v) => (v.kind === 'text' ? { text: escape(v.text, m.index) + (josa && josaFor(v.text, josa)) } : null),
    });
  }
  return out;
}

// ── 값 읽기·보이기 ──

const whole = (spots: Spot[], s: string) => spots.find((x) => x.start === 0 && s.slice(x.end).trim() === '')?.value;

/** 사람이 적은 값. 날짜·시각·금액으로 읽히지 않으면 낱말이다. 없는 날짜(2. 30.)는 undefined */
export function readValue(input: string): Value | undefined {
  const s = input.trim();
  if (!s) return undefined;
  // "3.13"·"3. 13" 처럼 끝 점을 빼고 적은 것도 날짜로
  const date = whole(dateSpots(s), s) ?? (/^\d{1,2}\s?[./]\s?\d{1,2}$/.test(s) ? whole(dateSpots(s.replace(/^(\d{1,2})\s?[./]\s?(\d{1,2})$/, '$1. $2.')), `${s.replace(/^(\d{1,2})\s?[./]\s?(\d{1,2})$/, '$1. $2.')}`) : undefined);
  if (date?.kind === 'date') return weekday(date.y ?? 2028, date.m, date.d) ? date : undefined;
  return whole(timeSpots(s), s) ?? whole(moneySpots(s), s) ?? { kind: 'text', text: s };
}

/** 옛 값 → 새 값으로 바꿀 수 없는 이유 (없으면 빈 글). 화면의 적는 칸과 엔진이 같이 쓴다 */
export function changeProblem(from: string, to: string): string {
  const KIND: Record<Value['kind'], string> = { date: '날짜', time: '시각', money: '금액', text: '낱말' };
  if (!from.trim() || !to.trim()) return from.trim() ? '새 값을 적으세요.' : '옛 값을 적으세요.';
  const [a, b] = [readValue(from), readValue(to)];
  if (!a) return `"${from.trim()}"은 없는 날짜입니다.`;
  // 낱말 자리에는 무엇이든 적을 수 있다 ("추후 안내" → "3. 20.")
  if (a.kind === 'text') return from.trim() === to.trim() ? '옛 값과 새 값이 같습니다.' : '';
  if (!b) return `"${to.trim()}"은 없는 날짜입니다.`;
  if (a.kind !== b.kind) return `옛 값은 ${KIND[a.kind]}인데 새 값은 ${KIND[b.kind]}입니다. 같은 종류로 적으세요.`;
  const same = b.kind === 'date' && a.kind === 'date' && !b.y ? { ...b, ...(a.y ? { y: a.y } : {}) } : b;
  return JSON.stringify(a) === JSON.stringify(same) ? '옛 값과 새 값이 같습니다.' : '';
}

/** 공문서 표기로 보이기 */
export function showValue(v: Value): string {
  if (v.kind === 'text') return v.text;
  if (v.kind === 'money') return `${group(v.won)}원`;
  if (v.kind === 'time') return `${String(v.h).padStart(2, '0')}:${String(v.min).padStart(2, '0')}`;
  return v.y ? `${v.y}. ${v.m}. ${v.d}.(${weekday(v.y, v.m, v.d) ?? '?'})` : `${v.m}. ${v.d}.`;
}

// ── 글에서 찾기·바꾸기 ──

/** 날짜·시각·금액 자리 (차례대로, 겹치면 긴 것) */
export function valueSpots(text: string): Spot[] {
  const all = [...dateSpots(text), ...timeSpots(text), ...moneySpots(text)].sort((a, b) => a.start - b.start || b.end - a.end);
  const out: Spot[] = [];
  for (const s of all) if (!out.length || s.start >= out[out.length - 1].end) out.push(s);
  return out;
}

/** 글의 날짜에 나온 연도가 하나뿐이면 그 해 (연도 없는 날짜의 연도) */
export function soleYear(spots: Spot[]): number | undefined {
  const years = new Set(spots.flatMap((s) => (s.value.kind === 'date' && s.value.y ? [s.value.y] : [])));
  return years.size === 1 ? [...years][0] : undefined;
}

export interface Change { from: Value; to: Value }
export interface Edit { start: number; end: number; before: string; after: string; note?: string; /** changes 의 몇째 */ change: number }
export interface Plan { edits: Edit[]; /** 같은 값인데 이 표기로는 새 값을 정확히 적을 수 없는 자리 */ unfit: Array<{ start: number; end: number }> }

const sameValue = (a: Value, b: Value, year?: number): boolean => {
  if (a.kind === 'date' && b.kind === 'date') {
    const ya = a.y ?? year;
    return a.m === b.m && a.d === b.d && (!ya || !b.y || ya === b.y);
  }
  if (a.kind === 'time' && b.kind === 'time') return a.h === b.h && a.min === b.min;
  return a.kind === 'money' && b.kind === 'money' && a.won === b.won;
};

const RANGE_AFTER = new RegExp(`^${S}*(?:\\\\?[~∼～]|부터|[-–]${S}?\\d)`);
const RANGE_BEFORE = new RegExp(`[~∼～]${S}*$`);

/** 옛 값이 든 자리마다 새 글. 자리로 바꾸므로 두 값을 서로 맞바꿔도 섞이지 않는다 */
export function planChanges(text: string, changes: Change[], escape: (s: string, at: number) => string = (s) => s): Plan {
  const spots = valueSpots(text);
  const year = soleYear(spots);
  const edits: Edit[] = [];
  const unfit: Plan['unfit'] = [];
  const add = (s: Spot, i: number) => {
    const { from, to } = changes[i];
    // 연도를 안 적은 날짜의 요일은 옛 값이나 문서의 연도로 계산한다
    const target = to.kind === 'date' && !to.y && s.value.kind === 'date' && !s.value.y ? { ...to, y: (from.kind === 'date' ? from.y : undefined) ?? year } : to;
    const w = s.write(target);
    if (!w) { unfit.push({ start: s.start, end: s.end }); return; }
    const before = text.slice(s.start, s.end);
    if (w.text === before) return;
    const range = s.value.kind !== 'text' && s.value.kind !== 'money' && (RANGE_AFTER.test(text.slice(s.end, s.end + 12)) || RANGE_BEFORE.test(text.slice(Math.max(0, s.start - 6), s.start)));
    const note = [w.note, range ? '기간의 한쪽입니다. 다른 쪽도 확인하세요.' : ''].filter(Boolean).join(' ');
    edits.push({ start: s.start, end: s.end, before, after: w.text, change: i, ...(note ? { note } : {}) });
  };
  for (const s of spots) {
    const i = changes.findIndex((c) => sameValue(s.value, c.from, year));
    if (i >= 0) add(s, i);
  }
  changes.forEach((c, i) => { if (c.from.kind === 'text') for (const s of textSpots(text, c.from.text, escape)) add(s, i); });
  edits.sort((a, b) => a.start - b.start || b.end - a.end);
  let last = 0;
  return { edits: edits.filter((e) => e.start >= last && ((last = e.end), true)), unfit };
}

export function applyEdits(text: string, edits: Edit[]): string {
  let out = '', at = 0;
  for (const e of edits) { out += text.slice(at, e.start) + e.after; at = e.end; }
  return out + text.slice(at);
}
