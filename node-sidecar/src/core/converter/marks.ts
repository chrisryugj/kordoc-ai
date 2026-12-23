/** kordoc 표기 → 원문 글자. 문서 찾기·결재 전 점검 발췌·받은 공문 줄·영수증 줄이 같이 쓰는 한 벌
 *  ("글만" 저장은 꾸밈 표시를 걷는 사이에 풀어야 해서 plain.ts 가 같은 규칙을 감추기 방식으로 쓴다)
 *
 *  kordoc 이 원문 글자를 적는 법은 자리마다 다르다:
 *  - 문단·GFM 표 칸: 표시로 읽힐 글자 앞에 역슬래시("\$"·"\<"·"\*"·"\\"), 문자 참조 꼴의 & 는 "\&"("\&lt;" 는 원문 글자 "&lt;")
 *  - 병합 칸 표(HTML <table>)의 칸: 엔티티("&lt;"·"&amp;")와 "\$" 뿐이고 그 밖의 역슬래시·별표·밑줄은 원문 글자다
 *  자리마다 따로 둔 풀기 목록이 이 둘을 섞어, 병합 칸의 "\\서버\폴더"·"AT\&T" 에서 역슬래시가 빠지고
 *  원문 글자 "\<b>" 가 태그로 지워져 "\" 만 남았다 */

import { outerTables } from './plain.js';

const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' };
// 이스케이프와 엔티티는 한 번에 훑는다: 이스케이프를 푼 뒤 엔티티를 풀면 "\&lt;" 가 "<" 가 된다
const MD_MARKS = /\\([\\`*_{}[\]()#+\-.!|~<>&$=^])|&(amp|lt|gt|quot|#39|nbsp);/g;
const HTML_MARKS = /\\(\$)|&(amp|lt|gt|quot|#39|nbsp);/g;
const unmark = (re: RegExp) => (s: string) => s.replace(re, (_m, c: string | undefined, k: string) => c ?? ENTITY[k]);

/** 문단·GFM 표 칸의 표기를 푼다 */
export const unmarkMd = unmark(MD_MARKS);
/** 병합 칸 표(HTML)의 칸 글 표기를 푼다 (태그는 부르는 쪽이 먼저 걷는다) */
export const unmarkHtml = unmark(HTML_MARKS);
/** 문서 글 통째: 표 안팎을 갈라 푼다 (표 태그는 남는다) */
export const unmarkDoc = (md: string) => outerTables(md, unmarkHtml, unmarkMd);

/** kordoc 마크다운의 한 줄이 병합 칸 표의 줄인가: 표는 "<table>"·줄마다 "<tr>…</tr>"·"</table>" 로 온다 (본문에 글자로 적힌 "<tr>" 은 "\<tr>") */
export const isHtmlRow = (line: string) => /^\s*<\/?(?:table|tr)\b/i.test(line);

/** 문단·GFM 표 칸에서 이스케이프되지 않은(앞의 역슬래시가 짝수 개인) 태그. "\<b>" 는 원문 글자라 걷지 않는다 */
export const realTag = (names: string) => new RegExp(String.raw`(?<=(?<!\\)(?:\\\\)*)<\/?(?:${names})\b[^>]*>`, 'gi');
