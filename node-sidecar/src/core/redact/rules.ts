/** 가리기 규칙 — kordoc 규칙 + kordoc 주소 규칙이 놓치는 주소 꼴
 *
 * kordoc 주소 규칙은 "가온시 시청로 12 (중앙동)" 은 잡지만 "가온시 한빛로 123, 101동 1004호"·"가온시 중앙동 123-4" 같은
 * 도로명·지번 + 동·호 꼴을 놓친다. 시·군·구 이름 뒤에 오는 도로명(…로·…길 + 건물번호)·지번(…동·읍·면·리·가 + 번지)과
 * 뒤따르는 동·호·괄호 참고항목을 더 찾는다. kordoc 처럼 시·도·시·군·구 이름은 남기고 그 뒤를 같은 길이로 가린다.
 * redactText·redactMarkdown 과 같은 모양으로 돌려줘 부르는 곳은 이름만 바꿔 쓴다.
 */

import { redactMarkdown as kordocMarkdown, redactText as kordocText, type RedactHit, type RedactRule } from 'kordoc';

interface Opts { rules?: readonly RedactRule[]; maskChar?: string }

// 평범한 행정 문장을 주소로 잡지 않게 좁힌다. 넓게 잡으면 "2026년도 추가 3명"·"광진구 평가 2회"·"필요시 추가로 10일" 같은 글의
// 낱말과 숫자가 가려져, 외부 AI 로 보내는 글과 가린 사본의 뜻이 달라진다 (그런데도 결과는 정상처럼 보인다):
//  - 맨 앞 행정구역 이름은 앞이 글자·숫자가 아니고 두 글자 이상 (…년도·…명도 같은 꼴을 뺀다). 둘째부터는 한 글자도(중구·동구)
//  - 번지 뒤에 세는 말(명·건·회·일·만…)이 오면 주소가 아니다
//  - 도로명 꼴은 "…으로 N"(조사)과 흔한 부사(추가로·별도로…)를 뺀다
//  - 지번 꼴은 번지가 분명할 때만: "-숫자"·"번지"가 붙었거나 뒤에 동·호가 따라올 때
const FIRST = '(?<![가-힣0-9])[가-힣]{2,5}(?:특별자치시|특별자치도|특별시|광역시|도|시|군|구)';
const NEXT = '[가-힣]{1,5}(?:시|군|구)';
const COUNTED = '(?!\\d)(?!\\s*(?:명|건|개|회|일|년|월|주|시간|분|초|%|퍼센트|위|차|단계|억|만|천|백|원|배|점|세|살|장|쪽|매|권|부|대|곳|종|가지|차례|번째|평|톤))';
const NOT_ADVERB = '(?!(?:추가|별도|실제|대체|임의|강제|수시|자체|일부|전부|일괄|개별|각자|단계|순서|차례|기준|평균|최대|최소|합계|총계|서면|우편|구두|전화|직접|별지|그대|스스|절대|상대|대대적으|새|따|주|바)로\\s*\\d)';
const ROAD = `${NOT_ADVERB}[가-힣0-9]{2,15}(?<!으)(?:로|길)(?:\\s*\\d{1,4}번?길)?\\s*\\d{1,5}(?:-\\d{1,5})?${COUNTED}`;
const UNIT_HO = '(?:\\s*,?\\s*(?:[가-힣A-Za-z0-9]{1,15}\\s+)?\\d{1,4}동|\\s*\\d{1,5}호)';
const LOT = `[가-힣0-9]{1,10}(?:동|읍|면|리|가)\\s*\\d{1,5}(?:-\\d{1,5}(?:번지)?(?!\\d)|번지|(?!\\d)(?=${UNIT_HO}))`;
const DETAIL = '(?:\\s*,?\\s*(?:[가-힣A-Za-z0-9]{1,15}\\s+)?\\d{1,4}동)?(?:\\s*\\d{1,5}호)?(?:\\s*\\([가-힣0-9,·\\s]{1,20}\\))?';
const ADDRESS = new RegExp(`(${FIRST}\\s+(?:${NEXT}\\s+){0,2})((?:${ROAD}|${LOT})${DETAIL})`, 'g');

/** 띄어쓰기·쉼표·괄호는 두고 나머지를 가림 글자로 (kordoc 주소 가림과 같은 모양) */
const maskOf = (s: string, maskChar: string) => s.replace(/[^\s,()]/g, maskChar);

/** kordoc 이 놓친 주소 (도로명·지번 + 동·호). 시·군·구 이름 뒤부터 */
export function extraAddressHits(text: string, maskChar = '●'): RedactHit[] {
  const out: RedactHit[] = [];
  for (const m of text.matchAll(ADDRESS)) {
    const index = m.index! + m[1].length;
    out.push({ rule: 'address', index, length: m[2].length, masked: maskOf(m[2], maskChar) });
  }
  return out;
}

/** more 에서 base 와 겹치지 않는 것만. base 를 자리 순으로 두고 앞에서부터 가장 먼 끝을 기억해 이분 찾기
 *  (more 마다 base 를 다 대 보면 명부 1만 줄(3만 곳)에서 4초 가까이 걸려 엔진 감시에 닿을 수 있었다) */
function notOverlapping(more: RedactHit[], base: RedactHit[]): RedactHit[] {
  if (!base.length || !more.length) return more;
  const sorted = [...base].sort((a, b) => a.index - b.index);
  const maxEnd: number[] = [];
  let far = -Infinity;
  for (const b of sorted) { far = Math.max(far, b.index + b.length); maxEnd.push(far); }
  return more.filter((h) => {
    const end = h.index + h.length;
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid].index < end) lo = mid + 1; else hi = mid; }
    return lo === 0 || maxEnd[lo - 1] <= h.index;
  });
}

/** 가린 글을 한 번에 이어 붙인다 (자리마다 글 전체를 다시 만들면 3만 곳에서 몇 초). 겹친 자리는 앞 것이 가린 뒤만 더한다 */
export function applyHits(text: string, hits: RedactHit[]): string {
  const parts: string[] = [];
  let i = 0;
  for (const h of [...hits].sort((a, b) => a.index - b.index)) {
    const end = h.index + h.length;
    if (end <= i) continue;
    if (h.index < i) parts.push(h.masked.slice(i - h.index));
    else parts.push(text.slice(i, h.index), h.masked);
    i = end;
  }
  parts.push(text.slice(i));
  return parts.join('');
}

function withAddress(text: string, base: { text: string; hits: RedactHit[] }, opts: Opts) {
  if (!(opts.rules ?? []).includes('address')) return base;
  const more = notOverlapping(extraAddressHits(text, opts.maskChar || '●'), base.hits);
  if (!more.length) return base;
  return { ...base, text: applyHits(base.text, more), hits: [...base.hits, ...more].sort((a, b) => a.index - b.index) };
}

export function redactText(text: string, opts: Opts = {}): ReturnType<typeof kordocText> {
  return withAddress(text, kordocText(text, opts), opts) as ReturnType<typeof kordocText>;
}

export function redactMarkdown(markdown: string, opts: Opts = {}): ReturnType<typeof kordocMarkdown> {
  return withAddress(markdown, kordocMarkdown(markdown, opts), opts) as ReturnType<typeof kordocMarkdown>;
}

/** 글자 읽기(OCR)는 기호 앞뒤를 띄워 읽곤 한다 ("hong @ gaon.example"·"900101 - 1234567"). 그대로 두면 전자우편·번호 규칙이
 *  걸리지 않아 스캔본·양식 칸의 개인정보가 "0곳"으로 나간다 → @ 앞뒤, 숫자 사이 줄표 앞뒤의 띄어쓰기를 뺀 글. at[i] 는 읽은 글에서의 자리 */
export function tighten(text: string, lines = false): { text: string; at: number[] } {
  // lines: 줄바꿈도 붙인다. 좁은 표 칸에서는 번호가 줄표 자리에서 줄이 바뀐다("010-1234-" / "5678") → 그대로 두면 그 번호만 가려지지 않는다
  const gap = (c: string | undefined) => c === ' ' || c === '\t' || (lines && (c === '\n' || c === '\r'));
  let out = '';
  const at: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (gap(text[i])) {
      let j = i;
      while (gap(text[j])) j++;
      const prev = out.at(-1) ?? '';
      const next = text[j] ?? '';
      // 줄을 넘어 붙일 때, 다음 줄이 "- 숫자+세는 말"이면 목록 항목이다 ("총 인원 900101" / "- 1234567명 참석" 을 주민번호로 잇지 않는다).
      // 세는 말이 없으면 번호가 줄표 앞에서 줄이 바뀐 것일 수 있어 잇는다 ("900101" / "- 1234567", "010-1234" / "- 5678")
      const listItem = lines && next === '-' && /[\n\r]/.test(text.slice(i, j))
        && /^-\s+\d[\d,]*\s*(?:명|건|개|회|원|부|매|쪽|일|시간|분|%|퍼센트|위|차|곳|대|권)/.test(text.slice(j, j + 40));
      const joins = listItem ? false : prev === '@' || next === '@'
        || (next === '-' && /\d/.test(prev))
        || (prev === '-' && /\d/.test(next) && /\d/.test(out.at(-2) ?? ''));
      if (joins) { i = j - 1; continue; }
    }
    out += text[i];
    at.push(i);
  }
  return { text: out, at };
}

/** 문서 글(마크다운)에서 줄이 바뀌어 끊긴 번호·전자우편을 붙인 글 — 표 칸의 줄바꿈(<br>)과 기호 앞뒤 띄어쓰기·줄바꿈.
 *  표 줄 자체는 건드리지 않는다(칸 사이 | 는 그대로) */
export function joinBroken(markdown: string): string {
  return tighten(markdown.replace(/(?<=[\d@-])\s*<br\s*\/?>\s*(?=[\d@-])/gi, '\n'), true).text;
}

/** 글자 읽기로 얻은 글에서 걸린 곳 수 — 읽은 그대로와 끊긴 곳을 붙인 글 가운데 많은 쪽 */
export function countRead(markdown: string, rules: readonly RedactRule[], keep: (s: string) => boolean): number {
  const count = (s: string) => redactMarkdown(s, { rules }).hits.filter((h) => !keep(s.slice(h.index, h.index + h.length))).length;
  const joined = joinBroken(markdown);
  return joined === markdown ? count(markdown) : Math.max(count(markdown), count(joined));
}

/** 표 줄의 칸을 이어 본 글에서만 걸리는 곳: 칸에 나눠 적은 주민번호·전화번호(| 900101 | - | 1234567 |). kordoc 은 칸마다 보아 못 잡는다.
 *  index·length 는 마크다운 자리, masked 는 칸 사이 | 와 빈칸은 그대로 두고 번호 글자만 가린 모양(같은 길이) */
export function splitCellHits(markdown: string, opts: Opts = {}): RedactHit[] {
  const maskChar = opts.maskChar || '●';
  const out: RedactHit[] = [];
  let start = 0;
  for (const line of markdown.split('\n')) {
    const at0 = start;
    start += line.length + 1;
    if (!/^\s*\|.*\|\s*$/.test(line) || /^\s*\|[\s:|-]+\|\s*$/.test(line)) continue;
    // 칸 경계 | 와 둘레 빈칸을 빈칸 하나로 접은 글 ("010 1234 5678"). pos 는 접은 글 → 줄 안 자리
    let flat = '';
    const pos: number[] = [];
    for (let i = 0; i < line.length; i++) {
      const gap = line[i] === '|' || line[i] === ' ' || line[i] === '\t';
      if (gap && flat.endsWith(' ')) continue;
      flat += gap ? ' ' : line[i];
      pos.push(i);
    }
    const tight = tighten(flat);
    const at = (k: number) => pos[tight.at[k]];
    // 주민번호·전화번호만: 통계 표의 "-"(빈 값) 칸을 이어 보면 숫자 칸이 계좌번호 꼴(110-3456-7890)이 되어 가려졌다
    for (const h of redactText(tight.text, { ...opts, maskChar }).hits.filter((x) => x.rule === 'rrn' || x.rule === 'phone')) {
      const from = at(h.index);
      const to = at(h.index + h.length - 1) + 1;
      if (!line.slice(from, to).includes('|')) continue; // 한 칸 안이면 보통 가리기가 이미 본다
      const chars = line.slice(from, to).split('');
      for (let k = 0; k < h.length; k++) if (h.masked[k] !== tight.text[h.index + k]) chars[at(h.index + k) - from] = maskChar;
      out.push({ rule: h.rule, index: at0 + from, length: to - from, masked: chars.join('') });
    }
  }
  return out;
}

/** redactMarkdown + 칸에 나눠 적은 번호 (워드·엑셀 가린 사본, 결재 전 점검) */
export function redactMarkdownCells(markdown: string, opts: Opts = {}): ReturnType<typeof kordocMarkdown> {
  const base = redactMarkdown(markdown, opts);
  const more = notOverlapping(splitCellHits(markdown, opts), base.hits);
  if (!more.length) return base;
  return { ...base, text: applyHits(base.text, more), hits: [...base.hits, ...more].sort((a, b) => a.index - b.index) };
}

/** JSON 글자 배열(편집기 AI 의 표 읽기 결과 ["800101","-","1234560"])을 한 표 줄처럼 이어 보아 칸에 나눠 적은 번호.
 *  splitCellHits 와 같은 모양(index·length 는 text 자리, masked 는 번호 글자만 가림). 이스케이프가 든 칸은 자리를 맞출 수 없어 건너뛴다 */
export function jsonRowHits(text: string, opts: Opts = {}): RedactHit[] {
  const out: RedactHit[] = [];
  for (const arr of text.matchAll(/\[\s*"[^"\\\n]*"(?:\s*,\s*"[^"\\\n]*")+\s*\]/g)) {
    // 가짜 표 줄 "| a | b |" 와 그 글자마다의 text 자리 (칸 경계는 -1)
    let line = '|';
    const map: number[] = [-1];
    for (const cell of arr[0].matchAll(/"([^"]*)"/g)) {
      const at = arr.index! + cell.index! + 1;
      line += ' '; map.push(-1);
      for (let k = 0; k < cell[1].length; k++) { line += cell[1][k]; map.push(at + k); }
      line += ' |'; map.push(-1, -1);
    }
    for (const h of splitCellHits(line, opts)) {
      const idx: number[] = [];
      for (let k = h.index; k < h.index + h.length; k++) if (map[k] >= 0 && h.masked[k - h.index] !== line[k]) idx.push(map[k]);
      if (!idx.length) continue;
      const from = idx[0], to = idx[idx.length - 1] + 1;
      const chars = text.slice(from, to).split('');
      for (const i of idx) chars[i - from] = opts.maskChar || '●';
      out.push({ rule: h.rule, index: from, length: to - from, masked: chars.join('') });
    }
  }
  return out;
}

/** 외부 AI 로 보낼 글 가리기 — 문서 가리기·결재 전 점검과 같은 범위: 칸에 나눠 적은 번호(마크다운 표·JSON 칸 배열)와
 *  칸 안 줄바꿈(<br>, JSON 의 \n)으로 끊긴 번호까지. 끊긴 곳은 붙인 글로 보낸다(되돌리기 대응표도 같은 글로 만든다) */
export function redactForCloud(text: string, opts: Opts = {}): ReturnType<typeof kordocMarkdown> & { source: string } {
  // 강제 줄바꿈(hp:lineBreak)은 문서 읽기에서 실제 줄바꿈으로 온다: "900101-⏎1234568" 이 원문 그대로 나갔다.
  // 줄표가 붙은 쪽("숫자-⏎숫자"·"숫자⏎-숫자")과 @ 앞뒤만 붙인다 (목록 줄 "- 항목" 을 앞 줄에 붙이지 않게)
  const source = text.replace(/(?<=[\d@-])\s*<br\s*\/?>\s*(?=[\d@-])/gi, '').replace(/(?<=[\d@-])\\n(?=[\d@-])/g, '')
    .replace(/(?<=\d-)\r?\n(?=\d)|(?<=\d)\r?\n(?=-\d)|(?<=@)\r?\n|\r?\n(?=@)/g, '');
  const base = redactMarkdownCells(source, opts);
  const more = notOverlapping(jsonRowHits(source, opts), base.hits);
  if (!more.length) return { ...base, source };
  return { ...base, text: applyHits(base.text, more), hits: [...base.hits, ...more].sort((a, b) => a.index - b.index), source };
}

/** kordoc 주소 규칙이 못 잡는 주소만 (같은 글에서 kordoc 이 잡은 곳과 겹치면 뺀다) */
export function missedAddressHits(text: string, maskChar = '●'): RedactHit[] {
  const base = kordocMarkdown(text, { rules: ['address'], maskChar }).hits;
  return notOverlapping(extraAddressHits(text, maskChar), base);
}
