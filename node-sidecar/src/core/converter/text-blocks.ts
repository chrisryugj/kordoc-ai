/** 글 파일(.txt·.md)을 구조 자료·웹 페이지로 낼 때 쓰는 글 다듬기. 의존 없는 순수 함수 */

import type { IRBlock } from 'kordoc';

/** 글자 파일(.txt)을 줄 모양 그대로 마크다운으로: 줄마다 줄바꿈, 앞 빈칸은 그대로, 마크다운 표지(*·#·1) 등)는 글자로.
 *  그대로 넘기면 한 줄에 한 사람씩 적은 명단이 한 문단으로 붙고 "* " 줄은 글머리표가 됐다 */
export function plainTextMarkdown(text: string): string {
  return text.replace(/\r\n?/g, '\n').split('\n')
    // & 는 엔티티로(&amp; 가 &로 보였다), = 도 글자로("====" 밑줄이 제목이 됐다), 앞 탭도 빈칸으로(코드 블록이 됐다)
    .map((line) => line.replace(/&/g, '&amp;').replace(/([\\`*_{}[\]()#+\-.!|<>~=])/g, '\\$1').replace(/^[ \t]+/, (s) => '\u00a0'.repeat(s.replace(/\t/g, '    ').length)))
    .join('  \n');
}

const para = (text: string): IRBlock => ({ type: 'paragraph', text });
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const rowCells = (line: string) => line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));

/** 글 파일 → 블록 (엔진은 글 파일에 블록을 주지 않아 구조 자료(JSON)에 본문이 하나도 없었다). 글은 원문 그대로 둔다.
 *  txt: 빈 줄을 뺀 줄마다 한 문단. md: 제목(#)·표·코드 묶음·목록 줄을 나누고 나머지는 빈 줄까지 한 문단 */
export function textBlocks(text: string, markdown: boolean): IRBlock[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  if (!markdown) return lines.filter((l) => l.trim()).map((l) => para(l.trimEnd()));
  const out: IRBlock[] = [];
  let open: string[] = [];
  const close = () => { if (open.length) out.push(para(open.join('\n'))); open = []; };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trimEnd();
    // 한 줄 안에서 열고 닫은 ```…``` 는 묶음이 아니다(그 글이 빠지고 뒤 문서가 통째로 코드가 됐다)
    const [, fence, info = ''] = /^\s*(`{3,}(?!.*`)|~{3,})(.*)$/.exec(line) ?? [];
    if (fence) {
      close();
      // 여는 줄에 언어 이름(json) 말고 글을 적었으면 그 글도 싣는다
      const code: string[] = /\s|[^\x00-\x7f]/.test(info.trim()) ? [info.trim()] : [];
      // 같은 부호로 같은 길이 이상인 줄이 닫는다 (안 닫혔으면 끝까지)
      while (++i < lines.length && !(lines[i].trim().startsWith(fence) && /^([`~])\1*$/.test(lines[i].trim()))) code.push(lines[i]);
      if (code.some((l) => l.trim())) out.push(para(code.join('\n')));
      continue;
    }
    // 빈칸 묶음은 한 번만 훑는다: 빈칸 10만 개가 이어진 줄 셋에 엔진이 47초 멈췄다
    const head = /^ {0,3}(#{1,6})\s+(\S.*)$/.exec(line);
    if (head) { close(); out.push({ type: 'heading', level: head[1].length, text: head[2].replace(/(?<!\s)\s+#+$/, '') }); continue; }
    if (line.includes('|') && TABLE_RULE.test((lines[i + 1] ?? '').replace(/\s+/g, ' ')) && rowCells(line).length === rowCells(lines[i + 1]).length) {
      close();
      const rows = [rowCells(line)];
      for (i += 2; i < lines.length && lines[i].trim() && lines[i].includes('|'); i++) rows.push(rowCells(lines[i]));
      i--;
      // 머리 줄보다 칸이 많은 줄도 글을 버리지 않는다
      const cols = rows.reduce((m, r) => Math.max(m, r.length), 0);
      const cells = rows.map((r) => Array.from({ length: cols }, (_, k) => ({ text: r[k] ?? '', colSpan: 1, rowSpan: 1 })));
      out.push({ type: 'table', table: { rows: rows.length, cols, cells, hasHeader: true } });
      continue;
    }
    if (!line.trim()) { close(); continue; }
    if (/^\s*(?:[-*+]|\d+[.)])\s/.test(line)) close();
    open.push(line);
  }
  close();
  return out;
}
