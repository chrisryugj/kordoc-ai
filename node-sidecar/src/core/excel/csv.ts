/** CSV 읽기·쓰기 — 쓰기는 엑셀 호환(BOM UTF-8·CRLF), 읽기는 따옴표·줄바꿈 칸 처리 */

// 엑셀이 칸을 수식으로 실행하지 않게 (= + - @ 로 시작하는 칸 앞에 '). 그냥 숫자(-5, +3.2, 12%)와
// "해당 없음"으로 쓰는 줄표 한 글자(-)는 그대로 (수식이 될 수 없는데 '- 로 바뀌면 표가 지저분해진다)
export const neutral = (v: string) => (/^[=+\-@\t\r]/.test(v) && !/^[-+]?\d[\d,.]*%?$/.test(v) && !/^[-+]$/.test(v) ? `'${v}` : v);
const escapeCell = (v: string) => {
  const n = neutral(v);
  return /[",\r\n]/.test(n) ? `"${n.replace(/"/g, '""')}"` : n;
};

export function toCsv(rows: string[][]): string {
  return `﻿${rows.map((r) => r.map((c) => escapeCell(c ?? '')).join(',')).join('\r\n')}\r\n`;
}

/** CSV 구분자 고르기(쉼표·탭·세미콜론): 앞 64KB 를 구분자마다 읽어 가장 흔한 칸 수(2칸 이상)의 줄이 가장 많은 것.
 *  따옴표 안의 구분자는 세지 않는다. 같으면 쉼표 → 탭 → 세미콜론. 한 칸짜리면 쉼표 */
export function csvDelimiter(text: string): string {
  const head = text.slice(0, 65_536);
  // 잘린 끝 줄은 빼고 본다 (앞부분만 읽었을 때)
  const sample = head.length < text.length ? head.slice(0, Math.max(head.lastIndexOf('\n'), 0)) : head;
  let best = ',';
  let score = 0;
  for (const d of [',', '\t', ';']) {
    const counts = new Map<number, number>();
    for (const r of parseCsv(sample, d)) if (r.length > 1) counts.set(r.length, (counts.get(r.length) ?? 0) + 1);
    const top = [...counts.values()].reduce((m, n) => Math.max(m, n), 0);
    if (top > score) { best = d; score = top; }
  }
  return best;
}

/** RFC 4180 — 쉼표(또는 delim) 구분, 큰따옴표 칸 안의 구분자·줄바꿈·"" 허용 */
export function parseCsv(text: string, delim = ','): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}
