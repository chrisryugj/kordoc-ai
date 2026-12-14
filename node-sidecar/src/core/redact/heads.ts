/** 표의 열 머리: 줄을 위에서부터 넣으면 칸마다 그 열 위쪽의 머리 글을 낸다 (마크다운 표·HTML 표·JSON 칸 배열이 같은 기준)
 *
 * 종전엔 표 첫 줄만 머리로 보아, 맨 윗줄이 제목이거나(실문서 엑셀 58개 가운데 52개에 이런 표가 있다) 머리가 두 줄이면 전화·카드·주민 열을
 * 몰라 그대로 나갔다. 첫 줄 머리는 종전대로 두고 둘만 더한다:
 *  - 글이 든 칸이 둘 이상이고 값이 없는 첫 줄이 열 머리다 (그 위는 제목 줄)
 *  - 그 아래에서는 번호 종류나 세는 말로 끝나는 짧은 칸("계좌번호"·"건수")만 그 열의 머리를 바꾼다: 두 줄 머리의 아랫줄
 */

/** 값이 든 칸: 다섯 자리 넘는 숫자 묶음이나 전자우편 */
const VALUE = /\d[\d\s.-]{3,}\d|@/;
const LABEL = /(?:주민(?:등록)?번호|주민등록|(?:전화|휴대폰|핸드폰|팩스)(?:번호)?|연락처|카드(?:번호)?|차(?:량)?(?:등록)?번호|계좌(?:번호)?|여권번호|사업자(?:등록)?번호|법인(?:등록)?번호|건수|횟수|요금|금액|비용|시간|수량)$/;
const isLabel = (t: string) => t.length <= 20 && !VALUE.test(t) && t.replace(/\s+/g, '').split(/[()[\]/·,]+/).some((p) => LABEL.test(p));

/** 표의 맨 위 줄들(나눔 줄 빼고) 가운데 머리인 줄 수: 제목 줄과 열 머리 줄, 그 아래 번호 종류 이름이 든 줄(두 줄 머리) */
export function headCount(rows: ReadonlyArray<readonly string[]>): number {
  let n = 0;
  for (let started = false; n < rows.length; n++) {
    const row = rows[n].map((c) => c.trim());
    if (row.some((t) => VALUE.test(t)) || (started && !row.some(isLabel))) break;
    started ||= new Set(row.filter(Boolean)).size > 1;
  }
  return Math.max(1, n);
}

export interface HeadCell { col: number; span: number; text: string }

/** 줄을 차례로 넣으면 칸마다 머리 글 (없으면 빈 글) */
export function headTracker(): (row: readonly HeadCell[]) => string[] {
  const heads: string[] = [];
  let first = true;
  let started = false;
  return (row) => {
    const out = row.map((c) => heads[c.col] ?? '');
    const texts = row.map((c) => c.text.replace(/<[^>]*>/g, ' ').trim());
    const heading = !started && !texts.some((t) => VALUE.test(t)) && new Set(texts.filter(Boolean)).size > 1;
    for (const [i, c] of row.entries()) {
      if (first || heading || (started && isLabel(texts[i]))) for (let k = 0; k < c.span; k++) heads[c.col + k] = c.text;
    }
    first = false;
    if (heading) started = true;
    return out;
  };
}
