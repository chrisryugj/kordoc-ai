/** 한 문서에서 같은 말을 띄어 쓴 곳과 붙여 쓴 곳이 섞인 것 ("시범 사업"·"시범사업"). 둘 다 맞는 표기일 수 있어 고칠 값은 주지 않고 알리기만 한다 */

import type { LintFinding } from '../../types/rpc-contract.js';
import { contextOf } from './lint.js';

/** 낱말 끝의 조사와 "하다·되다" 꼴: 떼고도 세고 떼지 않고도 센다 ("사업을"·"사업") */
const TAIL = /(?:으로서|으로써|에서는|으로는|에게|에서|으로|까지|부터|이나|하고자|하고|하여|하는|하며|하기|되는|된|한|할|함|의|을|를|이|가|은|는|에|와|과|도|로)$/;
/** 두 꼴이 저마다 이만큼은 나와야 알린다: 한 번뿐인 것은 표 칸·제목에서 줄여 쓴 것이 많다 */
const MIN = 2;
const MAX = 5;

interface Seen { n: number; at: number; len: number }

/** 낱말(떼지 않은 꼴과 조사를 뗀 꼴) */
const forms = (w: string): string[] => [...new Set([w, w.replace(TAIL, '')])];

export function spacingFindings(text: string): LintFinding[] {
  const joined = new Map<string, Seen>();
  const spaced = new Map<string, Seen>();
  const add = (map: Map<string, Seen>, key: string, at: number, len: number): void => {
    const s = map.get(key);
    if (s) s.n++;
    else map.set(key, { n: 1, at, len });
  };
  // 한글 낱말만. 둘 사이가 빈칸 하나일 때만 이어 본다 (줄·칸·문장부호를 넘지 않는다)
  let prev: { w: string; at: number; end: number } | undefined;
  for (const m of text.matchAll(/(?<![가-힣A-Za-z0-9])[가-힣]{2,}(?![가-힣A-Za-z0-9])/g)) {
    const w = m[0];
    const at = m.index;
    for (const f of forms(w)) if (f.length >= 4) add(joined, f, at, w.length);
    if (prev && at === prev.end + 1 && text[prev.end] === ' ') {
      for (const f of forms(w)) if (f.length >= 2) add(spaced, `${prev.w} ${f}`, prev.at, at + w.length - prev.at);
    }
    prev = { w, at, end: at + w.length };
  }
  const mixed = [...spaced]
    .map(([key, s]) => ({ key, s, j: joined.get(key.replace(' ', '')) }))
    .filter((x): x is { key: string; s: Seen; j: Seen } => !!x.j && x.s.n >= MIN && x.j.n >= MIN)
    .sort((a, b) => a.key.length - b.key.length);
  // "기후 변화"를 알렸으면 "기후 변화에"는 같은 것이다
  const kept = mixed.filter((x, i) => !mixed.slice(0, i).some((y) => x.key.startsWith(y.key)));
  kept.sort((a, b) => Math.min(b.s.n, b.j.n) - Math.min(a.s.n, a.j.n));
  return kept.slice(0, MAX).map(({ key, s, j }) => {
    // 적게 쓴 꼴의 첫 자리를 보인다
    const few = j.n <= s.n ? j : s;
    return {
      rule: 'MIXED_SPACING', severity: 'info', category: '띄어쓰기 통일',
      message: `"${key}"(${s.n}곳)과 "${key.replace(' ', '')}"(${j.n}곳)을 섞어 썼습니다. 한 가지로 맞추세요.`,
      line: text.slice(0, few.at).split('\n').length,
      excerpt: text.slice(few.at, few.at + few.len),
      context: contextOf(text, few.at, few.at + few.len),
    };
  });
}
