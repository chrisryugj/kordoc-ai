/** 글 보기에 그릴 양의 상한 (MarkdownViewer)
 *
 * react-markdown(gfm)은 주 스레드에서 한 번에 그리고, 마크다운 표는 문서 전체 칸 수의 제곱으로 느려진다
 * (실측: 한 표 1,000행×12열 3.3초, 5,000행 147초, 표 40개×100행 89초. 같은 칸 수의 HTML 표·글 문단은 거의 줄 수에 비례).
 * 엑셀·워드·발표 문서는 열면 바로 글 보기라 큰 시트 하나에 화면이 멈췄다.
 * 상한을 넘으면 앞부분만 그린다. 상한 아래 문서는 글을 그대로(같은 글자열) 돌려줘 화면이 전과 같다.
 * 상한: 실문서 982개(한글·엑셀·워드·발표) 가운데 한글 문서는 표 칸이 가장 많은 것이 3,751칸, 글은 수십만 자 */

export const VIEW_LIMITS = { cells: 4000, chars: 800_000 };

export interface Clipped {
  markdown: string;
  /** 그리지 않은 표 행 수 (마크다운 표의 구분 줄은 세지 않는다) */
  hiddenRows: number;
  cut: boolean;
}

/** 마크다운 표 구분 줄 (| --- | :---: |) */
const SEPARATOR = /^\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const HTML_CELL = /<t[dh][\s>]/g;

/** 마크다운 표 한 줄의 칸 수: 글자 그대로의 \| 는 칸 나눔이 아니다 */
function pipeCells(line: string): number {
  let pipes = 0;
  for (let i = 0; i < line.length; i++) if (line.charCodeAt(i) === 124 && line[i - 1] !== "\\") pipes++;
  return Math.max(1, pipes - 1);
}

function isTableRow(line: string): boolean {
  const t = line.trimStart();
  return t.includes("<tr") || (t.startsWith("|") && !SEPARATOR.test(t));
}

export function clipMarkdown(md: string, limits = VIEW_LIMITS): Clipped {
  if (md.length <= limits.chars && !md.includes("|") && !md.includes("<tr")) return { markdown: md, hiddenRows: 0, cut: false };
  const lines = md.split("\n");
  let cells = 0;
  let chars = 0;
  // 지금 걸친 표: 시작 줄과 그린 행 수 (마크다운 표는 머리 줄을 행으로 센다)
  let gfmStart = -1, gfmRows = 0;
  let htmlStart = -1, htmlRows = 0;
  let cutAt = -1;
  let closeHtml = false;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trimStart();
    chars += lines[i].length + 1;
    let rowCells = 0;
    if (htmlStart >= 0 || t.startsWith("<table")) {
      if (htmlStart < 0) { htmlStart = i; htmlRows = 0; }
      if (t.includes("<tr")) rowCells = Math.max(1, (t.match(HTML_CELL) ?? []).length);
    } else if (t.startsWith("|")) {
      if (gfmStart < 0) { gfmStart = i; gfmRows = 0; }
      if (!SEPARATOR.test(t)) rowCells = pipeCells(t);
    } else gfmStart = -1;
    cells += rowCells;
    if (cells > limits.cells || chars > limits.chars) {
      // 표 안에서 넘으면 그 행 앞에서 자른다. 머리만 남을 표(본문 행이 아직 없음)는 통째로 뒤로
      if (htmlStart >= 0) { cutAt = htmlRows > 0 ? i : htmlStart; closeHtml = htmlRows > 0; }
      else if (gfmStart >= 0) cutAt = gfmRows > 1 ? i : gfmStart;
      else cutAt = i;
      break;
    }
    if (rowCells) { if (htmlStart >= 0) htmlRows++; else gfmRows++; }
    if (htmlStart >= 0 && t.includes("</table>")) htmlStart = -1;
  }
  if (cutAt < 0) return { markdown: md, hiddenRows: 0, cut: false };
  let hiddenRows = 0;
  for (let i = cutAt; i < lines.length; i++) if (isTableRow(lines[i])) hiddenRows++;
  const shown = lines.slice(0, cutAt);
  if (closeHtml) shown.push("</table>");
  return { markdown: shown.join("\n"), hiddenRows, cut: true };
}
