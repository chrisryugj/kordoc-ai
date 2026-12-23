/** 받은 공문 읽기 — 글에서 보낸 곳·문서번호·시행일·제목·요청 사항과 기한을 뽑는다 (AI 없이, 공문 서식 규칙으로)
 *
 * - 문서번호·기관: AI 회신 초안과 같은 규칙(receivedDocRef: 끝부분 "시행 부서-번호 (시행일)" 줄 + 발신명의).
 *   기관명을 못 찾으면 두문(수신 줄 바로 위 행정기관명) → 발신명의(끝. 아래 "…장") → 짧은 첫 줄.
 * - 요청: 요청 말(제출·회신·보고·참석…)이 든 "~주시기 바랍니다/바람" 문장, 기한("~까지")이 붙은 요청 문장,
 *   "~까지 … 제출" 꼴 개조식 줄. 하나도 없으면 "협조하여 주시기 바랍니다" 같은 일반 요청 문장.
 * - 기한: "~까지"·"~10.16."(물결) 날짜, "제출기한: 날짜" 줄, 표의 "기한" 칸, 제목의 "(10. 23.까지)".
 * - 수신이 내부결재인 문서는 요청을 뽑지 않는다.
 *   행사 "일시"처럼 까지·기한이 없는 날짜는 기한이 아니다.
 */

import { receivedDocRef } from '../ai/prompts.js';
import { realTag, unmarkHtml, unmarkMd } from '../converter/marks.js';
import { outerTables, UNDERSCORE_BOLD } from '../converter/plain.js';
import { aroundDay, dateAtStart, labeledDue, todayIso, UNTIL_SRC, untilDates, untilHits } from './dates.js';
import { boxLines, isChore, itemIndex, looseDeadlines, MARKER, mergeDeadlines, requestText, type Deadline, type Found } from './requests.js';
import { headOf } from '../../../studio-plugin/whole-cut.mjs';

export interface Extracted {
  sender?: string;
  doc_number?: string;
  sent_date?: string;
  title?: string;
  /** due_time: 기한 시각 "HH:MM" (적혀 있을 때만) */
  requests: Array<{ text: string; due?: string; due_time?: string }>;
}

/** HTML 표 → "| 칸 | 칸 |" 줄. 칸 안의 표(중첩 표)는 안쪽부터 칸 글로 편다: 바깥 표를 첫 "</table>" 에서 끊으면
 *  안쪽 표의 태그가 요청 글로 새고("<tr><td>파트3 취업훈련…") 바깥 표 뒤쪽 칸(제출기한)을 잃었다 */
function tablesToRows(md: string): string {
  const rows = (t: string) => (t.match(/<tr[\s\S]*?<\/tr>/gi) ?? [])
    .map((tr) => `| ${(tr.match(/<t[hd][^>]*>[\s\S]*?<\/t[hd]>/gi) ?? []).map((c) => c.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()).join(' | ')} |`);
  // 안쪽 표(다른 표를 품지 않은 표)부터: 바깥 표 안에 있으면 칸 글 한 줄로, 아니면 표 줄로
  const inner = /<table\b(?:(?!<table\b)[\s\S])*?<\/table>/i;
  for (let guard = 0; guard < 200; guard++) {
    const m = inner.exec(md);
    if (!m) break;
    const before = md.slice(0, m.index);
    const nested = (before.match(/<table\b/gi)?.length ?? 0) > (before.match(/<\/table>/gi)?.length ?? 0);
    const out = nested ? rows(m[0]).map((r) => r.replace(/^\|\s*|\s*\|$/g, '').replace(/\s*\|\s*/g, ' ')).join(' ') : rows(m[0]).join('\n');
    md = md.slice(0, m.index) + out + md.slice(m.index + m[0].length);
  }
  // 200개를 넘는 표(붙임 명부가 본문에 이어진 공문)는 남은 표 태그를 지운다: 그대로 두면 "<tr><td>…" 가 요청 글로 샜다.
  // 줄 끝은 줄바꿈, 칸 경계는 빈칸으로 (칸 글은 남긴다)
  return md.replace(/<\/tr\s*>/gi, '\n').replace(/<\/?(?:table|thead|tbody|tfoot|tr|td|th|caption|colgroup|col)\b[^>]*>/gi, ' ');
}

/** 마크다운 → 읽기 좋은 줄: 이스케이프·강조·그림·제목 표지를 걷고 HTML 표는 "| 칸 | 칸 |" 줄로 */
export function cleanLines(md: string): string[] {
  // 병합 칸 표(HTML)와 그 밖의 글은 kordoc 표기가 다르다(converter/marks): 표는 칸 글 그대로 줄로 펴고, 나머지는 꾸밈 표시를 걷은 뒤 푼다.
  // 한 목록으로 훑어 병합 칸의 "\\서버\폴더" 에서 역슬래시가, "**표시는 …" 에서 별표가 빠졌고, 본문의 원문 글자 "\<b>"·"\<table>" 은
  // 태그로 지워져 "\" 만 남았다. 빈칸 줄 "______" 은 굵게 표시가 아니다
  const text = outerTables(md.replace(/\r\n?/g, '\n'),
    (table) => `\n${unmarkHtml(tablesToRows(table))}\n`,
    (rest) => unmarkMd(rest
      // 닫히지 않은 표(잘린 글)의 태그는 지운다: 줄 끝은 줄바꿈, 칸 경계는 빈칸으로
      .replace(/<\/tr\s*>/gi, '\n').replace(realTag('table|thead|tbody|tfoot|tr|td|th|caption|colgroup|col'), ' ')
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(realTag('u|b|i|em|strong|sup|sub|span|font|mark'), '')
      .replace(/^[ \t]*#{1,6}\s+/gm, '')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\*\*/g, '')
      .replace(UNDERSCORE_BOLD, '$1')));
  return text.split('\n').map((l) => l.replace(/[ \t ]+/g, ' ').trim()).filter((l) => l !== '');
}

/** 머리·끝 서식 줄 — 요청을 찾지 않고, 앞 줄에 이어 붙이지도 않는다 */
const HEADER = /^(?:수\s?신|\(경유\)|경\s?유(?:\s|$)|제\s?목|시\s?행\s+[가-힣A-Za-z0-9·]+-\d+|접\s?수\s*(?:\(|[가-힣A-Za-z0-9·]+-\d+)|붙\s?임\s*(?:\d+\.|[:：]|.*\d+\s*[부매권]\.)|우\s?\d|전화(?:번호)?\s*[\d(]|팩스(?:번호)?\s*[\d(]|기안자|검토자|협조자|결재권자)/;
const TERMINAL = /(?:[.。!?]["”’)]?|다)$/;
const HEAD_TITLE = /^[가-힣A-Za-z0-9·()\s]{1,30}?(?:장관|차관|지사|청장|시장|군수|구청장|교육감|이사장|위원장|원장|총장|사장|소장|의장|단장|센터장|본부장|국장|과장|대표이사|위원|장)$/;

/** 요청 문장 끝맺음 (바랍니다·바람·요망·주십시오·할 것·부탁드립니다) */
const ASK = /(?:바랍니다|바람|요망|주십시오|할\s*것|부탁드립니다)\.?$/;
/** 공식 요청 끝맺음("요청 드립니다" 띄어 쓴 것도) — 다른 요청이 없을 때만 쓴다 */
const FORMAL = /요청\s?(?:합니다|드립니다)\.?$/;
/** 수신이 내부결재면 받는 쪽 할 일이 없다 (기관 안에서 결재받은 문서) */
const INTERNAL = /^수\s?신(?:자)?\s*[:：]?\s*내\s?부\s?결\s?재/;
/** 요청 말 — 이것이 든 요청 문장만 할 일로 친다 ("협조하여 주시기 바랍니다"만 있는 문장은 다른 요청이 없을 때만) */
const WANT = /제출|회신|회보|보고|참석|신청|작성|통보|송부|등록|입력|납부|제공|추천|지정|알려|보내|반납/;
/** 쉼표로 끝난 줄의 맺음말이 요청하는 말인가 ("명단 제출,"·"제출하고,"·"회신하여 주시고,"). "…함을 알려온 바," 는 아니다 */
const WANT_END = /(?:제출|회신|회보|보고|참석|신청|작성|통보|송부|등록|입력|납부|제공|추천|지정|반납)(?:\s?(?:하고|하며|하되|하시고|하시되|(?:하여|해)\s?주시고))?\s*[,，]$/;

interface Para {
  text: string;
  line: number;
  item: number;
}

/** 기한 이름표 줄("제출기한: …"·"기한 및 제출: …") 아래 다른 이름표 줄("제출방법: …"): 항목 기호 없이 이어지면 앞 줄에 붙여 "제출기한: 제출방법: 공문" 이 요청이 됐다(65차).
 *  기한 줄 뒤에서만 나눈다: "제출방법: 서식을 작성하여 12. 18.까지 / 전자우편: …로 제출"은 한 문장이 두 줄로 갈라진 것이다 */
const LABELED = /^[가-힣][가-힣\s]{0,10}[:：]/;
const DUE_PARA = /^[가-힣\s]{0,20}?(?:기\s*한|마감(?:\s*일(?:시)?)?|기일)[가-힣\s]{0,10}[:：]/;

/** 줄 → 문단. 문장이 안 끝난 줄은 다음 줄과 잇는다 (한컴 문단이 "붙임과 같이 / 제출합니다."로 갈라져 나오는 경우) */
function paragraphs(lines: string[]): Para[] {
  const items = itemIndex(lines);
  const out: Para[] = [];
  let open: Para | null = null;
  lines.forEach((line, i) => {
    if (line.startsWith('|')) { open = null; return; }
    const prev: Para | null = open;
    if (prev && !TERMINAL.test(prev.text) && prev.text.length >= 20 && !MARKER.test(line) && !HEADER.test(line) && !HEAD_TITLE.test(line) && !HEADER.test(prev.text) && !(LABELED.test(line) && DUE_PARA.test(prev.text.replace(MARKER, '')))) {
      prev.text += ` ${line}`;
      return;
    }
    open = { text: line, line: i, item: items[i] };
    out.push(open);
  });
  return out;
}

/** 문단 → 문장 ("…바랍니다. 끝."은 두 문장). "…참석하여 주시기 바라며, …제출하여 주시기 바랍니다."는 요청 둘 */
function sentences(text: string): string[] {
  return text.split(/(?<=(?:다|람|망|것|음|함|임|요|오)\.)\s+(?=\S)/)
    .flatMap((s) => s.split(/(?<=주(?:시기|시길)\s?바라며),?\s+/).map((x, i, all) => (i < all.length - 1 ? x.replace(/바라며$/, '바랍니다.') : x)))
    .map((s) => s.trim()).filter(Boolean);
}

/** 수신 줄 바로 위의 행정기관명 (두문). 옛 서식은 머리 줄도 "수신자"라 제목 줄보다 앞의 수신 줄을 본다 */
function headAgency(lines: string[]): string | undefined {
  const title = lines.findIndex((l) => /^제\s?목/.test(l));
  const i = lines.findIndex((l, k) => /^수\s?신/.test(l) && (title < 0 ? !/^수\s?신자/.test(l) : k < title));
  const t = i > 0 ? lines[i - 1] : '';
  if (!t || MARKER.test(t) || HEADER.test(t)) return undefined;
  return /^[가-힣A-Za-z0-9·()\s]{2,30}$/.test(t) && /[가-힣]/.test(t) ? t : undefined;
}

/** 발신명의 — "끝." 아래의 "…장·…지사" 줄 */
function signer(lines: string[]): string | undefined {
  let end = -1;
  lines.forEach((l, i) => { if (/끝\.?$/.test(l)) end = i; });
  const from = end >= 0 ? end + 1 : Math.floor(lines.length * 0.6);
  return lines.slice(from, from + 6).find((l) => l.length <= 30 && HEAD_TITLE.test(l));
}

/** 짧은 첫 줄 (기관명처럼 생긴 것만) */
function firstLine(lines: string[]): string | undefined {
  const t = lines.find((l) => !l.startsWith('|'));
  return t && /^[가-힣A-Za-z·()\s]{2,20}$/.test(t) && !HEADER.test(t) ? t : undefined;
}

/** 제목 줄 → 없으면 제목처럼 생긴 첫 줄 (기관명·날짜 줄·항목 줄 빼고) */
function titleOf(lines: string[], agency?: string): string | undefined {
  for (const l of lines) {
    const m = /^제\s?목\s*[:：]?\s*(\S.*)$/.exec(l) ?? /^\|\s*제\s?목\s*\|\s*([^|]+?)\s*\|/.exec(l);
    if (m) return headOf(m[1].trim(), 120);
  }
  return lines.find((l) => !l.startsWith('|') && l !== agency && l.length >= 6 && l.length <= 80 && !MARKER.test(l) && !HEADER.test(l)
    && !/시점|배포|수\s?신|경\s?유/.test(l) && (l.match(/\d/g)?.length ?? 0) <= l.length * 0.2)?.slice(0, 120);
}

/** 결재선의 결재 날짜: 온나라 공문은 대부분 시행 줄에 날짜가 없고("시행 정책기획관-12281 접수") 결재선 줄에 결재한 날이 찍힌다
 *  ("… 정책기획관 전결 2026. 10. 7."·"기획조정실장 2026. 10. 7."·"대결 2026. 10. 7. 청장 전결"). 실제 공문 390건 가운데 203건이 이 꼴이라
 *  시행일이 비었고, 연도 없는 기한("1. 5.까지")을 넣은 날 기준으로 짐작해 한 해 지난 공문을 늦게 넣으면 다음 해로 잡혔다.
 *  확신할 수 있을 때만: 마지막 시행 줄(문서번호가 있는 줄) 바로 위 여섯 줄 안, 본문 끝("끝.") 아래의 줄에서, 연도까지 적힌 날짜가
 *  줄 끝에 있거나 그 줄에 전결·대결이 있을 때. 시행 줄에 가까운 줄(마지막 결재)부터 본다 */
const APPROVED = /(?:19|20)\d{2}\s*\.\s*\d{1,2}\s*\.\s*\d{1,2}\s*\.?/g;
function approvalDate(lines: string[], today: string): string | undefined {
  let at = lines.length - 1;
  while (at >= 0 && !/^(?:\|\s*)?시\s?행[\s:：|]+[^|]{1,40}?-\s?\d/.test(lines[at])) at--;
  for (let i = at - 1; i >= 0 && i >= at - 6; i--) {
    const l = lines[i].replace(/[\s|]+$/, '');
    if (/끝\.?$/.test(l)) break;
    const last = [...l.matchAll(APPROVED)].pop();
    if (!last || /^(?:\|\s*)?수\s?신/.test(l) || !(last.index + last[0].length === l.length || /전결|대결/.test(l))) continue;
    return dateAtStart(last[0], today, true);
  }
  return undefined;
}

/** 기관·문서번호·시행일 */
function header(lines: string[], today: string): Pick<Extracted, 'sender' | 'doc_number' | 'sent_date'> {
  const ref = receivedDocRef(lines.join('\n'));
  const refAgency = ref ? ref.ref.slice(0, ref.ref.indexOf(ref.number)).trim() : '';
  const agency = refAgency || headAgency(lines);
  const sender = agency ?? signer(lines) ?? firstLine(lines);
  const sentRaw = ref ? /\(([^()]*)\)\s*$/.exec(ref.ref)?.[1] : undefined;
  const sent = (sentRaw ? dateAtStart(sentRaw, today, true) : undefined) ?? (ref ? approvalDate(lines, today) : undefined);
  // 문서번호가 이미 기관 이름으로 시작하면 또 붙이지 않는다("광진구긴급구조통제단 광진구긴급구조통제단-613")
  const number = ref && agency && !ref.number.startsWith(agency) ? `${agency} ${ref.number}` : ref?.number;
  return {
    ...(sender ? { sender } : {}),
    ...(number ? { doc_number: number } : {}),
    ...(sent ? { sent_date: sent } : {}),
  };
}

/** 요청 문장 찾기 — found: 할 일 요청, general: "협조하여 주시기 바랍니다" 같은 일반 요청 */
/** "1차 명단은 10. 16.(금)까지, 2차 명단은 10. 30.(금)까지 제출하여 주시기 바랍니다" → 기한마다 한 문장
 *  ("1차 명단은 10. 16.(금)까지 제출하여 주시기 바랍니다" · "2차 명단은 10. 30.(금)까지 제출하여 주시기 바랍니다").
 *  종전엔 한 요청으로 이른 기한에 뒤 절 글("2차 명단은 제출")만 남았다. 절마다 기한 앞이 "…은/는" 으로 나란할 때만 나눈다
 *  ("신청서를 10. 16.까지, 늦어도 10. 30.까지 제출"은 나누지 않는다) */
const TOPIC = /[가-힣A-Za-z0-9)]\s*[은는]$/;
function splitByDues(s: string): string[] {
  const cuts = [...s.matchAll(new RegExp(`(${UNTIL_SRC})\\s*,\\s*`, 'g'))];
  if (!cuts.length) return [s];
  const heads: string[] = [];
  let from = 0;
  for (const m of cuts) {
    const clause = s.slice(from, m.index! + m[1].length);
    if (!TOPIC.test(clause.replace(new RegExp(UNTIL_SRC, 'g'), '').trim()) || untilDates(clause, '2000-01-01').length !== 1) return [s];
    heads.push(clause);
    from = m.index! + m[0].length;
  }
  const last = s.slice(from);
  const tailAt = [...last.matchAll(new RegExp(UNTIL_SRC, 'g'))].pop();
  const tail = tailAt ? last.slice(tailAt.index! + tailAt[0].length).trim() : '';
  if (!tail || !TOPIC.test(last.slice(0, tailAt!.index).trim())) return [s];
  return [...heads.map((h) => `${h} ${tail}`), last];
}

/** 기한을 지우면 이름표만 남는 줄("정산서 제출기한: 12. 18.(금)까지")의 이름("정산서 제출 기한"), 그런 줄이 아니면 undefined. 요청으로 넣으면 목록의 요청 사항이
 *  "제출기한:" 으로 시작하고 진짜 요청에는 기한이 없어("까지"가 없는 줄은 원래 가까운 요청에 합쳤다, 65차) 따로 적힌 기한으로 돌린다 */
const DUE_LABEL = /^([가-힣\s]{0,20}?)\s*(?:기\s*한|마감(?:\s*일(?:시)?)?|기일)\s*[:：]?$/;
function dueLabel(s: string, ref: string): string | undefined {
  const m = DUE_LABEL.exec(requestText(s).replace(/\([^()]*\)/g, '').trim());
  return m && labeledDue(s, ref) ? `${m[1]} 기한`.trim() : undefined;
}

/** sent: 시행일(있을 때만). 그보다 앞선 "…까지"는 지난 일을 가리킨다 */
function findRequests(lines: string[], ref: string, sent?: string): { found: Found[]; general: Found[]; labeled: Deadline[] } {
  const found: Found[] = [];
  const general: Found[] = [];
  const labeled: Deadline[] = [];
  const items = itemIndex(lines);
  // 글상자(표 칸) 안의 줄은 "…까지" 날짜와 요청 말이 함께 있을 때만 본다(일정표·명부 칸의 다른 글은 종전대로 읽지 않는다)
  const boxed: Array<Para & { cell?: boolean }> = boxLines(lines).map((b) => ({ text: b.text, line: b.line, item: items[b.line], cell: true }));
  for (const p of [...paragraphs(lines), ...boxed] as Array<Para & { cell?: boolean }>) {
    if (HEADER.test(p.text)) continue;
    for (const raw of sentences(p.text).flatMap(splitByDues)) {
      // 끝의 "끝."과 끝맺음 뒤 괄호 덧말("…바랍니다.(향후 반영 검토)")은 뗀다
      const s = raw.replace(/\s*끝\.?$/, '').replace(/((?:바랍니다|바람|요망|주십시오)\.?)\s*\([^()]*\)$/, '$1').trim();
      if (!s) continue;
      const asks = ASK.test(s);
      const formal = !asks && FORMAL.test(s);
      if ((asks || formal) && isChore(s)) continue;
      // "9. 30.까지 제출된 신청서를 검토한 결과 … 10. 30.까지 제출" 처럼 시행일 앞 날짜는 지난 일이다: 가장 이른 것을 고르면 그 날짜가 기한이 됐다.
      // 시행일 뒤(같은 날 포함) 날짜가 있으면 그것들만 본다
      const hits = untilHits(s, ref);
      const all = hits.map((h) => h.due).sort();
      const ahead = sent ? all.filter((d) => d >= sent) : all;
      const dues = ahead.length ? ahead : all;
      // 칸 줄은 시행일 뒤(같은 날 포함) 날짜만: 실적 표의 지난 날짜("11. 20.까지 12건 접수, 10건 통보")가 도착하자마자 지난 기한이 됐다
      if (p.cell && (!ahead.length || !WANT.test(s))) continue;
      // 기한 시각(14:00·오전 10시)은 요청 글에서 지우니 따로 남긴다 (화면에 "14:00까지")
      const time = hits.find((h) => h.due === dues[0] && h.time)?.time;
      const entry = (): Found => ({ text: requestText(s), due: dues[0], ...(time ? { time } : {}), line: p.line, item: p.item });
      if (asks && (WANT.test(s) || dues.length)) found.push(entry());
      // 쉼표로 끝난 줄은 다음 항목으로 이어지는 문장이다("2. …12월 31일까지 귀국해야 하며 … 알려온 바," / "3. … 협조하여 주시기 바랍니다."):
      // 개조식으로 읽으면 배경 설명의 날짜가 받는 쪽 기한이 됐다. 요청하는 말로 끝난 줄("…까지 명단 제출,"·"…까지 제출하고,")은 쉼표가 있어도 개조식이다
      else if (!asks && !formal && dues.length && WANT.test(s) && !/다\.?$/.test(s) && (!/[,，]$/.test(s) || WANT_END.test(s))) { // 개조식 "~까지 … 제출"
        const label = dueLabel(s, ref);
        if (label) labeled.push({ label, due: dues[0], ...(time ? { time } : {}), line: p.line, item: p.item });
        else found.push(entry());
      }
      else if (asks || formal) general.push(entry());
    }
  }
  return { found, general, labeled };
}

/** 앞 공문만: 본문 "끝." 뒤 첫 "시행" 줄과 그 아래 결문 줄(접수·우편·전화·공개 구분)까지. 그 뒤는 붙임(올려 보내는 윗기관 공문·내부결재 문서)이다.
 *  합친 PDF 에서 붙임 공문의 시행 줄·기한이 앞 공문 것으로 섞여 도착하자마자 기한이 지났다고 떴고, 붙임이 내부결재면 요청을 모두 버렸다 */
const FOOTER = /^(?:접\s?수|우\s?\d|전화|전송|팩스|공개|\/|주소|https?:|www\.|[가-힣A-Za-z0-9._-]+@)/;
function firstLetter(lines: string[]): string[] {
  const end = lines.findIndex((l) => /끝\.?\s*$/.test(l));
  if (end < 0) return lines;
  const at = lines.findIndex((l, i) => i > end && /^(?:\|\s*)?시\s?행[\s:：|]+[^-|]{1,40}?-\s?\d/.test(l));
  if (at < 0) return lines;
  let stop = at + 1;
  while (stop < lines.length && stop <= at + 6 && FOOTER.test(lines[stop])) stop++;
  return lines.slice(0, stop);
}

/** 공문 글 → 뽑은 값. today(YYYY-MM-DD)는 시행일이 없을 때 연도 기준 */
export function extractInbox(markdown: string, today = todayIso()): Extracted {
  const lines = firstLetter(cleanLines(markdown));
  const head = header(lines, today);
  const title = titleOf(lines, head.sender);
  // 시행일을 못 읽으면 넣은 날(오늘) 앞뒤로 짐작한다 (aroundDay)
  const ref = head.sent_date ?? aroundDay(today);
  const { found, general, labeled } = findRequests(lines, ref, head.sent_date);
  // 시행일보다 앞선 따로 적힌 날짜(표의 접수일자·신청일 등)는 지난 일이다
  const ahead = (d: Deadline) => !head.sent_date || d.due >= head.sent_date;
  // "제출기한: …까지" 줄은 문단으로 읽은 것을 쓴다: 같은 줄만 다시 읽으면 줄이 갈라진 끝 날짜·시각("12. 14.(월) / ~ 12. 18.(금) 18:00까지")을 놓친다
  const loose = looseDeadlines(lines, ref, title).filter((d) => ahead(d) && !labeled.some((l) => l.line === d.line));
  // 시행일 앞 기한뿐이면 그것이라도 남긴다(문장 속 "…까지"와 같은 규칙): 버리면 시행일을 늦게 찍은 공문이 "기한 없음"으로, 요청 없는 공문은 빈 줄로 들어갔다
  const dues = loose.length || labeled.some(ahead) ? labeled.filter(ahead) : labeled;
  const requests = lines.some((l) => INTERNAL.test(l)) ? [] : mergeDeadlines(found.length ? found : general, [...loose, ...dues]);
  return { ...head, ...(title ? { title } : {}), requests };
}
