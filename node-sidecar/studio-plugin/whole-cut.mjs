/**
 * 글을 자를 자리가 번호·전자우편 가운데면 그 덩이 바깥으로 옮긴다.
 *
 * 반쪽 번호("900101-123456…"·"010-1234-567…")는 가리기 규칙에 안 걸려 외부 AI 로 원문 그대로 나갔다(공개 보도자료로 재니 문서 찾기 발췌
 * 3,538개 가운데 140개). 외부로 갈 수 있는 글을 글자 수로 자르는 곳은 모두 이 함수를 쓴다.
 * 엔진(core/redact/cut.ts)·편집기 플러그인(kordoc-ai-ops.mjs)·앱 화면(src/lib/hwp-agent/tools.ts)이 같이 쓰므로 다른 것을 들이지 않는다
 */

/** 번호·전자우편은 이보다 길지 않다: 더 긴 덩이(통계 표의 숫자 줄)는 빈칸 없이 붙은 덩이만 본다 */
const REACH = 80;
const D = '\\p{Nd}';
const TIGHT = `[${D}A-Za-z_@＠.．%+＋~～\\-‐-―−－]+`;
// 덩이 사이: 번호의 빈칸·줄바꿈과 기호 하나("010 1234 5678"·"900101 - 1234567"·"02) 123-4567"·표 칸 "900101 | - | 1234567"),
// 띄어 읽은 전자우편("hong @ korea.kr"), 차량번호("12가 3456")
const JOIN = `(?:(?<=[${D}\\-–.)])\\s{0,3}(?:<br\\s*/?>|\\\\n|[|()/·])?\\s{0,3}(?=[(+\\-–${D}])|\\s{1,3}(?=[@＠])|(?<=[@＠])\\s{1,3}|(?<=${D})\\s?[가-힣]\\s?(?=${D}{4}))`;
const WHOLE = [new RegExp(`${TIGHT}(?:${JOIN}${TIGHT})*`, 'gu'), new RegExp(TIGHT, 'gu')];

/** at 이 두 칸짜리 글자(서로게이트 짝: 확장 한자·그림 문자)의 가운데면 그 글자 바깥 자리 (dir 이 음수면 앞, 양수면 뒤).
 *  반쪽 글자는 파일 이름·화면에서 "�" 가 된다 */
export function outOfPair(text, at, dir) {
  return at > 0 && at < text.length && /[\uD800-\uDBFF]/.test(text[at - 1]) && /[\uDC00-\uDFFF]/.test(text[at]) ? at + (dir < 0 ? -1 : 1) : at;
}

/** at: 자를 자리(UTF-16). dir 이 음수면 덩이 앞으로, 양수면 덩이 뒤로 옮긴 자리 (덩이 가운데가 아니면 그대로). 두 칸짜리 글자의 가운데도 피한다 */
export function outOfNumber(text, at, dir) {
  if (at <= 0 || at >= text.length) return Math.max(0, Math.min(text.length, at));
  const from = Math.max(0, at - REACH);
  const to = Math.min(text.length, at + REACH);
  const near = text.slice(from, to);
  for (const re of WHOLE) {
    for (const m of near.matchAll(re)) {
      const s = from + m.index;
      const e = s + m[0].length;
      if (s >= at) break;
      if (e <= at || !/[\p{Nd}@＠]/u.test(m[0])) continue;
      if ((s === from && from > 0) || (e === to && to < text.length)) break;
      return dir < 0 ? s : e;
    }
  }
  return outOfPair(text, at, dir);
}
