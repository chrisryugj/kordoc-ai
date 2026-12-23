/** 마크다운 → 꾸밈 없는 글 ("글만" 저장·메신저용 복사)
 *
 * kordoc 은 plain 을 줘도 제목 `#`·표 `|`·이스케이프(`\~`)가 남은 마크다운을 낸다.
 * 표는 칸을 탭으로 이은 줄로(엑셀·메신저에 붙이면 칸이 갈린다), 그 밖의 표시는 걷어 낸다.
 * 의존이 없는 순수 함수라 화면(메신저용 복사)도 같은 것을 불러 쓴다.
 */

const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };

/** 링크 `[글](주소)` — 괄호 안이 주소 꼴일 때만 링크로 본다. "[1](전년 대비 10% 증가)"·"[붙임 1](참조)" 처럼 대괄호 뒤에
 *  그냥 괄호 글이 붙은 것까지 링크로 풀면 근거 번호의 대괄호와 괄호 안 글이 사라진다 */
const URL_CHARS = '[\\w\\-./?%&=#:~+@]';
// 대괄호 안이 숫자·쉼표뿐이면 근거 번호다("[1](3.5%)" · "[2](2024.12.31.)" · "[1, 2](1/2)"): 뒤 괄호가 주소 꼴이어도 링크로 보지 않는다
// 링크 글은 "[" 를 넘어가지 않는다(짝 맞는 한 겹 "[…]" 만 품는다): kordoc 은 원문 글자 "[1](참조)" 를 "[1\](참조)" 로 내는데,
// "]" 아닌 글자를 모두 링크 글로 보아 그 "[" 부터 같은 줄 뒤 링크의 "]" 까지를 한 링크로 읽고 "1](참조) … [가" 를 냈다
const LINK = new RegExp(`\\[(?!\\s*\\d+(?:\\s*,\\s*\\d+)*\\s*\\])((?:[^\\[\\]]|\\[[^\\[\\]]*\\])*)\\]\\((?:<[^>]*>|(?:https?:|mailto:|tel:|file:|#|\\/|\\.{1,2}\\/|www\\.)[^)\\s]*|${URL_CHARS}*[./]${URL_CHARS}*)(?:\\s+"[^"]*")?\\)`, 'g');

/** 줄 안 표시: 그림·링크·굵게·취소선·코드·태그·이스케이프 */
// 이스케이프한 글자(\< \* \_)는 먼저 사용자 영역 글자로 바꿔 둔다: 표시를 걷은 뒤에 풀면 "\<Enter>" 가 태그로 지워져 "\" 만 남았다
// kordoc 4.26.5~ 는 원문 글자 "&lt;"·"&amp;"·"&copy;" 의 & 를 "\&" 로 낸다(문단·GFM 표). 안 풀면 "\<태그\>"·"\&copy;" 가 됐다.
// 원문의 "$" 는 어디서나 "\$" 로 온다(수식 "$…$" 과 가르려고): 안 풀면 "US\$5" 가 저장됐다.
// HTML 표 칸은 엔티티로만 적고(원문 "&lt;" 는 "&amp;lt;") 역슬래시를 겹쳐 적지 않는다: 거기서 이스케이프는 "\$" 하나뿐이고
// 나머지 역슬래시는 원문 글자다 (겹친 것으로 풀어 공유 폴더 "\\서버\폴더" 의 역슬래시 하나가 빠졌다)
const ESCAPED = /\\([\\`*_{}[\]()#+\-.!|~<>"'=:^&$])/g;
const ESCAPED_HTML = /\\(\$)/g;
/** 수식 "$…$"·"$$…$$": kordoc 이 LaTeX 그대로 낸다. 원문의 "$" 는 늘 "\$" 라, 이스케이프 다음 차례로 훑으면 맨 "$" 는 수식의 시작이다.
 *  같은 규칙이 AI 답·글 파일(.md)에도 쓰여 거기서는 맨 "$" 가 금액이다: 여는 "$" 바로 뒤와 닫는 "$" 바로 앞이 빈칸이 아니고 닫는 "$" 뒤가
 *  숫자가 아닐 때만 수식으로 본다(kordoc 수식은 "$" 안쪽에 빈칸을 두지 않는다: 코퍼스 2,280개 모두). 맨 "$" 둘 사이를 모두 수식으로 보아
 *  "$100\~$200"·"$5 \(부가세 별도\), B안 $10" 의 역슬래시가 풀리지 않았다 */
export const MATH = String.raw`\$\$(?:\\[\s\S]|[^\\$])+\$\$|\$(?!\s)(?:\\[^\n]|[^\\$\n])+(?<!\s)\$(?!\d)`;
const ESCAPED_OR_MATH = new RegExp(`${ESCAPED.source}|${MATH}`, 'g');
const ESCAPED_HTML_OR_MATH = new RegExp(`${ESCAPED_HTML.source}|${MATH}`, 'g');
const HIDDEN_BACKSLASH = String.fromCharCode(0xe000 + 92);
// 수식 안의 역슬래시는 표기가 아니라 수식 글자다("\\" 행렬 줄 나눔·"\{" 집합 괄호·"\$"): 풀리지 않게 역슬래시만 감춰 둔다
// (이스케이프로 풀어 행렬의 줄이 붙고 집합 괄호가 묶음 괄호가 됐다)
const hide = (s: string, html: boolean) => s.replace(html ? ESCAPED_HTML_OR_MATH : ESCAPED_OR_MATH,
  (m, c: string | undefined) => (c === undefined ? m.replace(/\\/g, HIDDEN_BACKSLASH) : String.fromCharCode(0xe000 + c.charCodeAt(0))));
const unhide = (s: string) => s.replace(/[-]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xe000));

function inline(s: string, br: string, html = false): string {
  // 그 영역 글자가 원래 든 글(기호 글꼴)은 감추기를 쓰지 않고 예전처럼 끝에서 이스케이프를 푼다 (감추면 원래 글자가 바뀐다)
  if (/[-]/.test(s)) return strip(s, br, html).replace(html ? ESCAPED_HTML : ESCAPED, '$1');
  return unhide(strip(hide(s, html), br, html));
}

function strip(s: string, br: string, html: boolean): string {
  const text = s
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(LINK, '$1')
    .replace(/<br\s*\/?>/gi, br)
    .replace(/<\/?[a-z][^>]*>/gi, '');
  // 병합 칸 표(HTML)의 칸 글은 원문 글자 그대로다: "**"·"__"·"~~"·"`" 를 꾸밈 표시로 걷으면 통계표 주석 "**표시는 추정치, ***표시는 잠정치" 의
  // 별표, "__init__.py" 의 밑줄, "09:00~~12:00, 13:00~~18:00" 의 물결이 빠졌다
  return (html ? text : marks(text))
    // 문단·GFM 표의 "\&lt;" 는 엔티티가 아니라 원문 글자다 (위 ESCAPED 가 푼다)
    .replace(html ? /&(amp|lt|gt|quot|#39|nbsp);/g : /(?<!\\)&(amp|lt|gt|quot|#39|nbsp);/g, (m) => ENTITIES[m] ?? m);
}

/** 낱말 밖의 __굵게__: "report__final__v2" 가 "reportfinalv2" 가 됐다.
 *  감싼 글이 밑줄로 시작·끝나면 빈칸 줄이다(kordoc 은 빈칸 사이의 밑줄을 이스케이프하지 않는다): "성명: ______ (인)" 이 "성명: __ (인)" 이 됐다 */
export const UNDERSCORE_BOLD = /(?<![\p{L}\p{N}])__(?=[^\s_])([\s\S]*?[^\s_])__(?![\p{L}\p{N}])/gu;

/** 굵게·취소선·코드 표시 */
function marks(s: string): string {
  return s
    .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '$1')
    .replace(UNDERSCORE_BOLD, '$1')
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '$1')
    .replace(/`([^`]+)`/g, '$1');
}

/** GFM 표 한 줄 → 칸 (escaped `\|` 는 칸 경계가 아니다) */
function cells(line: string): string[] {
  const body = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
  return body.split(/(?<!\\)\|/).map((c) => inline(c.trim(), ' ').trim());
}

const SEPARATOR = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;

/** HTML 표(병합 칸이 있으면 kordoc 이 HTML 로 낸다) → 탭으로 이은 줄들 */
function htmlTable(html: string): string {
  const rows = html.match(/<tr[\s\S]*?<\/tr>/gi) ?? [];
  return rows
    .map((tr) => (tr.match(/<t[hd][^>]*>[\s\S]*?<\/t[hd]>/gi) ?? [])
      .map((td) => inline(td.replace(/^<t[hd][^>]*>|<\/t[hd]>$/gi, ''), ' ', true).replace(/\s+/g, ' ').trim())
      .join('\t'))
    .join('\n');
}

/** 맨 바깥 표마다 fn, 표 밖 글에는 rest (칸 안 표는 깊이로 건너뛴다: 짧게 맞추는 정규식은 안쪽 표의 닫는 태그에서 멈춰 바깥 칸 글이 붙었다).
 *  "\<table>" 은 본문에 글자로 적힌 것이다: 표 태그로 읽으면 "\</table>" 까지의 문단이 통째로 빠졌다 */
export function outerTables(md: string, fn: (table: string) => string, rest: (text: string) => string = (text) => text): string {
  const re = /(?<!\\)<(\/?)table\b[^>]*>/gi;
  let out = '';
  let from = 0;
  let depth = 0;
  let start = -1;
  for (let m = re.exec(md); m; m = re.exec(md)) {
    if (!m[1]) { if (depth++ === 0) start = m.index; continue; }
    if (depth === 0) continue;
    if (--depth === 0) {
      out += rest(md.slice(from, start)) + fn(md.slice(start, m.index + m[0].length));
      from = m.index + m[0].length;
    }
  }
  return out + rest(md.slice(from));
}

/** 이미 푼 글을 다음 단계에 다시 넘길 때: 칸 글의 "<table>"·"<b>" 같은 글자가 태그로 읽혀 끝없이 돌거나 지워졌다 */
const entities = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** 줄마다 표시를 걷는 단계로 넘길 때: 그 단계가 표시로 읽는 글자를 모두 이스케이프로 적는다
 *  (칸 글 "# 연번"·"> 비고" 의 샵·꺾쇠가 제목·인용 표시로 지워지고, "\&"·"\*" 의 역슬래시가 빠졌다) */
const esc = (s: string) => entities(s.replace(/[\\`*_{}[\]()#+\-.!|~"'=:^$]/g, '\\$&'));
/** 바깥 표의 칸(HTML)으로 넘길 때: 거기서 이스케이프는 "\$" 뿐이다 */
const escCell = (s: string) => entities(s.replace(/\$/g, '\\$'));

/** 칸 안의 표는 한 줄 글로 (바깥 표의 칸 하나에 들어간다) */
function flattenInner(table: string): string {
  const innermost = /<table\b(?:(?!<table\b)[\s\S])*?<\/table>/i;
  let t = table;
  while ((t.match(/<table\b/gi) ?? []).length > 1) {
    const next = t.replace(innermost, (x) => escCell(htmlTable(x).replace(/[\t\n]+/g, ' ')));
    if (next === t) break;
    t = next;
  }
  return t;
}

export function markdownToPlain(md: string): string {
  const src = outerTables(md.replace(/\r\n?/g, '\n'), (t) => `\n${esc(htmlTable(flattenInner(t)))}\n`);
  const out: string[] = [];
  let fence = false;
  for (const line of src.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; continue; }
    if (fence) { out.push(line); continue; }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      if (!SEPARATOR.test(line)) out.push(cells(line).join('\t'));
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push(''); continue; }
    // 들여 쓴 칸(탭으로 이은 표 줄 포함)은 들여쓰기를 살리고, 제목·인용·목록 기호만 걷는다
    const m = /^(\s*)(.*)$/.exec(line)!;
    const body = m[2]
      .replace(/^#{1,6}\s+/, '')
      .replace(/^(>\s?)+/, '')
      .replace(/^[*+]\s+/, '- ');
    out.push(m[1] + inline(body, '\n'));
  }
  return out.join('\n').replace(/ +$/gm, '').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}
