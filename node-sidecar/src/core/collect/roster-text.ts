/** 문서 수합 — 붙여 넣은 부서 명단 글 → 부서 이름. Node 모듈을 쓰지 않아 화면(GatherOptions 의 "N개 부서")도 같은 규칙으로 센다
 *  (화면이 줄 수만 세어 "총무과, 기획예산과"·머리말 "부서명"·번호 줄에서 엔진 명단과 수가 달랐다) */

export const SUFFIX = /(사업소|센터|담당관|과|팀|동|실|국|단|읍|면)$/;

// "가온제1동" 과 "가온1동" 은 같은 동이다 (행정동 이름을 두 가지로 쓴다)
export const norm = (s: string) => s.normalize('NFC').replace(/[\s·・.,:()[\]「」『』<>]/g, '').replace(/제(?=\d+동)/g, '');

/** 명단 머리말·번호 줄로 쓰이는 말 */
const ROSTER_HEADER = /^(부서|부서명|과|과명|팀|팀명|소속|기관|기관명|동|동명|연번|번호|순번|명단|부서명단|구분|비고)$/;

/** 줄 앞 글머리·번호 (ㅇ·①·㉮·Ⅰ.·※·▶ 도: 빠져 있어 "ㅇ 총무과" 를 명단 이름 "ㅇ 총무과" 로 읽어 모든 부서가 미제출로 나왔다) */
const BULLET = /^\s*(?:[-*•○□■◦·ㅇ※▶▷►◆◇●◎❍▪]|[①-⑳㉮-㉻㈎-㈛]|[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]\.?|\d+[.)]|\(\d+\)|[가-하][.)])\s*/;
/** 명단 상한: 넘으면 알리지 않고 잘렸다(300) → 시군구 전 부서·읍면동을 넉넉히 */
const ROSTER_MAX = 2000;

/** 붙여 넣은 글 → 부서 이름 (줄·쉼표·탭으로 나눔, 앞 글머리·번호·괄호 설명은 뗀다).
 *  괄호 설명만 다른 같은 이름("총무팀(가온1동)"·"총무팀(가온2동)")은 괄호째 둔다: 떼면 한 부서로 합쳐져 한쪽 미제출을 못 잡았다.
 *  deptOnly: 문서 문단에서 읽는 명단이라 부서 끝말(과·팀·동 …)이 있는 줄만 (제목 "제출 대상 부서"·"※ 10. 20.까지 회신" 이 부서로 들어갔다) */
export function rosterFromText(text: string, deptOnly = false): string[] {
  const items: Array<{ base: string; full: string }> = [];
  for (const raw of text.split(/[\n\r,，;\t、]+/)) {
    const full = raw.replace(BULLET, '').trim();
    const base = full.replace(/\(.*?\)|（.*?）/g, '').trim();
    const k = norm(base);
    if (!k || k.length > 30 || /^\d+$/.test(k) || /^[-:]+$/.test(k) || ROSTER_HEADER.test(k)) continue;
    if (deptOnly && !SUFFIX.test(k)) continue;
    items.push({ base, full });
  }
  // 괄호를 뗀 이름이 같은데 괄호 설명이 서로 다른 줄은 괄호째
  const quals = new Map<string, Set<string>>();
  for (const it of items) quals.set(norm(it.base), (quals.get(norm(it.base)) ?? new Set()).add(norm(it.full)));
  const out: string[] = [];
  const seen = new Set<string>();
  for (const it of items) {
    const name = (quals.get(norm(it.base))!.size > 1 ? it.full : it.base).replace(/\s+/g, ' ');
    const k = norm(name);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(name);
  }
  return out.slice(0, ROSTER_MAX);
}
