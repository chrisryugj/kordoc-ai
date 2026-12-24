/** 공문서 표기법 검사 (lint) — kordoc 표기 규칙. 수치 대조(--numbers)·단계별 서식 편차(--styles)는 공개 API 에 없어 CLI 로
 *
 * 화면에는 규칙 코드(DATE_NO_SPACE 등) 대신 쉬운 갈래 이름(category)·합니다체 설명·낱말 단위 발췌(context)·실제로 고칠 값(fix)을 낸다.
 */

import { readFile } from 'node:fs/promises';
import { lintGongmunText, lintMuncheText, parse, type GongmunLintFinding } from 'kordoc';
import type { LintFinding } from '../../types/rpc-contract.js';
import { cleanMessage, parseFailure } from '../errors.js';
import { patchDocument } from '../hwpx-tools/index.js';
import { parseDoc } from '../converter/index.js';
import { isHtmlRow, realTag, unmarkHtml, unmarkMd } from '../converter/marks.js';
import { UNDERSCORE_BOLD } from '../converter/plain.js';
import { formatOf, TEXT_FORMATS } from '../files/format.js';
import { HEAVY_XML_BYTES, zipXmlBytes } from '../files/zip-read.js';
import { parseCliJson, runKordocCli } from '../kordoc-cli.js';
import { outOfNumber } from '../redact/cut.js';

export type LintCounts = { error: number; warning: number; info: number };

/** 규칙 코드 → 화면에 보일 갈래 이름 (위에서부터 처음 맞는 것) */
const CATEGORIES: Array<[RegExp, string]> = [
  [/^WEEKDAY/, '날짜와 요일'],
  [/^DATE_/, '날짜 표기'],
  [/^TIME_/, '시각 표기'],
  [/^(RANGE_DASH|TILDE_SPACE|KKAJI_DUP)$/, '기간 표기'],
  [/^MONEY_/, '금액 표기'],
  [/^COLON_SPACE$/, '쌍점 띄어쓰기'],
  [/^(BUNIM_|END_MARK)/, '붙임·끝 표시'],
  [/^PLAIN_LANGUAGE$/, '쉬운 말'],
  [/^(SPELLING_ERROR|DUEUM_ERROR)$/, '맞춤법'],
  [/^LOANWORD_ERROR$/, '외래어 표기'],
  [/^DISCRIMINATORY_TERM$/, '차별 표현'],
  [/^FOREIGN_FIRST$/, '외국어 병기'],
  [/^AI_/, 'AI 문체 흔적'],
  [/^NUMBER_CHECK$/, '본문과 표 숫자'],
  [/^STYLE_DEVIATION$/, '항목 서식'],
];

export function categoryOf(rule: string): string {
  return CATEGORIES.find(([re]) => re.test(rule))?.[1] ?? '표기';
}

/** kordoc 설명(~함 꼴)을 화면 문체(합니다체)로. 없는 규칙은 kordoc 설명 그대로 */
const MESSAGES: Record<string, string> = {
  DATE_NO_SPACE: '날짜는 연·월·일 온점 뒤를 한 칸씩 띄웁니다.',
  DATE_NO_END_DOT: "날짜의 '일' 뒤에도 온점을 찍습니다.",
  DATE_ZERO_PAD: '월·일 앞에 0을 붙이지 않습니다.',
  DATE_2DIGIT_YR: '연도는 네 자리로 적습니다.',
  DATE_HYPHEN: '날짜는 하이픈 대신 온점으로 구분합니다.',
  WEEKDAY_MISMATCH: '날짜와 요일이 맞지 않습니다.',
  TIME_AMPM: '시각은 오전·오후 대신 24시각제 숫자로 적습니다.',
  TIME_24H: "'24시'보다 '다음 날 00:00'이나 '18:00까지'처럼 적습니다.",
  TIME_COLON_SP: '시와 분 사이 쌍점은 앞뒤를 붙여 씁니다.',
  RANGE_DASH: '기간과 시각 범위는 물결표(∼)로 잇습니다.',
  TILDE_SPACE: '물결표(∼) 앞뒤는 붙여 씁니다.',
  KKAJI_DUP: "물결표(∼)와 '까지'를 함께 쓰지 않습니다.",
  MONEY_NO_HANGUL: '금액은 숫자 뒤 괄호 안에 한글로도 적습니다.',
  MONEY_HANGUL_MISMATCH: '괄호 안 한글 금액이 숫자와 다릅니다.',
  MONEY_GEUM_SP: "'금'과 숫자는 붙여 씁니다.",
  MONEY_CHEONWON: "금액은 '천원'으로 줄이지 않고 숫자로 다 적습니다.",
  COLON_SPACE: '쌍점은 앞말에 붙이고 뒤는 한 칸 띄웁니다.',
  BUNIM_COLON: "'붙임' 뒤에는 쌍점을 쓰지 않고 두 칸 띄웁니다.",
  BUNIM_SPACE: "'붙임' 뒤는 두 칸 띄웁니다.",
  END_MARK_MISSING: "본문이나 붙임이 끝나는 곳에 '끝.' 표시가 없습니다.",
  END_MARK_SPACE: "'끝.'은 앞 글 마침표에서 두 칸 띄웁니다.",
  PLAIN_LANGUAGE: '더 쉬운 말로 바꿔 쓸 수 있습니다(틀린 말은 아닙니다).',
  SPELLING_ERROR: '맞춤법에 맞지 않는 말입니다.',
  DUEUM_ERROR: "낱말 첫머리의 '년'은 '연'으로 적습니다(두음법칙).",
  LOANWORD_ERROR: '외래어 표기법에 맞지 않습니다.',
  DISCRIMINATORY_TERM: '차별하거나 낮잡는 표현은 바꿔 씁니다.',
  FOREIGN_FIRST: '한글을 먼저 쓰고 외국어는 괄호 안에 적습니다.',
  AI_EM_DASH: '긴 줄표는 공문서 표기에 맞지 않습니다. 쉼표나 괄호로 풀어 씁니다.',
  AI_BOLD_OVERUSE: '한 줄에 굵게 강조가 너무 많습니다.',
};

const isWord = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);
const groupDigits = (s: string) => s.replace(/(?<![\d,.])\d{4,}(?![\d,.])/g, (n) => n.replace(/\B(?=(\d{3})+(?!\d))/g, ','));

/** 끝 글자의 받침 번호 (0 없음, 8 ㄹ) */
const finalOf = (w: string) => (w.charCodeAt(w.length - 1) - 0xac00) % 28;
/** 명사형으로 바꾸는 말(송부 → 보냄): 말이 거기서 끝날 때만 바른 문장이다 */
const VERBAL_PLAIN = /^(?:보냄|거두기|올림|바람|돌려 보기)$/;
/** 꾸미는 말(여타 → 그 밖의): 조사 없이 뒤에 명사가 와야 한다 */
const ADNOMINAL_PLAIN = /^(?:그 밖의|여러|정해진)$/;

/** 낱말을 바꿔 넣어도 뒤 글(after)과 맞는 문장인가. 조사·접미사를 보지 않고 바꿔 "그 밖의의 사항"·"다음 해도 1월까지"(익년도)·
 *  "자료 보냄 바랍니다"·"여름철가"(하절기가)·"장애인가"(장애자가)가 자동으로 고친 사본에 들어갔다(65차, 실제 문서 2건이 "하절기가"·"동절기가") */
function fitsAfter(rule: string, from: string, to: string, after: string): boolean {
  const [a, b] = [finalOf(from), finalOf(to)];
  // 조사는 괄호 덧말·굵은 글씨 표지 뒤에도 온다: "하절기(6월~8월)는"·"**하절기**가" 가 "여름철(6월~8월)는"·"**여름철**가" 로 바뀌었다
  const josa = after.replace(/^(?:\*\*|\([^()\n]{0,60}\))+/, '');
  if (/^(?:으로|로)/.test(josa) ? (a === 0 || a === 8) !== (b === 0 || b === 8) : /^[은는이가을를과와나라란랑며여야다였든]/.test(josa) && (a === 0) !== (b === 0)) return false;
  if (rule !== 'PLAIN_LANGUAGE') return true;
  if (VERBAL_PLAIN.test(to)) return /^\s*(?:\\?[.)]|$)/.test(after);
  if (ADNOMINAL_PLAIN.test(to)) return /^\s+[가-힣A-Za-z0-9「『(]/.test(after);
  if (to === '앞으로') return !/^[가-힣]/.test(after) || /^의(?![가-힣])/.test(after);
  return !(from.endsWith('년') && !to.endsWith('년') && after.startsWith('도')); // 익년도·금년도는 '년도'가 한 낱말(명년도 → 내년도는 맞다)
}

/** 줄표 날짜 뒤에 마침표나 빈칸을 두고 물결로 이어 적은 월·일("2026-06-11.∼06-15"·"2026-06-11 ~ 06-15"): 1묶음 앞 날짜의 마침표, 2묶음 물결, 3·4묶음 월·일,
 *  5묶음 뒤 마침표. 바로 이어 적은 "2026-06-11~06-15" 는 엔진이 한 건으로 잡지만 이 꼴은 앞 날짜만 잡아, 앞만 고치면 "2026. 6. 11.∼06-15" 가 된다 */
const HYPHEN_TAIL = /^(\.)?(\s*\\?[~∼～]\s*)(0?[1-9]|1[0-2])-(0?[1-9]|[12]\d|3[01])(?![\d-])(\.(?!\d))?/;
/** 일만 적은 뒤 날짜("2026-06-11~15") 바로 뒤에 오면 그 수가 날짜가 아닌 글: "~15:00"·"~15%"·"~15명"·"~06월 15일". 조사와 "일" 은 날짜다 */
const NOT_DAY = /^(?:[:%]|(?!일|까지|부터|에|의|로|자|중)[가-힣A-Za-z])/;

/** 걸린 조각(match)을 무엇으로 바꾸면 되는가 — 정해진 값이 있을 때만. after 는 줄에서 match 뒤에 오는 글 */
function correctedOf(f: { rule: string; match: string; suggest?: string }, after: string): string | undefined {
  const m = f.match;
  switch (f.rule) {
    // 0 붙은 월·일도 같이 뺀다: "2026.11.05." 에 띄어쓰기·0 지적이 겹쳐 한 번 고쳐서는 05 가 남았다
    case 'DATE_NO_SPACE': return /^\d{2,4}\.\d{1,2}\.(\d{1,2}\.)?$/.test(m) ? m.replace(/\.(?=\d)/g, '. ').replace(/\. 0(\d)/g, '. $1') : undefined;
    // 띄어쓰기도 같이: 엔진이 0 지적만 낸 "2026.11.05." 를 0 만 빼면 "2026.11. 5." 로 어긋났다
    case 'DATE_ZERO_PAD': return m.replace(/\.(?=\d)/g, '. ').replace(/\.\s*0(\d)/g, '. $1');
    // "2026. 11. 5일까지" 는 점만 붙이면 "5.일까지" 가 된다 → 고칠 값을 정하지 않는다 (사람이 "5.까지" 로)
    case 'DATE_NO_END_DOT': return /^\s*일/.test(after) ? undefined : `${m}.`;
    case 'DATE_2DIGIT_YR': return /^['’]\d{2}\./.test(m) ? m.replace(/^['’](\d{2})/, '20$1') : undefined;
    case 'TIME_COLON_SP': return m.replace(/\s+/g, '');
    case 'TILDE_SPACE': return m.replace(/[ \t]+/g, '');
    case 'MONEY_GEUM_SP': return m.replace(/^금\s+/, '금');
    case 'COLON_SPACE': return /\s:/.test(m) ? m.replace(/\s+:/, ':') : m.replace(':', ': ');
    case 'TIME_AMPM': {
      const t = /^(오전|오후)\s*(\d{1,2})\s*시(?:\s*(\d{1,2})\s*분)?/.exec(m + after);
      if (!t) return undefined;
      // 뒤에 "반"이나 오전·오후 없는 다른 시각이 이어지면 앞 시각만 바꿔서는 글이 망가진다
      // ("오후 2시부터 4시까지" → "14:00부터 4시까지", "오전 10시 반에" → "10:00 반에") → 고칠 값을 정하지 않는다
      if (/^\s*(?:반(?![가-힣])|반에|(?:부터|에서)?\s*[~∼～-]?\s*\d{1,2}\s*시)/.test((m + after).slice(t[0].length))) return undefined;
      let h = Number(t[2]);
      if (h > 12) return undefined;
      if (t[1] === '오후' && h < 12) h += 12;
      if (t[1] === '오전' && h === 12) h = 0;
      return `${String(h).padStart(2, '0')}:${String(Number(t[3] ?? 0)).padStart(2, '0')}`;
    }
    case 'MONEY_HANGUL_MISMATCH': return f.suggest && /^금[\d,]+원/.test(f.suggest) ? groupDigits(f.suggest) : undefined;
  }
  const a = /^(.+?)\s*→\s*(.+)$/.exec(f.suggest ?? '');
  // 파싱한 글의 물결은 걸린 글에 "\~" 로, 엔진 제안에는 "~" 로 온다
  const tilde = f.rule === 'DATE_HYPHEN' && m.includes('\\~');
  if (!a || a[1].trim() !== (tilde ? m.replace('\\~', '~') : m) || /[,·/]|또는/.test(a[2].replace(/(\d),(\d)/g, '$1$2'))) return undefined;
  if (f.rule.startsWith('MONEY_')) return groupDigits(a[2].trim());
  if (!fitsAfter(f.rule, m, a[2].trim(), after)) return undefined;
  if (f.rule !== 'DATE_HYPHEN') return a[2].trim();
  // 뒤에 마침표가 있으면 엔진은 끝 마침표를 뺀 값을 준다. 우리는 그 마침표까지 바꾸므로(spanOf) 다시 넣는다
  const to = tilde ? a[2].trim().replace('~', '\\~') : a[2].trim();
  const tail = HYPHEN_TAIL.exec(after);
  const day = /\\?[~∼～]\d{1,2}$/.exec(m);
  if (day && NOT_DAY.test(after)) return to.replace(/\\?[~∼～].*$/, day[0]);
  // 바로 뒤에 "일" 이 이어지면("~15일까지") 끝 마침표를 넣지 않는다: "15.일까지" 가 됐다
  const end = (s: string, rest: string) => (rest.startsWith('일') ? s.replace(/\.$/, '') : s);
  if (tail) return end(`${to.replace(/\.?$/, '.')}${tail[2]}${Number(tail[3])}. ${Number(tail[4])}.`, after.slice(tail[0].length));
  return /^\.(?!\d)/.test(after) ? to.replace(/\.?$/, '.') : end(to, after);
}

/** TIME_AMPM 은 "오후 2시 30분"처럼 match 뒤까지 바꾼다 — 바꿀 길이 */
function spanOf(f: { rule: string; match: string }, after: string): number {
  // 줄표 날짜 뒤에 마침표가 이미 있으면("2029-08-15. 끝.") 그 마침표까지 바꾼다: 날짜만 바꾸면 "2029. 8. 15.. 끝." 이 됐다(실제 공문 2건)
  // 물결로 이어 적은 월·일("~06-15")까지 함께 바꾼다
  if (f.rule === 'DATE_HYPHEN') return f.match.length + (HYPHEN_TAIL.exec(after)?.[0].length ?? (/^\.(?!\d)/.test(after) ? 1 : 0));
  if (f.rule !== 'TIME_AMPM') return f.match.length;
  const t = /^(오전|오후)\s*\d{1,2}\s*시(?:\s*\d{1,2}\s*분)?/.exec(f.match + after);
  return t ? t[0].length : f.match.length;
}

/** 바꿀 말이 하나로 정해진 지적만 고칠 거리로 (줄을 모를 때는 걸린 조각만으로) */
export function fixOf(f: { rule: string; match: string; suggest?: string }): LintFinding['fix'] {
  const to = correctedOf(f, '');
  return to && to !== f.match ? { from: f.match, to } : undefined;
}

/** 줄에서 걸린 조각을 찾는다 (열 위치가 맞으면 그 자리, 아니면 줄에서 처음 나온 곳, 줄 번호가 어긋나면 글 전체에서 처음 나온 곳) */
function locate(lines: string[], line: number | undefined, match: string, column?: number): { row: number; at: number } | undefined {
  if (!match) return undefined;
  // 한 줄에 같은 조각이 둘이면("오후 2시 개회, 오후 2시 30분 폐회") 둘째 지적도 첫 자리로 잡혀 엉뚱한 값을 고쳤다
  if (line && column && lines[line - 1]?.startsWith(match, column - 1)) return { row: line - 1, at: column - 1 };
  const at = line ? lines[line - 1]?.indexOf(match) ?? -1 : -1;
  if (at >= 0) return { row: line! - 1, at };
  for (let r = 0; r < lines.length; r++) {
    const i = lines[r].indexOf(match);
    if (i >= 0) return { row: r, at: i };
  }
  return undefined;
}

/** 「」·『』·따옴표 안(인용한 제목·진술)인가: 같은 줄에서 앞에 연 따옴표가 아직 닫히지 않았다 */
export function inQuote(text: string, at: number): boolean {
  const before = text.slice(text.lastIndexOf('\n', at - 1) + 1, at);
  const open = (o: string, c: string) => before.lastIndexOf(o) > before.lastIndexOf(c);
  return open('「', '」') || open('『', '』') || open('“', '”') || (before.match(/"/g)?.length ?? 0) % 2 === 1;
}

/** 어느 쪽이 맞는지 앱이 모르는 지적: 숫자 금액과 한글 금액, 날짜와 요일. 한쪽으로 고치면 맞는 값을 틀리게 바꿀 수 있다 */
const FACT_RULES = /^(MONEY_HANGUL_MISMATCH|WEEKDAY_MISMATCH)$/;

const TAGS = 'table|thead|tbody|tfoot|tr|td|th|colgroup|col|caption|p|span|div|b|i|u|strong|em|sup|sub';

/** 화면용 발췌 — 마크다운 표지(\~ ** | #)를 걷어 낸다. html: 병합 칸 표(HTML)의 줄에서 뗀 글 */
export function plainText(s: string, html = false): string {
  // 병합 칸 표는 HTML 표로 온다: 태그를 걷는다(<br> 은 빈칸). 발췌에 "<tr><td>" 가 보이고 그 글로 쪽을 못 찾았다.
  // 문단의 "\<b>" 는 원문 글자라 걷지 않는다 (태그로 지워 "\" 만 남고 그 글로는 쪽을 찾지 못했다)
  const bare = s.replace(/<br\s*\/?>/gi, ' ').replace(html ? new RegExp(`<\\/?(?:${TAGS})\\b[^>]*>`, 'gi') : realTag(TAGS), '');
  // 표기는 자리에 맞는 규칙으로 푼다(converter/marks): 원문 글자 "&amp;" 는 문단·표 칸에서 "\&amp;", 병합 칸 표에서 "&amp;amp;" 로 온다.
  // 안 풀면 앞뒤 글이 "R\&amp;D"·"&lt;회신&gt;" 으로 보이고 그 글로는 쪽을 찾지 못했다. 병합 칸의 역슬래시·별표·밑줄·세로줄은 원문 글자다
  if (html) return unmarkHtml(bare).replace(/\s+/g, ' ').trim();
  // 굵게 표시는 풀기 전에 걷는다: 푼 뒤에 걷으면 원문 글자 "\*\*" 까지 빠진다. 빈칸 줄 "______" 은 굵게가 아니다
  return unmarkMd(bare.replace(/\*\*/g, '').replace(UNDERSCORE_BOLD, '$1')).replace(/^\s*(#{1,6}|[-*]|\|)\s+/, '').replace(/\s*\|\s*/g, ' · ').replace(/\s+/g, ' ').trim();
}

/** 걸린 조각을 감싼 낱말들 (앞뒤로 한 낱말씩 더, 40자 안에서) */
export function contextOf(text: string, start: number, end: number): string {
  const html = isHtmlRow(text);
  if (html) {
    // 병합 칸 표의 줄("<tr><td>…</td><td>…</td></tr>")은 칸 사이에 빈칸이 없다: 걸린 칸 안에서만 낱말을 넓힌다(칸 안 줄바꿈 <br> 은 넘는다).
    // 줄 전체에서 빈칸을 찾아 "1팀주간2026.7.2까지비번" 처럼 이웃 칸 글이 붙고, 속성이 든 태그 앞에서 끊겨 "<td" 가 남았다
    const EDGE = /<\/?(?:t[dhr]|table)\b[^>]*>/gi;
    let from = 0;
    let to = text.length;
    for (const m of text.matchAll(EDGE)) {
      if (m.index + m[0].length <= start) from = m.index + m[0].length;
      else if (m.index >= end) { to = m.index; break; }
    }
    text = text.slice(from, to);
    start -= from;
    end -= from;
  }
  let s = start;
  let e = end;
  while (s > 0 && !/\s/.test(text[s - 1])) s--;
  while (e < text.length && !/\s/.test(text[e])) e++;
  const grow = (dir: -1 | 1) => {
    let i = dir < 0 ? s : e;
    while (dir < 0 ? i > 0 && /[ \t]/.test(text[i - 1]) : i < text.length && /[ \t]/.test(text[i])) i += dir;
    while (dir < 0 ? i > 0 && !/\s/.test(text[i - 1]) : i < text.length && !/\s/.test(text[i])) i += dir;
    return i;
  };
  const ps = grow(-1);
  if (e - ps <= 40) s = ps;
  const ne = grow(1);
  if (ne - s <= 40) e = ne;
  return plainText(text.slice(s, e), html);
}

/** kordoc 지적 하나를 화면용으로 — text 가 있으면 낱말 단위 발췌·낱말 경계까지 넓힌 고칠 거리.
 *  parsed: 문서를 파싱한 글이다. 고칠 값(fix)은 문서에 바꿔 넣을 글이라 원문 글자 표기("\~")를 그대로 두고, 화면에 보일 글(shown·suggestion)만
 *  표기를 푼다(converter/marks): 안 풀면 "2026. 6. 11.\~6. 15." 처럼 역슬래시가 화면에 보이고 편집기 AI 가 그 글을 문서에서 찾지 못했다 */
function toFinding(f: GongmunLintFinding | (Omit<GongmunLintFinding, 'severity'> & { severity: LintFinding['severity'] }), lines?: string[], parsed = false): LintFinding {
  const pos = lines ? locate(lines, f.line, f.match, 'column' in f ? f.column : undefined) : undefined;
  let fix: LintFinding['fix'];
  let context: string | undefined;
  let line = f.line;
  if (pos) {
    const text = lines![pos.row];
    line = pos.row + 1;
    const after = text.slice(pos.at + f.match.length);
    const to = correctedOf(f, after);
    const len = spanOf(f, after);
    if (to !== undefined && to !== text.slice(pos.at, pos.at + len)) {
      // 고칠 말이 낱말 가운데서 시작·끝나면(예: "련 :") 낱말 끝까지 넓혀 다른 낱말 속 같은 글자를 건드리지 않게
      let s = pos.at;
      let e = pos.at + len;
      while (s > 0 && isWord(text[s - 1]) && isWord(text[s])) s--;
      while (e < text.length && isWord(text[e]) && isWord(text[e - 1])) e++;
      fix = { from: text.slice(s, e), to: text.slice(s, pos.at) + to + text.slice(pos.at + len, e) };
    }
    context = contextOf(text, pos.at, pos.at + len);
  } else {
    fix = fixOf(f);
  }
  const weekday = f.rule === 'WEEKDAY_MISMATCH' && fix ? /(\d{1,2})\.\s*(\d{1,2})\.?\s*\(([일월화수목금토])\)\s*$/.exec(fix.to) : null;
  const message = weekday ? `${weekday[1]}월 ${weekday[2]}일은 ${weekday[3]}요일입니다.` : MESSAGES[f.rule] ?? cleanMessage(f.message);
  // 인용한 글(「」 안)과 사실 판단 지적은 한 번에 고치기에서 뺀다: 인용한 계획 이름·진술의 날짜·시각까지 바꿨고,
  // "금1,000,000원(금일십만원)" 은 한글 쪽이 맞아도 숫자 쪽으로 맞췄다. 고칠 값은 예시로만 보인다
  const quoted = pos ? inQuote(lines![pos.row], pos.at) : false;
  const show = parsed && pos ? (isHtmlRow(lines![pos.row]) ? unmarkHtml : unmarkMd) : (s: string) => s;
  const held = fix && (quoted || FACT_RULES.test(f.rule)) ? show(fix.to) : undefined;
  if (held) fix = undefined;
  if (fix) {
    const shown = { from: show(fix.from), to: show(fix.to) };
    if (shown.from !== fix.from || shown.to !== fix.to) fix = { ...fix, shown };
  }
  // 정해진 값이 없을 때만 예시를 보인다 ("예) …" → "예: …")
  const suggestion = held ? (quoted ? `인용한 글이면 그대로 두세요. 고친다면: ${held}` : `${held} (어느 쪽이 맞는지 확인한 뒤 고치세요)`) : fix ? undefined : f.rule === 'RANGE_DASH' ? `${f.match.replace(/\s*[-–―~～]\s*/, '∼')}` : f.suggest ? cleanMessage(f.suggest).replace(/^예\)\s*/, '예: ') : undefined;
  return {
    rule: f.rule,
    severity: f.severity,
    category: categoryOf(f.rule),
    message,
    line,
    excerpt: f.match,
    ...(context ? { context } : {}),
    ...(suggestion ? { suggestion } : {}),
    ...(fix ? { fix } : {}),
  };
}

/** "24시간 콜센터" 의 24시는 기간이다: 시각 표기 지적(TIME_24H)에서 뺀다 */
function isDuration(f: { rule: string; match: string; line?: number; column?: number }, lines: string[]): boolean {
  if (f.rule !== 'TIME_24H') return false;
  const pos = locate(lines, f.line, f.match, f.column);
  return !!pos && /^간/.test(lines[pos.row].slice(pos.at + f.match.length));
}

/** 금액이 아닌 '금': 엔진 규칙은 '금' 뒤에 빈칸과 숫자가 오는 곳을 모두 잡는다. 낱말 끝 글자("보조금 2차"·"지금 3층", '일금'은 금액이라 뺀다)나
 *  요일("화·금 14시")이면 붙여 쓰라는 지적이 틀렸다. 자동으로 고치기가 "보조금2차"·"계약보증금280,430,700원"으로 바꿨다(65차, 실제 공문 2건).
 *  금액은 "1억 2천만원"·"100만 5천원"처럼 단위가 여러 번 나오고 띄어 쓴 것도 금액이다(단위를 한 번만 받아 맞는 지적이 사라졌다) */
function isNotMoneyGeum(f: { rule: string; match: string; line?: number; column?: number }, lines: string[]): boolean {
  if (f.rule !== 'MONEY_GEUM_SP') return false;
  const pos = locate(lines, f.line, f.match, f.column);
  if (!pos) return false;
  const before = lines[pos.row].slice(0, pos.at);
  return (/[가-힣]$/.test(before) && !/(?:^|[^가-힣])일$/.test(before)) || !/^금\s+(?:\d{1,3}(?:,\d{3})+|\d[\d,.\s십백천만억조]*원)/.test(lines[pos.row].slice(pos.at));
}

/** 한글 금액이 덧말 뒤 괄호에 이미 있는 금액("금300,000원정도(금삼십만원정도)"): 엔진은 금액 바로 뒤 괄호만 보아 한글 금액이 없다고 하고,
 *  고치면 "금300,000원(금삼십만원)정도(금삼십만원정도)" 로 두 번 들어갔다(실제 공문 1건) */
function hasHangulMoney(f: { rule: string; match: string; line?: number; column?: number }, lines: string[]): boolean {
  if (f.rule !== 'MONEY_NO_HANGUL') return false;
  const pos = locate(lines, f.line, f.match, f.column);
  // 덧말을 띄어 쓴 것("금300,000원 이내(금삼십만원 이내)")과 괄호 안의 "일금" 도: 고치면 같은 꼴로 두 번 들어갔다
  return !!pos && /^\s?[가-힣]{1,4}\s?[(（]\s?(?:일금|금)?\s?[일이삼사오육칠팔구십백천만억조\s]+원/.test(lines[pos.row].slice(pos.at + f.match.length));
}

/** 한글로 적은 수("삼십만"·"일억이천만", "일십만" 은 "십만" 과 같다) → 수. 읽을 수 없으면 undefined */
function hangulNumber(s: string): number | undefined {
  const small: Record<string, number> = { 십: 10, 백: 100, 천: 1000 };
  const big: Record<string, number> = { 만: 1e4, 억: 1e8, 조: 1e12 };
  let total = 0;
  let part = 0;
  let digit = 0;
  for (const c of s.replace(/\s/g, '')) {
    const d = '일이삼사오육칠팔구'.indexOf(c);
    if (d >= 0) digit = d + 1;
    else if (small[c]) { part += (digit || 1) * small[c]; digit = 0; }
    else if (big[c]) { total += (part + digit || 1) * big[c]; part = 0; digit = 0; }
    else return undefined;
  }
  return total + part + digit;
}

/** 금액 뒤 덧말과 괄호의 한글 금액: 1묶음 덧말·여는 괄호·"금", 2묶음 한글 수, 3묶음 "원"·덧말·닫는 괄호 */
const LATE_HANGUL = /^(\s?[가-힣]{1,4}\s?[(（]\s?(?:일금|금)?\s?)([일이삼사오육칠팔구십백천만억조\s]+?)(\s?원[^()（）\n]{0,8}[)）])/;

/** 덧말이 낀 괄호의 한글 금액이 숫자와 다르면 엔진의 "한글 금액이 숫자와 다릅니다" 와 같은 지적으로 바꾼다:
 *  "금300,000원정도(금오십만원정도)" 는 엔진이 한글 금액이 없다고만 하고, 그 거짓 지적을 걸러 내면(hasHangulMoney) 틀린 금액에 지적이 하나도 없었다.
 *  바른 한글 금액은 엔진의 제안("금300,000원 → 금300,000원(금삼십만원)")에서 얻는다 */
function lateMoneyMismatch<T extends { rule: string; match: string; suggest?: string; line?: number; column?: number }>(f: T, lines: string[]): T | undefined {
  if (f.rule !== 'MONEY_NO_HANGUL') return undefined;
  const pos = locate(lines, f.line, f.match, f.column);
  const m = pos && LATE_HANGUL.exec(lines[pos.row].slice(pos.at + f.match.length));
  const digits = /^금?\s*([\d,]+)원$/.exec(f.match)?.[1];
  const right = /[(（]금?([일이삼사오육칠팔구십백천만억조]+)원[)）]\s*$/.exec(f.suggest ?? '')?.[1];
  if (!pos || !m || !digits || !right) return undefined;
  const written = hangulNumber(m[2]);
  if (written === undefined || written === Number(digits.replace(/,/g, ''))) return undefined;
  return { ...f, rule: 'MONEY_HANGUL_MISMATCH', severity: 'error', line: pos.row + 1, column: pos.at + 1, match: f.match + m[0], suggest: f.match + m[1] + right + m[3] };
}

/** 엔진 지적을 화면·AI 검토에 쓰기 전에 손본다: 거짓 지적은 빼고, 덧말이 낀 괄호의 틀린 한글 금액은 대조 지적으로 바꾼다 */
export function siftFindings<T extends { rule: string; match: string; suggest?: string; line?: number; column?: number }>(findings: T[], lines: string[]): T[] {
  return findings.flatMap((f) => { const wrong = lateMoneyMismatch(f, lines); return wrong ? [wrong] : isFalseFinding(f, lines) ? [] : [f]; });
}

/** 엔진 지적 가운데 거짓인 것: 점검·AI 검토가 같이 뺀다 (siftFindings 로 쓴다) */
export const isFalseFinding = (f: { rule: string; match: string; line?: number; column?: number }, lines: string[]): boolean => isDuration(f, lines) || isNotMoneyGeum(f, lines) || hasHangulMoney(f, lines);

const ORDER = { error: 0, warning: 1, info: 2 } as const;
/** 심각한 것부터, 같은 심각도는 문서 순서 */
export function sortFindings<T extends { severity: LintFinding['severity']; line?: number }>(list: T[]): T[] {
  return list.map((f, i) => ({ f, i })).sort((a, b) => ORDER[a.f.severity] - ORDER[b.f.severity] || (a.f.line ?? 1e9) - (b.f.line ?? 1e9) || a.i - b.i).map((x) => x.f);
}

/** 바꿀 말이 낱말 가운데에 붙어 있으면(예: "금일백만원" 속 "금일") 바꾸지 않는다 */
export function replaceWords(text: string, from: string, to: string): { text: string; count: number } {
  return scanWords(text, from, to, true);
}

/** 바꿀 수 있는 곳 수만 (바꾼 글은 만들지 않는다) */
export function countWords(text: string, from: string): number {
  return scanWords(text, from, '', false).count;
}

function scanWords(text: string, from: string, to: string, build: boolean): { text: string; count: number } {
  let out = '';
  let count = 0;
  let i = 0;
  for (;;) {
    const j = text.indexOf(from, i);
    if (j < 0) break;
    const before = text[j - 1];
    const after = text[j + from.length];
    if ((isWord(before) && isWord(from[0])) || (isWord(after) && isWord(from.at(-1))) || inQuote(text, j)) {
      if (build) out += text.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (build) out += text.slice(i, j) + to;
    i = j + from.length;
    count++;
  }
  return { text: build ? out + text.slice(i) : '', count };
}

/** 고칠 값이 지적한 자리 말고 다른 곳의 같은 글까지 바꾸게 되면 고칠 거리에서 뺀다 — lintFix 는 글 전체에서 바꾼다. 표 칸 "2026. 11. 5" 를
 *  "2026. 11. 5." 로 고치면 맞게 쓴 본문 "2026. 11. 5.(목)" 이 "2026. 11. 5..(목)" 이 됐다 (표 합계 고칠 거리와 같은 막이) */
export function dropSpreadingFixes(findings: LintFinding[], text: string): void {
  const key = (f: { from: string; to: string }) => `${f.from}\u0000${f.to}`;
  const flagged = new Map<string, number>();
  for (const f of findings) if (f.fix) flagged.set(key(f.fix), (flagged.get(key(f.fix)) ?? 0) + 1);
  // 같은 고칠 값은 문서를 한 번만 센다: 지적마다 문서 전체를 다시 훑으면 같은 날짜가 줄마다 든 4,000줄 표가 9초 걸려 엔진 감시(120초)에 닿을 수 있었다
  const found = new Map<string, number>();
  const spread = (fix: { from: string; to: string }) => {
    const k = key(fix);
    let n = found.get(k);
    if (n === undefined) {
      n = countWords(text, fix.from);
      // 이 글을 품은 더 긴 고칠 값이 맡은 자리는 뺀다: "2029-08-15." 를 마침표까지 바꾸는 지적이 있으면 그 자리는 "2029-08-15" 의 다른 곳이 아니다.
      // 안 빼면 같은 날짜가 마침표 있는 곳과 없는 곳에 함께 있을 때 없는 쪽의 고칠 값이 빠져 한 번에 고치기에서 남았다 (lintFix 는 긴 것부터 바꾼다)
      for (const [other, count] of flagged) {
        const from = other.slice(0, other.indexOf('\u0000'));
        if (from.length > fix.from.length && from.includes(fix.from)) n -= count * countWords(from, fix.from);
      }
      found.set(k, n);
    }
    return n > flagged.get(k)!;
  };
  for (const f of findings) if (f.fix && spread(f.fix)) delete f.fix;
  // 한 날짜에 띄어쓰기·0 지적이 겹치면 띄어쓰기 고칠 값이 0 빼기까지 한다: 0 빼기를 먼저 바꾸면 "2026.11. 5." 로 어긋난 채 남았다
  const spacing = new Map<number | undefined, string[]>();
  for (const g of findings) if (g.rule === 'DATE_NO_SPACE' && g.fix) spacing.set(g.line, [...(spacing.get(g.line) ?? []), g.fix.from]);
  for (const f of findings) {
    const part = f.excerpt;
    if (f.rule === 'DATE_ZERO_PAD' && f.fix && part && spacing.get(f.line)?.some((from) => from.includes(part))) delete f.fix;
  }
}

/** 고른 지적을 문서 글에 바꿔 넣고 서식 그대로 사본으로 (kordoc patchHwpx 는 parse 결과 마크다운을 고친 것을 받는다) */
export async function lintFix(p: { path: string; fixes: Array<{ from: string; to: string; count?: number }>; output_path?: string }) {
  const fmt = formatOf(p.path);
  if (fmt !== 'hwpx' && fmt !== 'hwp') throw new Error('서식 그대로 고치기는 한글 문서(HWPX·HWP)만 됩니다.');
  // 패치할 글은 keep 출력이어야 한다: 공문 서식의 틀 표(테두리 없는 표)를 푼 기본 출력으로는 엔진이 원본 위치를 못 찾아 거부한다 (실측)
  const r = await parse(await readFile(p.path), { layoutTables: 'keep', reflowPages: false });
  if (!r.success) throw parseFailure(r, false);
  let md = r.markdown;
  let replaced = 0;
  const held: Array<{ reason: string; excerpt?: string }> = [];
  // 긴 글부터 바꾼다: "2029-08-15." → "2029. 8. 15." 를 먼저 바꿔야 "2029-08-15" 고치기가 그 자리를 다시 바꿔 마침표가 겹치지 않는다
  for (const f of [...p.fixes].sort((x, y) => y.from.length - x.from.length)) {
    if (!f.from || f.from === f.to) continue;
    const next = replaceWords(md, f.from, f.to);
    // 점검이 지적한 곳보다 많이 바뀌면 맞게 쓴 다른 곳까지 고친다 ("2026. 11. 5.(목)" → "5..(목)"): 점검한 글과 지금 문서가 다르다
    if (f.count && next.count > f.count) {
      held.push({ reason: `지적한 곳(${f.count})보다 같은 글이 많아(${next.count}) 고치지 않았습니다. 다시 점검한 뒤 고치세요.`, excerpt: f.from });
      continue;
    }
    replaced += next.count;
    md = next.text;
  }
  if (!replaced) throw new Error(held.length ? `${held[0].reason}` : '고칠 곳을 문서에서 찾지 못했습니다. 문서가 바뀌었으면 다시 검사하세요.');
  const out = await patchDocument({ path: p.path, markdown: md, output_path: p.output_path });
  return { ...out, replaced, ...(held.length ? { skipped: [...(out.skipped ?? []), ...held] } : {}) };
}

/** 글 검사 — document: 완성 원고 규칙("끝."·붙임) 포함, parsed: 문서를 파싱한 글(원고 전용 규칙 제외) */
export function lintText(text: string, opts: { document?: boolean; parsed?: boolean } = {}): LintFinding[] {
  const lines = text.split('\n');
  const findings = siftFindings(lintGongmunText(text, { document: opts.document ?? true, parsed: opts.parsed }), lines).map((f) => toFinding(f, lines, opts.parsed));
  dropSpreadingFixes(findings, text);
  return findings;
}

export function countFindings(findings: Array<{ severity: LintFinding['severity'] }>): LintCounts {
  const counts: LintCounts = { error: 0, warning: 0, info: 0 };
  for (const f of findings) counts[f.severity]++;
  return counts;
}

interface LevelStyle { font?: string; pt?: number; bold?: boolean }
interface CliLint {
  findings: GongmunLintFinding[];
  numbers?: { checked: number; review: Array<{ match: string; context: string }> };
  styles?: Array<{ depth: number; text: string; got: LevelStyle; expected: LevelStyle }>;
}

const showStyle = (s: LevelStyle) => [s.font, s.pt === undefined ? undefined : `${s.pt}pt`, s.bold === undefined ? undefined : s.bold ? '굵게' : '보통'].filter(Boolean).join('/');
const clip = (s: string, n = 40) => (s.length > n ? `${s.slice(0, outOfNumber(s, n, 1))}…` : s);

export async function lintDoc(
  p: { text?: string; path?: string; numbers?: boolean; styles?: boolean; munche?: boolean },
  signal?: AbortSignal,
): Promise<{ findings: LintFinding[]; counts: LintCounts }> {
  const { findings, counts } = await lintWithText(p, signal);
  return { findings, counts };
}

/** lintDoc + 검사한 글(마크다운) — 결재 전 점검이 같은 글로 다른 검사를 잇는다 */
export async function lintWithText(
  p: { text?: string; path?: string; numbers?: boolean; styles?: boolean; munche?: boolean; markdown?: string },
  signal?: AbortSignal,
): Promise<{ findings: LintFinding[]; counts: LintCounts; markdown: string }> {
  if (p.text === undefined && !p.path) throw new Error('검사할 글이나 파일을 넣으세요.');
  let findings: LintFinding[];
  let markdown = p.text ?? p.markdown;
  const readDoc = async () => (markdown ??= (await parseDoc(p.path!, { images: false, ocr: 'off', signal })).markdown);
  if (!p.numbers && !p.styles) {
    if (p.text !== undefined) findings = lintText(p.text);
    else findings = lintText(await readDoc(), { parsed: !TEXT_FORMATS.has(formatOf(p.path!)) });
  } else {
    const args = ['lint', p.path ?? '-', '--json', ...(p.numbers ? ['--numbers'] : []), ...(p.styles ? ['--styles'] : [])];
    // 아주 큰 한글 문서(풀린 XML 30MB~)는 읽기를 끝낸 뒤 자식을 띄운다: 읽기 작업자(1.5GB)와 kordoc 자식(2.3GB)이 겹쳐 3.1GB 였다.
    // 보통 문서는 같이 돌린다(차례로 돌리면 그만큼 느리다)
    if (p.path && markdown === undefined && formatOf(p.path) === 'hwpx' && zipXmlBytes(await readFile(p.path)) >= HEAVY_XML_BYTES) await readDoc();
    const [res, md] = await Promise.all([runKordocCli(args, { input: p.path ? undefined : p.text, signal }), readDoc()]);
    const j = parseCliJson<CliLint>(res, '표기법 검사를 하지 못했습니다.');
    const lines = md.split('\n');
    const parsed = !!p.path && !TEXT_FORMATS.has(formatOf(p.path));
    findings = [
      ...siftFindings(j.findings, lines).map((f) => toFinding(f, lines, parsed)),
      ...(j.numbers?.review ?? []).map((r): LintFinding => ({
        rule: 'NUMBER_CHECK',
        severity: 'info',
        category: categoryOf('NUMBER_CHECK'),
        message: `본문의 "${plainText(r.match)}" 값이 가까운 표에 없습니다. 숫자가 맞는지 확인하세요.`,
        excerpt: r.context,
        context: clip(plainText(r.context)),
      })),
      ...(j.styles ?? []).map((s): LintFinding => ({
        rule: 'STYLE_DEVIATION',
        severity: 'info',
        category: categoryOf('STYLE_DEVIATION'),
        message: `${s.depth + 1}단계 항목인데 글꼴·크기·굵기가 같은 단계의 다른 문단과 다릅니다.`,
        excerpt: s.text,
        context: clip(plainText(s.text)),
        suggestion: `대표 ${showStyle(s.expected)} (지금 ${showStyle(s.got)})`,
      })),
    ];
  }
  // 개조식 문체(□ ○ - 항목은 "~함·~임"으로 끝맺기). 기안문처럼 서술형이 맞는 문서엔 켜지 않는다
  if (p.munche) {
    findings.push(...lintMuncheText(await readDoc()).map((f): LintFinding => ({
      rule: f.rule,
      severity: f.severity,
      category: '개조식 문체',
      message: cleanMessage(f.message),
      line: f.line,
      excerpt: f.match.slice(0, outOfNumber(f.match, 60, 1)),
      context: clip(plainText(f.match)),
      ...(f.suggest ? { suggestion: cleanMessage(f.suggest) } : {}),
    })));
  }
  dropSpreadingFixes(findings, await readDoc());
  findings = sortFindings(findings);
  return { findings, counts: countFindings(findings), markdown: await readDoc() };
}
