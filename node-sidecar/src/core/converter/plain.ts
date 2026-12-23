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
const LINK = new RegExp(`\\[(?!\\s*\\d+(?:\\s*,\\s*\\d+)*\\s*\\])([^\\]]*)\\]\\((?:<[^>]*>|(?:https?:|mailto:|tel:|file:|#|\\/|\\.{1,2}\\/|www\\.)[^)\\s]*|${URL_CHARS}*[./]${URL_CHARS}*)(?:\\s+"[^"]*")?\\)`, 'g');

/** 줄 안 표시: 그림·링크·굵게·취소선·코드·태그·이스케이프 */
// 이스케이프한 글자(\< \* \_)는 먼저 사용자 영역 글자로 바꿔 둔다: 표시를 걷은 뒤에 풀면 "\<Enter>" 가 태그로 지워져 "\" 만 남았다
// kordoc 4.26.5~ 는 원문 글자 "&lt;"·"&amp;"·"&copy;" 의 & 를 "\&" 로 낸다(문단·GFM 표). 안 풀면 "\<태그\>"·"\&copy;" 가 됐다.
// HTML 표 칸은 엔티티로만 적으므로(원문 "&lt;" 는 "&amp;lt;") 거기서는 "\&" 가 원문의 역슬래시다
const ESCAPED = /\\([\\`*_{}[\]()#+\-.!|~<>"'=:^&])/g;
const ESCAPED_HTML = /\\([\\`*_{}[\]()#+\-.!|~<>"'=:^])/g;
const hide = (s: string, html: boolean) => s.replace(html ? ESCAPED_HTML : ESCAPED, (_m, c: string) => String.fromCharCode(0xe000 + c.charCodeAt(0)));
const unhide = (s: string) => s.replace(/[-]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xe000));

function inline(s: string, br: string, html = false): string {
  // 그 영역 글자가 원래 든 글(기호 글꼴)은 감추기를 쓰지 않고 예전처럼 끝에서 이스케이프를 푼다 (감추면 원래 글자가 바뀐다)
  if (/[-]/.test(s)) return strip(s, br, html).replace(html ? ESCAPED_HTML : ESCAPED, '$1');
  return unhide(strip(hide(s, html), br, html));
}

function strip(s: string, br: string, html: boolean): string {
  return s
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(LINK, '$1')
    .replace(/<br\s*\/?>/gi, br)
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '$1')
    // __굵게__ 는 낱말 밖에서만: "report__final__v2" 가 "reportfinalv2" 가 됐다
    .replace(/(?<![\p{L}\p{N}])__(?=\S)([\s\S]*?\S)__(?![\p{L}\p{N}])/gu, '$1')
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    // 문단·GFM 표의 "\&lt;" 는 엔티티가 아니라 원문 글자다 (위 ESCAPED 가 푼다)
    .replace(html ? /&(amp|lt|gt|quot|#39|nbsp);/g : /(?<!\\)&(amp|lt|gt|quot|#39|nbsp);/g, (m) => ENTITIES[m] ?? m);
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

/** 맨 바깥 표마다 fn (칸 안 표는 깊이로 건너뛴다: 짧게 맞추는 정규식은 안쪽 표의 닫는 태그에서 멈춰 바깥 칸 글이 붙었다) */
function outerTables(md: string, fn: (table: string) => string): string {
  const re = /<(\/?)table\b[^>]*>/gi;
  let out = '';
  let from = 0;
  let depth = 0;
  let start = -1;
  for (let m = re.exec(md); m; m = re.exec(md)) {
    if (!m[1]) { if (depth++ === 0) start = m.index; continue; }
    if (depth === 0) continue;
    if (--depth === 0) {
      out += md.slice(from, start) + fn(md.slice(start, m.index + m[0].length));
      from = m.index + m[0].length;
    }
  }
  return out + md.slice(from);
}

/** 이미 푼 글을 다음 단계(표 태그 찾기·줄마다 표시 걷기)에 다시 넘길 때: 칸 글의 "<table>"·"<b>" 같은 글자가 태그로 읽혀
 *  끝없이 돌거나 지워졌다. 역슬래시도 겹쳐 적는다: 다음 단계가 칸 글의 "\\&"·"\\*" 를 이스케이프로 읽어 역슬래시를 지운다 */
const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** 칸 안의 표는 한 줄 글로 (바깥 표의 칸 하나에 들어간다) */
function flattenInner(table: string): string {
  const innermost = /<table\b(?:(?!<table\b)[\s\S])*?<\/table>/i;
  let t = table;
  while ((t.match(/<table\b/gi) ?? []).length > 1) {
    const next = t.replace(innermost, (x) => esc(htmlTable(x).replace(/[\t\n]+/g, ' ')));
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
