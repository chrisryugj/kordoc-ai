/** 칸에 인쇄된 이름표인가: 채우기가 옆 칸 이름을 값 자리로 잡아 지우는 것을 막는 판정(fill/index.ts fillPlaced) */

import { DEFAULT_REDACT_RULES } from 'kordoc';
import { redactText } from '../redact/rules.js';

/** 값으로는 적지 않는 이름표 낱말, 같은 것을 묻는 낱말끼리 한 묶음. "대표자"·"담당자" 처럼 직위 칸의 값으로도 적는 말은 넣지 않는다 */
const GROUPS = [
  '성명|이름',
  '주민등록번호|외국인등록번호|생년월일|여권번호',
  '사업자등록번호|법인등록번호|등록번호|허가번호|면허번호',
  '(?:직장|자택|휴대)?전화(?:번호)?|휴대폰(?:번호)?|연락처|팩스(?:번호)?|FAX',
  '전자우편(?:주소)?|이메일(?:주소)?|E-?mail',
  '주소|소재지|등록기준지|우편번호',
  '상호|명칭|법인명|회사명|업체명|기관명|단체명|직장명',
  '직업|직위|직급',
  '소속|부서명',
  '국적',
  '성별',
];
const WORD = `(?:${GROUPS.join('|')})`;
const compact = (t: string) => t.replace(/<\/?su[bp]>/g, '').replace(/\s+/g, '');
const NOTE = /[(（][^()（）]*[)）]/g;
const pieces = (t: string) => t.split(/[^가-힣A-Za-z0-9-]+/).filter(Boolean);
const groupOf = (word: string) => GROUPS.findIndex((g) => new RegExp(`^(?:${g})$`, 'i').test(word));

/** 칸 글이 이름표뿐인가: "주민등록번호(법인의 경우 법인등록번호)"·"직장전화 : 휴대폰 : E-mail :"·"회사명 (전화번호: )".
 *  이름표 낱말과 괄호 설명·부호를 빼면 남는 글이 없다. 값이 적힌 칸("전화: 02-123-4567"·"가온시 총무과")은 글이 남는다 */
export function isPrintedLabel(raw: string): boolean {
  const t = compact(raw).replace(NOTE, '|');
  if (!new RegExp(WORD, 'i').test(t)) return false;
  // 낱말이 붙어 다른 말이 된 것("주소지원")은 이름표가 아니다: 부호로 나눈 조각마다 낱말 하나
  return pieces(t).every((x) => groupOf(x) >= 0);
}

/** 채운 뒤 칸 글(now)에 인쇄된 이름표가 모두 남았나 ("성명 : 박누리 (서명 또는 인)" 은 남은 것) */
export const keepsLabel = (raw: string, now: string): boolean => pieces(compact(raw)).every((x) => compact(now).includes(x));

/** "성명 :      (서명 또는 인)" 칸에 다른 것을 묻는 이름("직위")의 값이 들어가나. 이름표는 남지만 직위가 성명으로 적힌다.
 *  신고인·신청인처럼 사람을 부르는 이름은 낱말 목록에 없어 그대로 넣는다. "연락처" → "전화번호 :" 처럼 같은 묶음도 그대로 */
export function asksOther(name: string, raw: string): boolean {
  const head = new RegExp(`^(${WORD})(?:[(（][^()（）]*[)）])?[:：]`, 'i').exec(compact(raw))?.[1];
  const mine = groupOf(compact(name).replace(NOTE, '').replace(/[:：]$/, ''));
  return !!head && mine >= 0 && groupOf(head) !== mine;
}

/** 성씨 꼴 세 글자 이름. 성씨로 시작하는 이름표("신청인"·"주소지"·"연락처")는 끝 글자로 뺀다 */
const PERSON = /^[김이박최정강조윤장임한오서신권황안송류유전홍고문양손배백허남심노하곽성차주우구민진나지엄채원천방공현함변염여추도소석선설마길연위표명기반라왕금옥육맹제모탁국어은편용][가-힣][가-힣]$/;
/** 칸에 사람 값이 적혀 있나: 연락처·주소처럼 개인정보로 보이는 글이나 "성명" 칸의 이름 (빈 양식에는 없다) */
export const holdsPerson = (label: string, value: string): boolean => redactText(value, { rules: [...DEFAULT_REDACT_RULES, 'address'] }).hits.length > 0
  || (/성명|이름/.test(compact(label)) && PERSON.test(compact(value)) && !/[인자처지명별]$/.test(compact(value)));
