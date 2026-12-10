/** 문서 수합 — 부서 명단 읽기·제출물의 부서 맞추기
 *
 * 이름 비교는 띄어쓰기·가운뎃점·괄호를 지우고 한다. 끝의 과·팀·동 같은 말을 뗀 줄기로도 찾는다(총무과 ↔ 총무팀 ↔ 총무).
 * 줄기 비교는 파일 이름과 부서 칸에서만 한다. 본문에는 "가온시"처럼 줄기(가온동 → 가온)와 겹치는 말이 많아서,
 * 본문은 온이름이나 "줄기+과·팀·동·실" 꼴만 본다.
 */

import { basename, extname } from 'node:path';
import { parseDoc, readTextFile } from '../converter/index.js';
import { parseCsv } from '../excel/csv.js';
import { tableGrid } from '../excel/index.js';
import { formatOf } from '../files/format.js';

const SUFFIX = /(사업소|센터|담당관|과|팀|동|실|국|단|읍|면)$/;
const DEPT_TOKEN = /(사업소|센터|담당관|과|팀|동|실|국)$/;

// "가온제1동" 과 "가온1동" 은 같은 동이다 (행정동 이름을 두 가지로 쓴다)
export const norm = (s: string) => s.normalize('NFC').replace(/[\s·・.,:()[\]「」『』<>]/g, '').replace(/제(?=\d+동)/g, '');

/** 끝말(과·팀·동 등)을 뗀 줄기 — 두 글자보다 짧아지면 온이름 */
export function deptStem(name: string): string {
  const n = norm(name);
  const s = n.replace(SUFFIX, '');
  return s.length >= 2 ? s : n;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 파일 이름에서 부서 이름 뒤에 띄우지 않고 흔히 붙여 쓰는 말 */
const AFTER_DEPT = /^(?:주민센터|행정복지센터|제출|자료|취합|회신|작성|수정|최종|검토|확인|요청|보고|현황|결과|의견|답변|송부|명단|조사|수요)/;

/** 명단 머리말·번호 줄로 쓰이는 말 */
const ROSTER_HEADER = /^(부서|부서명|과|과명|팀|팀명|소속|기관|기관명|동|동명|연번|번호|순번|명단|부서명단|구분|비고)$/;

/** 줄 앞 글머리·번호 (ㅇ·①·㉮·Ⅰ.·※·▶ 도: 빠져 있어 "ㅇ 총무과" 를 명단 이름 "ㅇ 총무과" 로 읽어 모든 부서가 미제출로 나왔다) */
const BULLET = /^\s*(?:[-*•○□■◦·ㅇ※▶▷►◆◇●◎❍▪]|[①-⑳㉮-㉻㈎-㈛]|[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]\.?|\d+[.)]|\(\d+\)|[가-하][.)])\s*/;
/** 명단 상한: 넘으면 알리지 않고 잘렸다(300) → 시군구 전 부서·읍면동을 넉넉히 */
const ROSTER_MAX = 2000;

/** 붙여 넣은 글 → 부서 이름 (줄·쉼표·탭으로 나눔, 앞 글머리·번호·괄호 설명은 뗀다).
 *  괄호 설명만 다른 같은 이름("총무팀(가온1동)"·"총무팀(가온2동)")은 괄호째 둔다: 떼면 한 부서로 합쳐져 한쪽 미제출을 못 잡았다.
 *  deptOnly: 문서 문단에서 읽는 명단이라 부서 끝말(과·팀·동 …)이 있는 줄만 (제목 "제출 대상 부서"·"※ 10. 20.까지 회신" 이 부서로 들어갔다) */
export function rosterFromText(text: string, deptOnly = false): string[] {
  const items: Array<{ base: string; full: string }> = [];
  for (const raw of text.split(/[\n\r,，;\t、]+/)) {
    const full = raw.replace(BULLET, '').trim();
    const base = full.replace(/\(.*?\)|（.*?）/g, '').trim();
    const k = norm(base);
    if (!k || k.length > 30 || /^\d+$/.test(k) || /^[-:]+$/.test(k) || ROSTER_HEADER.test(k)) continue;
    if (deptOnly && !SUFFIX.test(k)) continue;
    items.push({ base, full });
  }
  // 괄호를 뗀 이름이 같은데 괄호 설명이 서로 다른 줄은 괄호째
  const quals = new Map<string, Set<string>>();
  for (const it of items) quals.set(norm(it.base), (quals.get(norm(it.base)) ?? new Set()).add(norm(it.full)));
  const out: string[] = [];
  const seen = new Set<string>();
  for (const it of items) {
    const name = (quals.get(norm(it.base))!.size > 1 ? it.full : it.base).replace(/\s+/g, ' ');
    const k = norm(name);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(name);
  }
  return out.slice(0, ROSTER_MAX);
}

/** 부서 열 머리 우선순위: 부서 이름 열 → 소속 → 기관. "부서장·소속 인원·담당자" 처럼 부서 낱말이 든 다른 열은 빼고 */
const HEAD_TIERS = [/^(부서명|부서|과명|팀명|동명|과|팀|동|제출부서|부서및팀)$/, /^(소속|소속부서)$/, /^(기관명|기관)$/, /부서|과명|팀명|소속|동명/];
const NOT_DEPT_HEAD = /(장|인원|수|명수|담당자|담당|연락처|전화|번호|코드)$/;

/** 표 격자 → 부서 열 (부서 이름 열을 먼저, 값이 부서 끝말을 가진 열을 고른다. 없으면 글이 가장 많은 첫 열).
 *  머리에 "부서·기관" 이 들기만 하면 첫 열을 골라 "기관명|부서명" 표는 명단이 ["가온시"], "연번|부서장|부서명" 은 사람 이름이 됐다 */
function rosterFromGrid(grid: string[][]): string[] {
  const rows = grid.filter((r) => r.some((c) => c.trim()));
  if (!rows.length) return [];
  const head = rows[0].map((c) => norm(c));
  let body = rows.slice(1);
  const deptish = (c: number) => body.filter((r) => SUFFIX.test(norm(r[c] ?? ''))).length / Math.max(1, body.filter((r) => (r[c] ?? '').trim()).length);
  const cands = HEAD_TIERS.flatMap((re) => head.map((h, i) => (re.test(h) && !NOT_DEPT_HEAD.test(h) ? i : -1)).filter((i) => i >= 0));
  const ordered = [...new Set(cands)];
  let col = ordered.find((i) => deptish(i) >= 0.5) ?? ordered[0] ?? -1;
  if (col < 0) {
    const cols = Math.max(...rows.map((r) => r.length));
    const texty = (c: number) => rows.filter((r) => /[가-힣]/.test(r[c] ?? '') && !/^\d+$/.test(norm(r[c] ?? ''))).length;
    col = Array.from({ length: cols }, (_, c) => c).sort((a, b) => texty(b) - texty(a) || a - b)[0];
    body = rows;
  }
  return rosterFromText(body.map((r) => r[col] ?? '').join('\n'));
}

/** 명단 파일 → 부서 이름 (엑셀·CSV 는 부서 열, 한글·워드·PDF 는 첫 표의 부서 열이나 줄마다 하나) */
export async function rosterFromFile(path: string, signal?: AbortSignal): Promise<string[]> {
  const fmt = formatOf(path);
  if (fmt === 'csv') return rosterFromGrid(parseCsv(await readTextFile(path)));
  if (fmt === 'txt' || fmt === 'md') return rosterFromText(await readTextFile(path));
  const r = await parseDoc(path, { images: false, ocr: 'off', signal });
  const table = r.blocks.find((b) => b.type === 'table' && b.table && b.table.rows >= 2)?.table;
  if (table) {
    const names = rosterFromGrid(tableGrid(table));
    if (names.length) return names;
  }
  return rosterFromText(r.markdown.replace(/^#+\s*/gm, '').replace(/\|/g, '\n'), true);
}

/** 과·실·동·국으로 끝나지만 부서가 아닌 흔한 낱말 ("조사 결과"의 결과, "추진 성과"의 성과) */
const NOT_DEPT = /(?:결과|성과|효과|통과|초과|부과|경과|일과|교과|활동|행동|운동|이동|변동|연동|자동|공동|합동|사실|현실|확실|진실|전국|결국)$/;

/** 파일 이름(확장자 뺀 것)·폴더 이름에서 부서처럼 생긴 토막 (명단이 없을 때) */
function deptFromName(name: string): string {
  const tokens = name.normalize('NFC').split(/[_\-\s()[\]]+/).filter(Boolean);
  for (let i = tokens.length - 1; i >= 0; i--) {
    const t = tokens[i];
    if (t.length >= 2 && t.length <= 12 && DEPT_TOKEN.test(t) && !NOT_DEPT.test(t) && /[가-힣]/.test(t)) return t;
  }
  return '';
}

export interface DeptHints {
  path: string;
  /** 부서·소속 칸 값 */
  values: string[];
  /** 본문 글 (앞부분만 봐도 된다) */
  text: string;
  /** 제출 파일이 든 폴더 이름 (넣은 파일들의 공통 위 폴더 아래만, 가까운 것부터). 파일 이름에 부서가 없을 때 본다 */
  folders?: string[];
}

/** 본문에서 이 뒤에 오면 제출처다("총무과로 제출"·"총무과로 회신"), 앞에 오면 받는 곳이다("수신 총무과") */
const TO_AFTER = /^(?:으?로(?:제출|회신|보내|송부|송부바|발송|전송)|에(?:제출|회신|보내|송부)|앞|귀하|담당자앞)/;
const TO_BEFORE = /(?:수신|받는곳|제출처|회신처|보낼곳)$/;

interface Key { name: string; full: string; stem: string; parts: string[]; fullRe: RegExp; stemRe: RegExp }
const matchers = new WeakMap<string[], (h: DeptHints) => { dept: string; in_roster: boolean }>();

/** 제출물 하나의 부서. roster 가 있으면 명단 이름으로(in_roster), 없거나 못 찾으면 부서 칸·파일 이름에서 짐작.
 *  명단마다 맞추기 함수를 한 번 만든다: 줄마다 정규식을 새로 만들어 3만 줄 CSV 에 13초 동안 엔진이 멈췄다 */
export function matchDept(roster: string[], h: DeptHints): { dept: string; in_roster: boolean } {
  let m = matchers.get(roster);
  if (!m) { m = deptMatcher(roster); matchers.set(roster, m); }
  return m(h);
}

function deptMatcher(roster: string[]): (h: DeptHints) => { dept: string; in_roster: boolean } {
  const keys: Key[] = roster.map((name) => {
    const full = norm(name);
    // 괄호째 둔 이름("총무팀(가온1동)")은 앞 이름과 괄호 설명이 모두 있어야 그 부서
    const qual = /\((.*?)\)|（(.*?)）/.exec(name);
    const parts = qual ? [norm(name.replace(/\(.*?\)|（.*?）/g, '')), norm(qual[1] ?? qual[2] ?? '')].filter(Boolean) : [full];
    const stem = qual ? parts[0] : deptStem(name);
    // 숫자 앞에는 "제" 가 있어도 된다 (norm 이 "제1동" 을 "1동" 으로 맞춘다)
    const pat = [...full].map((c, i) => `${/\d/.test(c) && !/\d/.test(full[i - 1] ?? '') ? '제?' : ''}${escapeRe(c)}`).join('[\\s·・.,:()\\[\\]「」『』<>]*');
    return { name, full, stem, parts, fullRe: new RegExp(pat, 'g'), stemRe: new RegExp(`${escapeRe(stem)}(?:과|팀|동|실)`, 'g') };
  });
  const byValue = new Map<string, { dept: string; in_roster: boolean } | null>();
  const has = (k: Key, n: string) => k.parts.every((p) => n.includes(p));
  return (h) => {
    if (keys.length) {
      // 1) 부서 칸 값: 온이름·줄기가 같거나, 값 안에 명단 이름이 들었다("가온시 복지국 복지정책과"·"총무과 인사팀"·"기획예산과(예산팀)")
      for (const v of h.values) {
        const n = norm(v);
        if (!n) continue;
        if (!byValue.has(n)) {
          const hit = keys.find((k) => k.parts.length > 1 && has(k, n)) ?? keys.find((k) => k.full === n) ?? keys.find((k) => k.parts.length === 1 && k.stem === deptStem(v))
            ?? keys.filter((k) => k.full.length >= 2 && has(k, n)).sort((a, b) => b.full.length - a.full.length)[0];
          byValue.set(n, hit ? { dept: hit.name, in_roster: true } : null);
        }
        const got = byValue.get(n);
        if (got) return got;
      }
      if (h.path) {
        const byFile = fromFileName(keys, basename(h.path, extname(h.path)));
        if (byFile) return { dept: byFile.name, in_roster: true };
      }
      // 2-1) 위 폴더 이름: 부서마다 폴더를 만들어 같은 이름(교육대상자명단.csv)으로 받은 제출물. 안 보면 모두 "부서 확인 필요"로
      // 미제출에 잡혀 낸 부서에 독촉 글이 갔다
      for (const f of h.folders ?? []) {
        const byFolder = fromFileName(keys, f);
        if (byFolder) return { dept: byFolder.name, in_roster: true };
      }
      // 3) 본문: 온이름 또는 "줄기+과·팀·동·실" 이 가장 먼저 나오는 부서. 제출처("총무과로 제출")·받는 곳("수신 총무과")은 건너뛴다:
      // 낸 부서 대신 제출처가 "제출"로 잡혀 독촉 글이 낸 부서로 갔다. 같은 자리면 온이름(총무팀)이 줄기 꼴(총무과의 총무+팀)보다 먼저
      const text = norm(h.text.slice(0, 4000));
      if (text) {
        const own = (at: number, len: number) => !TO_AFTER.test(text.slice(at + len, at + len + 8)) && !TO_BEFORE.test(text.slice(Math.max(0, at - 6), at));
        const first = (re: RegExp) => { re.lastIndex = 0; for (const x of text.matchAll(re)) if (own(x.index, x[0].length)) return x.index; return -1; };
        const found = keys
          .map((k) => {
            if (k.parts.length > 1) return { k, at: has(k, text) ? text.indexOf(k.parts[0]) : -1, exact: 1 };
            const full = first(new RegExp(escapeRe(k.full), 'g'));
            const stem = first(k.stemRe);
            const at = [full, stem].filter((x) => x >= 0);
            return { k, at: at.length ? Math.min(...at) : -1, exact: full >= 0 && full === Math.min(...at) ? 1 : 0 };
          })
          .filter((x) => x.at >= 0)
          .sort((a, b) => a.at - b.at || b.exact - a.exact || b.k.full.length - a.k.full.length)[0];
        if (found) return { dept: found.k.name, in_roster: true };
      }
    }
    const guess = h.values.map((v) => v.trim()).find((v) => v && v.length <= 20)
      ?? (deptFromName(basename(h.path, extname(h.path))) || (h.folders ?? []).map(deptFromName).find(Boolean) || '');
    return { dept: guess, in_roster: false };
  };
}

/** 2) 파일 이름(확장자 뺀 것)·폴더 이름: 온이름이 든 것 중 가장 긴 것, 없으면 줄기 (같은 길이면 뒤에 나온 것: 서식 이름_부서 꼴) */
function fromFileName(keys: Key[], name: string): Key | undefined {
  const raw = name.normalize('NFC');
  const n = norm(raw);
  const paren = keys.find((k) => k.parts.length > 1 && k.parts.every((p) => n.includes(p)));
  if (paren) return paren;
  // 줄기(총무과의 "총무")는 파일 이름의 토막 하나가 그 줄기일 때만 맞춘다. 이름 어디에든 들어 있으면 맞는 것으로 보면
  // "교육수요조사_최종"이 조사과로, "홍보계획_제출"이 홍보과로 잡혀 그 부서가 미제출 목록에서 빠진다
  const tokens = raw.split(/[\s_\-.,()[\]{}·~+]+/).filter(Boolean);
  // 끝말이 붙은 토막(총무팀)은 어디서나, 줄기만인 토막(총무)은 맨 끝 토막일 때만 (서식 이름_부서 꼴).
  // 줄기만인 토막이 앞·가운데에 있으면 보통 낱말이다: "정보과학 교육 수요조사"의 "교육"은 교육과가 아니다
  const stemAt = (stem: string) => tokens.map((t, i) => (norm(t) === stem ? i === tokens.length - 1 : deptStem(t) === stem)).lastIndexOf(true);
  const byStem = keys
    .map((k) => ({ k, at: k.parts.length === 1 && k.stem.length >= 2 ? stemAt(k.stem) : -1 }))
    .filter((x) => x.at >= 0)
    .sort((a, b) => b.k.stem.length - a.k.stem.length || b.at - a.at)[0]?.k;
  // 온이름도 다른 낱말의 앞부분이면 그 부서가 아니다 ("교육과정 수요조사" 의 "교육과").
  // 띄어쓰기를 지우기 전 이름에서 본다: 뒤가 띄어쓰기·구분 글자·끝이거나("주민자치 지원팀 제출자료"), 부서 이름 뒤에 흔히 붙여 쓰는 말이
  // 이어질 때("총무과제출자료"·"구의제1동주민센터")만 맞춘다. 돌려주는 자리는 띄어쓰기를 지운 이름 기준(가장 뒤의 것)
  const fullAt = (k: Key) => {
    let best = -1;
    k.fullRe.lastIndex = 0;
    for (const m of raw.matchAll(k.fullRe)) {
      const after = raw.slice(m.index + m[0].length);
      if (!/^[가-힣]/.test(after) || AFTER_DEPT.test(norm(after))) best = norm(raw.slice(0, m.index)).length;
    }
    return best;
  };
  const byFull = keys
    .map((k) => ({ k, at: k.full.length >= 2 ? fullAt(k) : -1 }))
    .filter((x) => x.at >= 0)
    .sort((a, b) => b.k.full.length - a.k.full.length || b.at - a.at)[0];
  // 온이름과 줄기 토막이 서로 다른 부서를 가리키면 뒤에 나온 쪽 (서식 이름_부서 꼴: "총무과 요청자료_기획예산")
  const stemPos = byStem ? norm(tokens.slice(0, stemAt(byStem.stem)).join('')).length : -1;
  return byFull && byStem && byFull.k !== byStem ? (stemPos > byFull.at ? byStem : byFull.k) : byFull?.k ?? byStem;
}
