/** 표의 열 머리: 줄을 위에서부터 넣으면 칸마다 그 열 위쪽의 머리 글을 낸다 (마크다운 표·HTML 표·JSON 칸 배열이 같은 기준)
 *
 * 종전엔 표 첫 줄만 머리로 보아, 맨 윗줄이 제목이거나(실문서 엑셀 58개 가운데 52개에 이런 표가 있다) 머리가 두 줄이면 전화·카드·주민 열을
 * 몰라 그대로 나갔다. 첫 줄 머리는 종전대로 두고 둘만 더한다:
 *  - 글이 든 칸이 둘 이상이고 값이 없는 첫 줄이 열 머리다 (그 위는 제목 줄). 이미 찾은 전화·카드 열 이름은 덮지 않는다: 머리에 날짜가 있으면
 *    첫 줄을 머리로 안 보아, 전화가 "없음" 인 사람 줄이 "연락처" 를 덮고 그 아래 번호가 다 나갔다
 *  - 열 이름 칸: 값이 처음 나오기 전 줄이면 번호 종류가 든 짧은 칸("연락처 1")도, 그 뒤로는 번호 종류로 끝나는 칸만 그 열의 머리를 바꾼다
 *    (두 줄 머리의 아랫줄). 세는 말("건수")은 여러 열을 합친 머리("전화 상담") 아래에서만: 소계 줄의 "건수" 가 "연락처" 를 덮지 않게
 */

/** 값이 든 칸: 다섯 자리 넘는 숫자 묶음이나 전자우편. 날짜는 머리 칸에도 적힌다("2026. 12. 14. 출석") */
const VALUE = /\d[\d\s.-]{3,}\d|@/;
const DATE = /(?<!\d)(?:19|20)\d\d\s?[.-]\s?\d{1,2}(?:\s?[.-]\s?\d{1,2})?(?![\d-])/g;
const hasValue = (t: string) => VALUE.test(t.replace(DATE, ''));
const KIND = /전화|연락처|휴대폰|핸드폰|팩스|카드|주민|차량|차번/;
const LABEL = /(?:주민(?:등록)?번호|주민등록|(?:전화|휴대폰|핸드폰|팩스)(?:번호)?|연락처|카드(?:번호)?|차(?:량)?(?:등록)?번호|계좌(?:번호)?|여권번호|사업자(?:등록)?번호|법인(?:등록)?번호)$/;
const COUNT = /(?:건수|횟수|요금|금액|비용|시간|수량)$/;
const isKind = (t = '') => KIND.test(t.replace(/\s+/g, ''));
/** 열 이름 칸인가. body: 값이 든 줄이 이미 나왔다 */
const isLabel = (t: string, body = false) => t.length <= 20 && !hasValue(t)
  && ((!body && isKind(t)) || t.replace(/\s+/g, '').split(/[()[\]/·,]+/).some((p) => LABEL.test(p)));

/** 표의 맨 위 줄들(나눔 줄 빼고) 가운데 머리인 줄 수: 제목 줄과 열 머리 줄, 그 아래 번호 종류 이름이 든 줄(두 줄 머리) */
export function headCount(rows: ReadonlyArray<readonly string[]>): number {
  let n = 0;
  for (let started = false; n < rows.length; n++) {
    const row = rows[n].map((c) => c.trim());
    if (row.some(hasValue) || (started && !row.some((t) => isLabel(t)))) break;
    started ||= new Set(row.filter(Boolean)).size > 1;
  }
  return Math.max(1, n);
}

export interface HeadCell { col: number; span: number; text: string }

/** 줄을 차례로 넣으면 칸마다 머리 글 (없으면 빈 글) */
export function headTracker(): (row: readonly HeadCell[]) => string[] {
  const heads: string[] = [];
  /** 여러 열을 합친 칸에서 온 머리, 그 가운데 제목 줄(그 칸뿐인 줄)에서 온 것 (열 머리 줄이 덮어도 된다) */
  const wide: boolean[] = [];
  const title: boolean[] = [];
  let first = true;
  let started = false;
  let body = false;
  return (row) => {
    const out = row.map((c) => heads[c.col] ?? '');
    const texts = row.map((c) => c.text.replace(/<[^>]*>/g, ' ').trim());
    body ||= texts.some(hasValue);
    const many = new Set(texts.filter(Boolean)).size > 1;
    const heading = !started && many && !texts.some(hasValue);
    for (const [i, c] of row.entries()) {
      const label = isLabel(texts[i], body);
      for (let k = c.col; k < c.col + c.span; k++) {
        if (!first && !label && !(heading && (title[k] || !isKind(heads[k]))) && !(wide[k] && !body && COUNT.test(texts[i]))) continue;
        heads[k] = c.text;
        wide[k] = c.span > 1;
        title[k] = !many && c.span > 1;
      }
    }
    first = false;
    if (heading) started = true;
    return out;
  };
}
