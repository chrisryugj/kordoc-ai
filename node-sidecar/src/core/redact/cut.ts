/** 외부 AI 로 갈 수 있는 글을 글자 수로 자를 자리: 가릴 것 가운데를 자르지 않는다 (자른 뒤 가리면 반쪽은 규칙에 안 걸린다) */

import { DEFAULT_REDACT_RULES } from 'kordoc';
import { outOfNumber } from '../../../studio-plugin/whole-cut.mjs';
import { redactForCloud } from './rules.js';

export { outOfNumber };

/** 걸린 자리를 볼 앞뒤 글자 수 (주소·이름표 달린 번호 하나가 넉넉히 든다) */
const AROUND = 120;
/** 계좌·여권번호처럼 앞에 이름표가 있어야 가려지는 번호의 이름표까지 (kordoc 은 앞 40자를 본다) */
const LABEL = 60;
/** 가릴 것이 있을 수 있는 글 (숫자·@·글로 쓴 at·읽어 쓴 숫자가 없으면 규칙을 돌리지 않는다: 발췌 하나에 5ms 걸렸다) */
const MAYBE = /[\p{N}@＠]|골뱅이|\bat\b|[공영일이삼사오육칠팔구]{3}/iu;
const hitsOf = (text: string) => {
  if (!MAYBE.test(text)) return [];
  const r = redactForCloud(text, { rules: [...DEFAULT_REDACT_RULES, 'address'] });
  // 줄바꿈으로 갈린 곳을 붙였거나 폭 없는 글자를 뺐으면 자리가 다르다: 번호 덩이 판정만 쓴다
  return r.source === text ? r.hits : [];
};

/** outOfNumber + 주소처럼 빈칸과 한글로 이어진 것: 자를 자리 둘레에서 가릴 것을 찾아 그 바깥으로 */
export function outOfHit(text: string, at: number, dir: 1 | -1): number {
  const p = outOfNumber(text, at, dir);
  if (p <= 0 || p >= text.length) return p;
  const from = Math.max(0, p - AROUND);
  const h = hitsOf(text.slice(from, p + AROUND)).find((x) => from + x.index < p && p < from + x.index + x.length);
  return h ? (dir < 0 ? from + h.index : from + h.index + h.length) : p;
}

/** [start, end) 앞뒤 pad 자까지의 발췌 범위: 양 끝이 가릴 것 바깥이고, 이름표가 앞에서 잘려 안 가려질 번호가 있으면 이름표까지 넓힌다 */
export function excerptRange(text: string, start: number, end: number, pad: number): [number, number] {
  const a = outOfHit(text, Math.max(0, start - pad), -1);
  const b = outOfHit(text, Math.min(text.length, end + pad), 1);
  if (!a) return [a, b];
  const from = Math.max(0, a - AROUND);
  const inside = hitsOf(text.slice(from, b)).filter((h) => from + h.index >= a).length;
  return inside > hitsOf(text.slice(a, b)).length ? [outOfHit(text, Math.max(0, a - LABEL), -1), b] : [a, b];
}
