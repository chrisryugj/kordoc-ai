/** 가리기 규칙 — kordoc 규칙 + kordoc 주소 규칙이 놓치는 주소 꼴
 *
 * kordoc 주소 규칙은 "가온시 시청로 12 (중앙동)" 은 잡지만 "가온시 한빛로 123, 101동 1004호"·"가온시 중앙동 123-4" 같은
 * 도로명·지번 + 동·호 꼴을 놓친다. 시·군·구 이름 뒤에 오는 도로명(…로·…길 + 건물번호)·지번(…동·읍·면·리·가 + 번지)과
 * 뒤따르는 동·호·괄호 참고항목을 더 찾는다. kordoc 처럼 시·도·시·군·구 이름은 남기고 그 뒤를 같은 길이로 가린다.
 * redactText·redactMarkdown 과 같은 모양으로 돌려줘 부르는 곳은 이름만 바꿔 쓴다.
 */

import { DEFAULT_REDACT_RULES, redactMarkdown as kordocMarkdown, redactText as kordocText, type RedactHit, type RedactRule } from 'kordoc';
import { headTracker, type HeadCell } from './heads.js';

/** breaks: 표 칸 안 줄바꿈(<br>)도 주소 사이 빈칸으로 본다 (외부 AI 로 보낼 글, 워드·엑셀의 가린 .md 사본. 한글 사본 손질 missedAddressHits 는 늘 본다).
 *  실제 줄바꿈(쪽 글에서 갈린 칸 안 두 줄, 강제 줄바꿈)은 늘 빈칸으로 본다 */
interface Opts { rules?: readonly RedactRule[]; maskChar?: string; breaks?: boolean }

/** 외부 AI 로 나가는 글: kordoc 기본 규칙(주민·전화·전자우편·카드·계좌·외국인·여권·운전면허)에 주소와 차량번호까지. 이름과 생년월일은 가리면 문서 뜻이 흐려져 넣지 않는다.
 *  보낼 글을 가리는 곳(infra/llm)과 자를 자리를 정하는 곳(cut.ts)이 같이 쓴다: 목록이 다르면 번호 가운데서 잘린 반쪽이 가려지지 않는다 */
export const CLOUD_RULES: readonly RedactRule[] = [...DEFAULT_REDACT_RULES, 'address', 'vehicle'];

// 평범한 행정 문장을 주소로 잡지 않게 좁힌다. 넓게 잡으면 "2026년도 추가 3명"·"광진구 평가 2회"·"필요시 추가로 10일" 같은 글의
// 낱말과 숫자가 가려져, 외부 AI 로 보내는 글과 가린 사본의 뜻이 달라진다 (그런데도 결과는 정상처럼 보인다):
//  - 맨 앞 행정구역 이름은 앞이 글자·숫자가 아니고 두 글자 이상 (…년도·…명도 같은 꼴을 뺀다). 둘째부터는 한 글자도(중구·동구)
//  - 번지 뒤에 세는 말(명·건·회·일·만…)이 오면 주소가 아니다. 번지에 붙었거나("123명"), 띄운 뒤(다음 줄 포함)의 온전한 세는 말일 때만
//    ("3 명"·"3 개소"·"5 명이 참석"·"10 억을 편성": 세는 말에 조사가 붙은 것까지). 띄운 뒤 낱말의 첫 글자만 보았더니 "한빛로 123 대표자"·
//    "123 세대주"·"123 주민센터"·"123 일대" 와 다음 줄의 "일시"·"대표" 앞에서 주소가 통째로 빠졌다
//  - 도로명 꼴은 "…으로 N"(조사)과 흔한 부사(추가로·별도로…)를 뺀다
//  - 지번 꼴은 번지가 분명할 때만: "-숫자"·"번지"가 붙었거나 뒤에 동·호가 따라올 때
const FIRST = '(?<![가-힣0-9])[가-힣]{2,5}(?:특별자치시|특별자치도|특별시|광역시|도|시|군|구)';
const NEXT = '[가-힣]{1,5}(?:시|군|구)';
const COUNT_WORD = '명|건|개|회|일|년|월|주|시간|분|초|%|퍼센트|위|차|단계|억|만|천|백|원|배|점|세|살|장|쪽|매|권|부|대|곳|종|가지|차례|번째|평|톤';
// 세는 말 뒤에 붙는 끝말(조사·어미·접미사, 둘까지 이어짐: "명뿐이다"·"개월간의"). 세는 말 한 글자 + 끝말 꼴의 낱말(회의·주의·건의·평가)은
// 전처럼 주소 뒤에서도 세는 말로 읽힌다
const COUNT_TAIL = '이었으며|이었고|이었다|이라고|이라는|이므로|이어서|이지만|입니다|이었|였다|이다|이며|이고|이나|이라|으로|까지|부터|에서|에게|마다|밖에|동안|짜리|이상|이하|미만|초과|정도|가량|내외|이|가|을|를|은|는|의|에|도|만|씩|과|와|로|뿐|임|간|째|쯤|여|분|들|중|당|별';
const COUNTED = `(?!\\d)(?!(?:${COUNT_WORD}))(?!\\s+(?:[천백만억]{1,3}(?:원|명|건|개)?|${COUNT_WORD}|개월|개소|개국|개년|개동|회차)(?:${COUNT_TAIL}){0,2}(?![가-힣]))`;
const NOT_ADVERB = '(?!(?:추가|별도|실제|대체|임의|강제|수시|자체|일부|전부|일괄|개별|각자|단계|순서|차례|기준|평균|최대|최소|합계|총계|서면|우편|구두|전화|직접|별지|그대|스스|절대|상대|대대적으|새|따|주|바)로\\s*\\d)';
/** 기본 주소(시·군·구 이름 + 도로명·건물번호 또는 지번)까지만 찾는다. 그 뒤의 동·층·호와 괄호 참고항목은 detailAfter 한 곳이 판정한다.
 *  s = 낱말 사이 빈칸 자리. 셋째 묶음(빈 글)이 잡히면 번지만 적힌 지번("중앙동 123")이다: 바로 뒤에 상세주소가 이어질 때만 주소로 본다 */
function addressRe(s: string): RegExp {
  const road = `${NOT_ADVERB}[가-힣0-9]{2,15}(?<!으)(?:로|길)(?:${s}*\\d{1,4}번?길)?${s}*\\d{1,5}(?:-\\d{1,5})?${COUNTED}`;
  // 산 번지("중앙동 산 12-3")도
  const lot = `[가-힣0-9]{1,10}(?:동|읍|면|리|가)${s}*(?:산${s}*)?\\d{1,5}(?:-\\d{1,5}(?:번지)?(?!\\d)|번지|(?!\\d)())`;
  return new RegExp(`(${FIRST}${s}+(?:${NEXT}${s}+){0,2})(${road}|${lot})`, 'g');
}
const ADDRESS = addressRe('\\s');
/** 표 칸 안에서 줄이 바뀐 주소("가온시 한빛로<br>123", "서울특별시 광진구<br>자양로 117"). 편집기 표 읽기 결과(JSON)의 칸 안
 *  줄바꿈은 글자 두 개(\\n)로 온다: 그것도 줄바꿈으로 본다(실제 줄바꿈일 때만 보아 "광진구\\n자양로 117" 이 그대로 나갔다) */
const ADDRESS_BR = addressRe('(?:\\s|<br\\s*/?>|\\\\n)');

/** 글자와 숫자만 가림 글자로 바꾸고 띄어쓰기·쉼표·괄호·줄표("12-3"·"103-1204")·칸 안 줄바꿈(<br>, JSON 의 \\n)·꾸밈 태그(<u>)는 둔다 (kordoc 주소 가림과 같은 모양) */
const maskOf = (s: string, maskChar: string) => s.replace(/<br\s*\/?>|<\/?[a-z]{1,6}>|\\n|[\p{L}\p{N}]/gu, (c) => (/^[<\\]/.test(c) ? c : maskChar.repeat(c.length)));

/** 받침 없는 글자. 조사가 앞 낱말에 맞는지 본다 ("이하를"·"이상을" 은 조사, "이하을" 은 이름) */
const OPEN_END = `[${Array.from({ length: 399 }, (_, i) => String.fromCharCode(0xac00 + i * 28)).join('')}]`;
/** 탈이 있는지 적는 "이상" ("301호 이상 없음"). 수를 세는 "300호 이상 공급" 과 다르다 */
const FAULT = '이상[ \\t]{1,2}(?:없|유무|여부|발견|징후|소견|증상|현상)';
/** 띄어 쓴 부서·방 이름의 뒤 낱말 ("문서 보관실"·"사건 접수과"·"건물 관리사무소"). "심의결과"·"추진경과" 는 아니다 */
const ROOM = '[ \\t]{1,2}(?:[가-힣]{2,7}(?:실|팀|(?<![결경효성통초부])과)|[가-힣]{0,7}(?:센터|창고|사무소|관리소|보관소|상담소|접수처|본부|사업부))(?:에서?|으?로|의|[은는이가을를와과]|까지|부터)?(?![가-힣])';
/** 호·층 뒤에 오면 상세주소가 아닌 낱말(문서 이름·세는 말)이 온전한가: 낱말에 맞는 조사나 "하다·되다" 꼴이 붙은 것까지. 뒤에 글자가 더 이어지면 다른 낱말이다.
 *  첫머리만 보았더니 "301호 이상봄"·"301호 이하솔"·"301호 건설교통과" 의 호수가 남았다. 성씨로 시작하는 낱말은 "은·이·인" 같은 조사가 이름 끝 글자와
 *  같아("이상은"·"공고은") 그런 꼴은 이름으로 보고 가린다. 띄어 쓴 부서 이름("12호 문서 보관실")의 앞 낱말도 아니다 */
const wholeWord = (words: string) => `(?!${FAULT})(?:${words})(?:(?:의|(?<!${OPEN_END})을|(?<=${OPEN_END})[를는가와]|에서?|으로|이며|이고|이나|이다|이라|입니다|부터|까지)`
  + '|(?<!안건|공고|고시|조례|문서|이상|이하|정도)(?:은|이|인|도|만|로|[하되한된할될함됨했됐해돼][가-힣]*)'
  + `|(?<=규모|높이|이상|이하|미만|초과|내외|정도|가량)|(?!${ROOM}))(?![가-힣])`;
/** 엔진(4.26.11)이 호·층 바로 뒤에서 첫머리만 보고 문서 이름·세는 말로 잘못 아는 낱말 ("301호 이상봄"·"3층 문서보관실"·선 없는 명부 옆 칸의 "세대주").
 *  엔진이 그 호·층을 상세주소에서 빼므로 앱이 마저 가린다. 문서 이름은 호 뒤에서만이다("3층 문서 보관실" 의 3층은 문서 번호가 아니다).
 *  "세대" 는 그 집을 가리키는 말로도 써서("3층 세대에서 누수") 세대수·세대별 같은 꼴만 세는 말이다 */
const DOC_WORDS = '안건|서식|의안|법안|별지|별표|양식|공고|사건|처분|문서|증거';
const COUNT_WORDS = '규모|건물|높이|이상|이하|미만|초과|내외|정도|가량';
const misread = (kept: string) => `(?:(?!${wholeWord(kept)})(?:${DOC_WORDS}|${COUNT_WORDS})|세대(?![수별당간내]))`;
const MISREAD = { ho: misread(`${DOC_WORDS}|${COUNT_WORDS}`), floor: misread(COUNT_WORDS) };

/** 동·층 바로 뒤의 호("제101동 제10층 제1004호"·"3층 2호"·"2층 제A203호"). 다음 줄로 넘어간 호는 뒤가 문서·차례를 세는 말이 아닐 때만이다:
 *  주소 "…, 3층" 다음 줄의 "제1호 의안 회칙 개정"·"3호차 배차"·"2호 서식 제출"·"300호 규모" 는 다른 글이다 */
const NEXT_HO = '제?[A-Za-z]?\\d{1,5}호(?!선|기|점|봉|\\d)';
const NOT_DOC = `(?!차|[ \\t]*${wholeWord('의안|안건|의제|서식|별지|별표|고시|공고|법률|조례|규칙|훈령|예규|사건|도면|태풍|규모|이상|이하|미만|초과|내외|가량|정도|공급|건설|건립')})`;

/** 기본 주소 뒤에 이어 적은 상세주소(동·층·호): "한빛로 123, 101동 1004호", 주소 찾기 화면이 주는 기본 주소 "자양로 117 (자양동, 광진아파트)"
 *  뒤의 "101동 1004호", 칸 안 둘째 줄의 "101동 1004호". 기본 주소(건물번호·번지·닫는 괄호) 바로 뒤(같은 줄·다음 줄, breaks 면 칸 안 줄바꿈도)의
 *  동·층·호만 본다: 층만 있는 것("1층 민원실")·"2호선"·"3동 주민센터"·"101동 대표" 는 주소 뒤의 다른 글이다.
 *  호만 홀로 적힌 것은 좁게: 한두 자리("2호 서식"·"1호 안건"·"2호 태풍")는 줄·칸 끝이나 문장부호 앞, 사는 곳을 말하는 글 앞("12호에 거주")일
 *  때만, 세 자리부터는 뒤가 세는 말("300호 규모"·"1,200호 공급")이 아닐 때만. 동 이름은 숫자·가나다 한 글자("가동")·영문 한두 자
 *  ("공동 1호 안건" 은 아니다), 세 자리부터의 호 앞에서는 한글 이름도("상가동 105호").
 *  등기·계약서 표기 "제101동 제10층 제1004호" 의 "제", 호 없는 "나동 3층"(줄·칸 끝), "지층 1호", 동·호를 줄여 적은 "101-1004"(줄·칸 끝),
 *  괄호에 동 이름만 든 주소 뒤의 건물 이름("(자양동) 광진오피스텔 1004호")도 본다: 모두 그대로 나갔다 */
function tailRe(s: string): RegExp {
  const sp = `(?:${s})*`;
  const stop = '(?=[ \\t]*(?:$|[\\r\\n,.;|<)]))';
  const lives = '(?=(?:에서?|로|의)?[ \\t]*(?:거주|사는|살고|살던|소재|전입|입주|이사|세대))';
  const not = '(?!선|기|점|봉|\\d)';
  const counted = `(?![ \\t]*${wholeWord('규모|이상|이하|미만|초과|내외|가량|정도|공급|건설|건립')})`;
  const dong = '제?(?:\\d{1,4}|[가나다라마바사아자차카타파하]|[A-Za-z]{1,2})동';
  const floor = `(?:(?:지하${sp})?제?\\d{1,3}|지하?)층`;
  // 동·층이 앞에 있는 호 ("제101동 제10층 제1004호"·"3층 2호"·"지층 1호"). 다음 줄의 호가 다른 글이면 동·층까지만
  const unit = `(?:${dong}(?:${sp}${floor})?|${floor})(?:[ \\t]*${NEXT_HO}|${sp}${NEXT_HO}${NOT_DOC}|(?=${sp}${NEXT_HO}))`;
  // 홀로 적힌 세 자리부터의 호 ("1004호"·"B01호")
  const ho3 = `(?:[A-Za-z]\\d{1,5}|\\d{3,5})호${not}${counted}`;
  // 건물 이름 ("광진오피스텔 1004호"·"광진빌딩 3층 301호"). 문서 번호 앞의 낱말("의안 123호"·"허가번호 123호"·"접수 1234호")과 집 수를 세는 글
  // ("공동주택 300호"·"5개동 300호"·"일대 300호를 철거"·"전체 120호"·"2025년 120호 준공")은 아니다. "광진주택 301호" 는 건물 이름이다
  const plain = '의안|안건|고시|공고|법률|조례|규칙|훈령|예규|서식|별지|별표|통권|지령|\\d+개[가-힣]*|(?:공동|임대|단독|다세대|다가구|연립|행복|공공|분양|매입)주택'
    + '|일대|일원|인근|주변|부근|전체|합계|총계|소계|누계|주택|세대수?|가구수?|호수|물량|[가-힣]*번호|접수|등록|허가|신고|인가|승인|\\d+(?:년도?|월|일|차|단계|분기)';
  // 건물 이름과 그 동·호는 같은 줄에 있다: 줄바꿈을 넘겨 보았더니 선 없는 표 PDF 의 문서 글 "… 자양로 117, 세대원⏎102동 1005호" 에서
  // 옆 칸의 "세대원" 을 건물 이름으로 묶어, 쪽 글에 없는 그 글 때문에 가린 주소를 "쪽에서 자리를 찾지 못해 가리지 못했습니다" 로 알렸다.
  // 건물이라고 알 수 있는 말("광진빌라"·"6차"·"2단지") 뒤에서만 다음 줄도 본다("자양현대 6차" / "101동 1004호")
  const home = '아파트|[Aa][Pp][Tt]|맨션|빌라|타운|마을|주공|파크|하이츠|캐슬|오피스텔|빌리지|팰리스|빌';
  const word = `(?!(?:${plain})[ \\t])[가-힣A-Za-z0-9]{2,15}`;
  const name = `${word}(?:[ \\t]+|(?<=${home}|빌딩|타워)${s}+)`;
  const more = `(?:\\d{1,2}(?:차|단지|블록|지구)${s}+|(?!(?:${plain})[ \\t])[가-힣A-Za-z][가-힣A-Za-z0-9]{0,14}(?:[ \\t]+|(?<=${home}|빌딩|타워)${s}+))`;
  // 줄여 적은 동·호 "103-1204" 앞의 공동주택 이름: 이름 끝이 아파트·맨션·타운 같은 낱말이거나("가온동국아파트"·"하동우방파크빌"), 이름 뒤에
  // 아파트·APT·"2단지"·"2차" 가 따로 적힌 것("가온주공 APT"·"한빛마을 2단지")만. 아무 낱말이나 받았더니 주소 뒤의 "총무과 450-7114"·
  // "김가온 주무관 2345-7240"·"사건 2026-1234"·"참석 인원 100-150" 이 가려졌다. 집 종류를 말하는 낱말("임대아파트 120-150")은 이름이 아니다
  const housing = `(?!(?:${plain})[ \\t])(?!(?:임대|공공|신축|분양|국민|영구|행복|공동|일반|전체|해당|기존)[ \\t]?아파트)`
    + `(?:[가-힣A-Za-z0-9]{2,13}(?:${home})|[가-힣A-Za-z0-9]{2,15}[ \\t]+(?:아파트|[Aa][Pp][Tt]|\\d{1,2}(?:단지|차)))[ \\t]+`;
  return new RegExp(`^(${sp},?${sp})(${[
    // 동·층이 앞에 붙은 호 앞에서는 건물 이름이 두세 낱말이어도 ("자양현대 6차 101동 1004호"·"래미안 광진 101동 1004호": 한 낱말만 받아 동·호까지 통째로 나갔다).
    // 낱말마다 문서 번호·집 수 낱말이 아니어야 하고, 둘째부터는 글자로 시작하는 낱말이거나 "6차"·"2단지" 꼴만이다
    // ("신축 공동주택 3동 120호"·"김가온 4명 101동 1004호"·"연면적 5000 3층 2호" 의 앞 낱말·수까지 가리지 않게)
    `(?:${name}(?:${more}){0,2})?${unit}`,
    `(?:${name})?${ho3}`,
    `${dong}${sp}${floor}${stop}`,
    `[가-힣]{2,3}동${sp}${ho3}`,
    `\\d{1,2}호(?:${stop}|${lives})`,
    `(?:${name})?\\d{1,4}동(?:${stop}|${lives})`,
    // 엔진이 바로 뒤의 낱말을 세는 말·문서 이름으로 잘못 알고 뺀 호·층 ("12호 이상봄"·"3층 문서보관실", 선 없는 명부의 옆 칸 "지하1층 세대주")
    `(?:${name}(?:${more})?)?(?:${dong}${sp})?(?:제|지하[ \\t]?|[A-Za-z])?\\d{1,5}(?:-\\d{1,4})?(?:호(?=${sp}${MISREAD.ho})|층(?=${sp}${MISREAD.floor}))`,
    // 같은 줄에서 건물 이름 뒤에 오는 동은 뒤 글과 상관없이 ("정부세종청사 2동 공정거래위원회"). 이름 없는 "3동 주민센터"·"101동 대표" 와
    // 건물 이름 다음 줄의 "3동 주민센터" 는 위 줄이 거른다
    `${word}[ \\t]+\\d{1,4}동${counted}`,
    // 연도 범위("2025-2026")는 줄여 적은 동·호가 아니다. 공동주택 이름 뒤에 줄여 적은 동·호도("가온동국아파트 103-1204"·"가온주공 APT 107-203",
    // 줄·칸 끝): 지번 주소 뒤에 아파트 이름과 함께 적는 옛 표기가 다섯 길 모두에 그대로 남았다
    `(?:${housing})?(?!(?:19|20)\\d\\d-(?:19|20)\\d\\d(?!\\d))\\d{1,4}-\\d{3,4}(?![\\d-])${stop}`,
  ].join('|')})`);
}
/** 줄이 바뀐 자리도 빈칸으로: 실제 줄바꿈은 늘, breaks 면 칸 안 줄바꿈(<br>, JSON 의 \\n)도 */
const TAIL = tailRe('(?:[ \\t]|\\r?\\n)');
const TAIL_BR = tailRe('(?:[ \\t]|\\r?\\n|<br\\s*/?>|\\\\n)');
/** 괄호 참고항목 "(자양동, 광진아파트)". 칸 안에서 줄이 갈린 "(서초동,<br>서초아파트)" 도, 쉼표 뒤에 적은 것("목동동로 180, (목동, 양천소방서)")도.
 *  한 글자("(우)12345" 의 우편번호 표지)는 아니다. 괄호 안의 글은 가르지 않는다: 수를 적은 괄호("(정원 200명)")를 빼 보았더니
 *  "(한빛아파트 300세대)" 의 건물 이름과 "(정원 200명) 101동 1004호" 의 동·호가 나갔다(가리는 쪽이 안전하다) */
const parenRe = (s: string) => new RegExp(`^((?:${s})*,?(?:${s})*)\\((?:[가-힣0-9,·]|${s}){2,20}\\)`);
const PAREN = parenRe('\\s');
const PAREN_BR = parenRe('(?:\\s|<br\\s*/?>|\\\\n)');
/** 엔진의 주소 걸림은 상세주소의 층·동에서 끝나기도 한다("지하1층 B02호"·"2층 제A203호" 의 층까지): 그 뒤의 호는 tailRe 의 동·층이 앞에 있는 호와 같다 */
const CUT_AT = /(?:\d층|(?:\d|(?<![가-힣])[가나다라마바사아자차카타파하]|(?<![A-Za-z])[A-Za-z])동)$/;
const restRe = (s: string) => new RegExp(`^(?:([ \\t]*)${NEXT_HO}|((?:${s})*)${NEXT_HO}${NOT_DOC})`);
const REST = restRe('(?:[ \\t]|\\r?\\n)');
/** 호수 가운데나 번호와 동·층·호 사이에서 줄이 바뀐 자리 ("101동 10" / "04호"·"1004" / "호"). 두 수는 동·층(after) 뒤에서만이다: "자양로 117 10" / "5호" 는 옆 칸의 수와 다음 줄이다 */
const midRe = (after: string, br: string) => new RegExp(`(?:(?<=(?:${after})[ \\t]*제?[A-Za-z]?\\d{1,3})${br}(?=\\d{1,3}호)|(?<=\\d)${br}(?=[동층호](?![가-힣])|호에))`, 'g');
/** no 는 건물번호·번지 가운데서 줄이 바뀐 자리와 나머지 번호 ("자양로 1" / "17, 101동 1004호"·"자양동 12" / "-3, 101동 1004호"). 그 뒤가 상세주소일 때만,
 *  줄표 없이 갈렸으면 쉼표도 뒤따를 때만 받는다 */
const mids = (br: string) => ({ tail: midRe('[동층]', br), rest: midRe('^', br),
  no: new RegExp(`(?<=[로길동읍면리가][ \\t]*(?:산[ \\t]*)?\\d{1,5})(?:${br}\\d{1,3}(?:-\\d{1,3})?(?=,)|(?:-${br}|${br}-)\\d{1,4}(?!\\d))`, 'y') });
const MID = mids('[ \\t]*\\r?\\n[ \\t]*');
const MID_BR = mids('[ \\t]*(?:\\r?\\n|<br\\s*/?>|\\\\n)[ \\t]*');

/** near 의 맨 앞에 이어진 상세주소의 길이와 그 앞 빈칸·쉼표의 길이 (re: tailRe·restRe). 번호 가운데서 줄이 바뀌었으면 붙인 글에서도 보고 더 긴 쪽을 받는다 */
function tailAt(re: RegExp, mid: RegExp, near: string): { lead: number; len: number } | null {
  const of = (m: RegExpExecArray | null) => m && { lead: (m[1] ?? m[2]).length, len: m[0].length };
  const plain = of(re.exec(near));
  const cuts = [...near.matchAll(mid)];
  const whole = cuts.length ? re.exec(near.replace(mid, '')) : null;
  // 붙인 수가 다섯 자리면 호수가 아니라 옆 칸의 수다 ("3층 59" / "102호")
  if (!whole || /\d{5}/.test(whole[0])) return plain;
  const glued = of(whole)!;
  for (const c of cuts) if (c.index < glued.len) glued.len += c[0].length;
  return glued.len > whole[0].length && glued.len > (plain?.len ?? 0) ? glued : plain;
}
const REST_BR = restRe('(?:[ \\t]|\\r?\\n|<br\\s*/?>|\\\\n)');

/** 폭 없는 글자: 폭 없는 빈칸·이음·끊음, 낱말 잇기, 바이트 순서 표지, 줄 나눔 권고 붙임표, 방향 표지 */
const INVISIBLE = /[­᠎​-‏‪-‮⁠-⁤⁦-⁩﻿]/g;

/** 글자 꾸밈 표지: 굵게·밑줄·취소선·첨자 (kordoc 이 가릴 것을 찾을 때 없는 셈 치는 것과 같은 목록) */
export const STYLE_MARK = /(?<!\*)\*\*(?!\*)|(?<!_)__(?!_)|(?<!~)~~(?!~)|<\/?(?:u|b|i|s|em|strong|sup|sub|del|span|mark|small|big|ins|strike|tt|code|kbd|samp|var|q|cite|abbr|dfn)>/g;
const UNSEEN = new RegExp(`${STYLE_MARK.source}|${INVISIBLE.source}`, 'g');
/** 글을 엔진이 보는 대로: 꾸밈 표지와 폭 없는 글자를 빼고, 줄바꿈 아닌 빈칸(묶음 빈칸·전각 빈칸 …)과 전각 쉼표는 보통 것으로. pos 는 그 글의 자리 → raw 의 자리 */
function plainView(raw: string): { near: string; pos: number[] } {
  let near = '';
  const pos: number[] = [];
  const add = (from: number, to: number) => { near += raw.slice(from, to); for (let i = from; i < to; i++) pos.push(i); };
  let i = 0;
  for (const m of raw.matchAll(UNSEEN)) { add(i, m.index); i = m.index + m[0].length; }
  add(i, raw.length);
  return { near: near.replace(/[^\S\r\n]/g, ' ').replace(/，/g, ','), pos };
}

/** 주소 뒤 글의 판정 한 벌: 기본 주소(또는 그 괄호 참고항목)가 끝난 자리 end 뒤에 이어진 상세주소(동·층·호, tailRe)와 괄호 참고항목.
 *  가림의 네 길(외부 AI 로 보낼 글·글 파일 사본 withAddress, 한글 사본 손질 missedAddressHits, PDF 쪽 글)이 모두 이것으로 정한다.
 *  길마다 따로 정할 때는 같은 글이 길에 따라 달리 가려졌다: 보낼 글·글 파일 사본은 주소 다음 줄의 "101동 대표"·"3동 주민센터"·"1호 안건" 의
 *  동·호를 가리고 한글 사본은 남겼으며, "가동 3층"·건물 이름 + 호는 한글 사본만 가렸다.
 *  차례: 상세주소 → 괄호 → (상세주소가 앞에 없었으면) 상세주소. 닫는 괄호로 끝난 자리 뒤의 괄호는 다른 글이다.
 *  from 은 앞의 빈칸·쉼표·줄바꿈·꾸밈 표지를 건너뛴 자리, unit 은 동·층·호가 바로 이어졌는가. probe 는 전각 숫자를 반각으로 바꾼 같은 자리의 글 */
export function detailAfter(probe: string, end: number, breaks = false): Detail | undefined {
  const start = Math.max(0, end - 40);
  const raw = probe.slice(start, end + 320);
  const asIs = detailIn(raw, end - start, breaks);
  // 엔진이 보는 대로도 판정해 더 긴 쪽을 받는다. 있는 그대로만 보았더니 엔진이 뺀 호수를 못 찾아 굵은 글 "자양로 117, **301호** 이상봄"·묶음 빈칸
  // "12호\u00a0이상봄" 의 호수가 네 길 모두에 남았고, 표지를 뺀 글만 보면 각주 번호가 붙은 "301호<sup>1)</sup>" 이 "301호1)" 이 되어 남는다
  const { near, pos } = plainView(raw);
  const plain = near === raw ? undefined : detailIn(near, pos.filter((p) => p < end - start).length, breaks);
  const seen = plain && { from: pos[plain.from], to: pos[plain.to - 1] + 1, unit: plain.unit };
  const best = seen && seen.to > (asIs?.to ?? 0) ? seen : asIs;
  return best && { from: start + best.from, to: start + best.to, unit: best.unit };
}
type Detail = { from: number; to: number; unit: boolean };
function detailIn(near: string, cut: number, breaks: boolean): Detail | undefined {
  const mid = breaks ? MID_BR : MID;
  const tail = (i: number) => tailAt(breaks ? TAIL_BR : TAIL, mid.tail, near.slice(i, i + 80));
  let from: number | undefined;
  let to = cut;
  mid.no.lastIndex = cut;
  const no = mid.no.exec(near)?.[0] ?? '';
  if (no && tail(cut + no.length)) to += no.length;
  const t = tail(to) ?? (CUT_AT.test(near.slice(Math.max(0, cut - 6), cut)) ? tailAt(breaks ? REST_BR : REST, mid.rest, near.slice(to, to + 40)) : null);
  if (t) { from = to > cut ? cut + no.search(/\d/) : to + t.lead; to += t.len; }
  const p = near[cut - 1] === ')' ? null : (breaks ? PAREN_BR : PAREN).exec(near.slice(to, to + 60));
  if (p) {
    from ??= to + p[1].length;
    to += p[0].length;
    const more = t ? null : tail(to);
    if (more) to += more.len;
  }
  return from === undefined ? undefined : { from, to, unit: !!t };
}

/** 엔진(kordoc)이 잡은 주소 걸림을 뒤따르는 상세주소 끝까지 늘린다 (한 주소 = 한 걸림: 되돌리기 대응표가 한 모양으로 찾는다).
 *  ours 는 위 규칙이 찾아 이미 상세주소까지 본 걸림. tails 는 더 가릴 자리(상세주소만) */
function extendTails(text: string, probe: string, hits: RedactHit[], opts: Opts, ours: ReadonlySet<RedactHit>): { hits: RedactHit[]; tails: RedactHit[] } {
  const tails: RedactHit[] = [];
  const maskChar = opts.maskChar || '●';
  const out = hits.map((h) => {
    const end = h.index + h.length;
    if (h.rule !== 'address' || ours.has(h) || h.masked.length !== h.length) return h;
    const d = detailAfter(probe, end, opts.breaks);
    if (!d) return h;
    const tail: RedactHit = { rule: 'address', index: d.from, length: d.to - d.from, masked: maskOf(text.slice(d.from, d.to), maskChar) };
    if (!notOverlapping([tail], hits).length) return h;
    tails.push(tail);
    return { ...h, length: d.to - h.index, masked: h.masked + text.slice(end, d.from) + tail.masked };
  });
  return { hits: out, tails };
}

/** kordoc 이 놓친 주소 (도로명·지번 + 동·호). 시·군·구 이름 뒤부터. breaks 면 칸 안 줄바꿈(<br>)도 빈칸으로 */
export function extraAddressHits(text: string, maskChar = '●', breaks = false): RedactHit[] {
  const out: RedactHit[] = [];
  const re = breaks ? ADDRESS_BR : ADDRESS;
  re.lastIndex = 0;
  for (let m: RegExpExecArray | null; (m = re.exec(text));) {
    const index = m.index + m[1].length;
    const d = detailAfter(text, m.index + m[0].length, breaks);
    // 번지만 적힌 지번은 동·층·호가 바로 이어질 때만 주소다 ("중앙동 3 2호선" 은 아니다)
    if (m[3] !== undefined && !d?.unit) { re.lastIndex = m.index + 1; continue; }
    const to = d?.to ?? m.index + m[0].length;
    out.push({ rule: 'address', index, length: to - index, masked: maskOf(text.slice(index, to), maskChar) });
    re.lastIndex = to;
  }
  return out;
}

/** more 에서 base 와 겹치지 않는 것만. base 를 자리 순으로 두고 앞에서부터 가장 먼 끝을 기억해 이분 찾기
 *  (more 마다 base 를 다 대 보면 명부 1만 줄(3만 곳)에서 4초 가까이 걸려 엔진 감시에 닿을 수 있었다) */
function notOverlapping(more: RedactHit[], base: RedactHit[]): RedactHit[] {
  if (!base.length || !more.length) return more;
  const sorted = [...base].sort((a, b) => a.index - b.index);
  const maxEnd: number[] = [];
  let far = -Infinity;
  for (const b of sorted) { far = Math.max(far, b.index + b.length); maxEnd.push(far); }
  return more.filter((h) => {
    const end = h.index + h.length;
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid].index < end) lo = mid + 1; else hi = mid; }
    return lo === 0 || maxEnd[lo - 1] <= h.index;
  });
}

/** 가린 글을 한 번에 이어 붙인다 (자리마다 글 전체를 다시 만들면 3만 곳에서 몇 초). 겹친 자리는 앞 것이 가린 뒤만 더한다 */
export function applyHits(text: string, hits: RedactHit[]): string {
  const parts: string[] = [];
  let i = 0;
  for (const h of [...hits].sort((a, b) => a.index - b.index)) {
    const end = h.index + h.length;
    if (end <= i) continue;
    if (h.index < i) parts.push(h.masked.slice(i - h.index));
    else parts.push(text.slice(i, h.index), h.masked);
    i = end;
  }
  parts.push(text.slice(i));
  return parts.join('');
}

/** 우리 주소 걸림이 kordoc 주소 걸림보다 앞이나 뒤로 더 길면 둘을 한 걸림으로 합친다. 뒤: kordoc 은 줄 단위로 보아 "서울특별시 광진구 자양로 117" 까지만
 *  잡고, 우리 걸림은 겹친다고 버려 칸 안 줄바꿈 뒤의 "101동 1004호" 가 그대로 나갔다. 앞: "능동로" / "3길 12-1 (자양동, …)" 의 둘째 줄만 잡아 길 이름이 나갔다.
 *  합친 걸림의 가림 꼴은 앞은 kordoc 것, 뒤는 우리 것(시·구 이름은 그대로). 주소가 아닌 걸림과 겹치면 전처럼 버린다 */
function mergeAddress(text: string, more: RedactHit[], base: RedactHit[]): { add: RedactHit[]; drop: Set<RedactHit> } {
  const sorted = [...base].sort((a, b) => a.index - b.index);
  const add: RedactHit[] = [];
  const drop = new Set<RedactHit>();
  let j = 0;
  for (const h of [...more].sort((a, b) => a.index - b.index)) {
    const end = h.index + h.length;
    while (j < sorted.length && sorted[j].index + sorted[j].length <= h.index) j++;
    const over: RedactHit[] = [];
    for (let k = j; k < sorted.length && sorted[k].index < end; k++) if (sorted[k].index + sorted[k].length > h.index) over.push(sorted[k]);
    if (!over.length) { add.push(h); continue; }
    const first = Math.min(...over.map((b) => b.index));
    const last = Math.max(...over.map((b) => b.index + b.length));
    if (!over.every((b) => b.rule === 'address' && !drop.has(b)) || (first <= h.index && last >= end)) continue;
    const from = Math.min(h.index, first);
    const to = Math.max(end, last);
    const shift = (x: RedactHit) => ({ ...x, index: x.index - from });
    add.push({ rule: 'address', index: from, length: to - from, masked: applyHits(text.slice(from, to), [...over.map(shift), shift(h)]) });
    for (const b of over) drop.add(b);
  }
  return { add, drop };
}

/** 주소 걸림의 첫 줄. 줄이 바뀐 괄호("(자양동, 광진아파트" / ") 101동")는 닫는 괄호까지 한 덩이로 본다 */
const FIRST_LINE = /^(?:[^\n(]|\([^()]*\)|\()*/;

/** 엔진의 주소 걸림이 줄바꿈을 넘었으면 첫 줄까지만 남긴다: 다음 줄이 상세주소인지는 detailAfter 가 다시 정한다.
 *  엔진의 글 통째 규칙(redactText: PDF 쪽 글)은 주소 다음 줄의 "1호 안건"·"3층 대회의실"·"300호 규모" 의 호·층도 가려,
 *  같은 글이 한글·글 파일 사본(줄마다 봄)에서는 남고 가린 PDF 에서만 가려졌다 */
function trimLines<T extends { text: string; hits: RedactHit[] }>(text: string, base: T): T {
  let cut = false;
  const hits = base.hits.map((h) => {
    if (h.rule !== 'address' || h.masked.length !== h.length) return h;
    const line = FIRST_LINE.exec(text.slice(h.index, h.index + h.length))![0];
    if (line.length === h.length) return h;
    const keep = line.replace(/[\s,]+$/, '').length;
    cut = true;
    return { ...h, length: keep, masked: h.masked.slice(0, keep) };
  });
  return cut ? { ...base, text: applyHits(text, hits), hits } : base;
}

function withAddress(text: string, found0: { text: string; hits: RedactHit[] }, opts: Opts) {
  if (!(opts.rules ?? []).includes('address')) return found0;
  const base = trimLines(text, found0);
  // 전각 숫자로 쓴 주소("한빛로 １２３, １０１동 １００４호")도: 반각으로 바꾼 글(probe, 자리 그대로)에서 찾고 가린 꼴에 남기는 빈칸은 원래 글자로.
  // kordoc 은 전각 건물번호까지는 가리지만 위 규칙은 반각 숫자만 보아 동·호·지번·괄호 참고항목이 그대로 나갔다
  const probe = narrow(text);
  const { add, drop } = mergeAddress(text, widen(text, probe, extraAddressHits(probe, opts.maskChar || '●', opts.breaks)), base.hits);
  const found = add.length ? { ...base, text: applyHits(base.text, add), hits: [...base.hits.filter((b) => !drop.has(b)), ...add].sort((a, b) => a.index - b.index) } : base;
  // 엔진만 잡은 주소 뒤의 상세주소까지 (같은 판정 detailAfter)
  const ext = extendTails(text, probe, found.hits, opts, new Set(add));
  return ext.tails.length ? { ...found, text: applyHits(found.text, ext.tails), hits: ext.hits } : found;
}

// 지역번호 없이 적은 전화("주거복지과장 :홍가온☎2345-7240"·"전화 345-7712 /전송 345-7995"·"이가온 과장(2456-1450)"). kordoc 전화 규칙은
// 지역번호·휴대전화 앞자리나 대표번호(15xx)로 시작하는 번호만 보아 담당자 직통 번호가 네 길 모두에 그대로 남았다(97차 8회차 k35 가 가린 뒤의
// 보낼 글을 가림 규칙과 무관한 정규식으로 훑어 찾았다. 그때 센 것은 82곳·문서 66개, 35곳은 사람 이름 바로 뒤).
// "3~4자리-4자리" 는 연도 범위·문서 번호·규격 번호("KS M 5000-2011")·쪽 범위·수 범위와 꼴이 같아서 전화라고 알 수 있는 자리에서만 가린다:
//  - 같은 줄·같은 칸 앞 24자 안의 전화 이름표(☎·전화·연락처·문의·TEL·FAX·팩스), 사이의 글자는 여섯 자까지("문의처: 통계문의 동향분석실 678-0141").
//    전송·교환·내선·직통·담당은 번호가 바로 뒤에 올 때만("/전송 345-7995"): "자료 전송 속도 2000-3000" 은 아니다
//  - 바로 앞 칸이 이름표로 끝나는 짧은 칸("| 연락처 | 2345-7240 |")이거나 그 열의 머리가 전화 열(heads.ts)
//  - 지역번호를 괄호로 적은 바로 뒤("(02)2345-7521-3": 범위 꼬리 "-3" 때문에 엔진이 번호를 통째로 놓친다)
//  - 직위·부서 바로 뒤 괄호 안("이가온 과장(2456-1450)"·"대변인실(2678-9543∼48)"), 직위와 이름 바로 뒤("홍보담당관 김가온 456-7070")
//  - 앞 전화에 쉼표·빗금으로 이어 적은 번호("02-345-4701, 346-9129"), 뒤가 "…으로 문의"
// 국번은 2~9 로 시작한다("0900-1800"·"1856-1939"·"1200-1500" 은 시각·연도·수의 범위다). ☎ 표지 바로 뒤가 아니면 연도 둘("2025-2026")·
// 연도와 날짜("2026-1224")·백 단위로 끝나는 두 수("2000-3000")는 전화가 아니고, 연도로 시작하는 번호("2026-1234")는 낱말 이름표에 바로 붙었을 때만이다.
// 전화 열에서 칸이 번호 하나뿐인 날짜 꼴("2039-0308")은 번호다 (97차 k43, `review97-k43-phone-columns`).
// 이름만 있는 괄호("정원(2200-2500)" 과 가를 수 없다)·이름 칸 옆 칸·부서 바로 뒤("당직실 678-2600")는 가리지 않는다.
// 받는 꼴을 바꾸면 `review97-k40-local-phone` 의 두 목록(전화·전화 아님)에 더하고 실문서로 다시 잰다
const LOCAL_PHONE = /(?<![\d-])(?<!\d\.)(?<!(?<![\d-])\d{1,3},)(?<![A-Za-z])([2-9]\d{2,3})([-‐‑–−])(\d{4})(?!\d|-\d\d)/g;
const PHONE_MARK = /[☎☏℡✆]|\u{1F57F}|\u{1F4DE}/gu;
/** "전문의"·"자문의견서"·"설문의" 의 문의는 이름표가 아니다 */
const PHONE_WORD = /전\s?화(?:\s?번\s?호)?|연\s?락\s?처|(?<![전자설질논공학주])문\s?의\s?처?(?!견)|팩\s?스|핸\s?드\s?폰|휴\s?대\s?(?:폰|전\s?화)|콜\s?센\s?터|電\s?話(?:\s?番\s?號)?|(?<![A-Za-z])(?:TEL|FAX|H\.P)(?![A-Za-z])/gi;
/** 한 글자 이름표 "T. 2345-7240 F. 2345-7241" (대문자만: "그림 3 f) …" 는 아니다) */
const PHONE_LETTER = /(?<![A-Za-z.])[TF](?=\s?[.:)])/g;
/** 이름표로 끝나는 칸 글 (빈칸을 뺀 글) */
const PHONE_LABEL_END = /(?:전화(?:번호)?|연락처|휴대폰(?:번호)?|핸드폰(?:번호)?|팩스(?:번호)?|電話(?:番號)?|TEL|FAX|H\.?P)(?:\([^()]{0,6}\))?[:：]?$/i;
/** 전화 열의 머리 (heads.ts 가 준 그 열의 머리 글, 빈칸을 뺀 글) */
const PHONE_COLUMN = /전화|연락처|휴대폰|핸드폰|팩스|내선|직통|TEL|FAX|[☎☏]/i;
/** 누구의 전화인지 한 낱말로 이어 적은 머리·앞 칸 (빈칸을 뺀 글): "회원 연락처"·"시설관리 담당자 연락처"·"접수기관 전화번호"·"신고접수 전화". 그 말의 "회원"·"관리"·"접수" 를
 *  다른 번호의 이름(PHONE_GAP_STOP)으로 보아 그런 열의 번호가 통째로 남고 남은 곳 0 이었다. 끝이 "전화"·"팩스" 뿐이면 건수를 센 열일 수 있어 사람·창구 이름 뒤만이다.
 *  다른 것과 함께 적은 머리("접수번호 / 연락처"·"생년월일⏎전화번호": 실문서에 흔하다)와 세는 머리("접수 건수 전화"·"일평균 접수 전화")는 아니다 */
const WHOSE_LABEL = /^(?=.{3,30}$)(?!.*(?:번호.|건수|횟수|세대수|인원|수량|금액|규격|생년|일자|날짜|사번|학번))(?:[가-힣]+(?:연락처|(?:전화|팩스)번호|(?:휴대|핸드)(?:폰|전화)(?:번호)?)|(?:[가-힣]{0,12}(?:회원|관리자|접수자|등록자|주문자|담당자?|담당관|관리사무소|관리실)|(?:신고|민원|상담|예약|신청|불편|고장)?접수처?)(?:전화|팩스))$/;
/** 결재 문서 결문의 팩스 칸 "/전송" (빈칸을 뺀 칸 글 전체) */
const SEND_CELL = /^\/?전송$/;
/** 앞 칸이 다른 번호·날짜의 이름인 줄 ("접수번호: | 2026-0312"·"등록일 | 2026-0312"): 그 열의 머리가 전화여도 이 줄의 날짜 꼴은 전화가 아니다 */
const OTHER_ITEM = /(?:번호?|No\.?|일자|날짜|기준일|(?:접수|발송|시행|등록|작성|발급|설치|구입|처리|완료|변경|확인|신청|제출)일?)(?:\([^()]*\))?[:：]?$/i;
/** 번호가 바로 뒤에 올 때만 이름표인 말 */
const PHONE_TIGHT = /(?:전\s?송|교\s?환|내\s?선|직\s?통|담\s?당\s?자?)[\s:：).]{0,4}$/;
/** 이름표와 번호 사이, 앞 전화와 번호 사이, 번호 바로 앞, 열 머리에 있으면 다른 번호·수다 ("전화 접수번호 2026-1234"·"010-1234-5678, 사번 2019-0123") */
const PHONE_GAP_STOP = /접\s?수|등\s?록|허\s?가|사\s?건|문\s?서|관\s?리|일\s?련|고\s?유|주\s?문|송\s?장|계\s?좌|카\s?드|코\s?드|규\s?격|모\s?델|형\s?식|공\s?고|고\s?시|기\s?간|연\s?도|년\s?도|건\s?수|횟\s?수|인\s?원|금\s?액|요\s?금|비\s?용|예\s?산|실\s?적|현\s?황|통\s?계|시\s?간|수\s?량|통\s?화\s?량|번\s?지|우\s?편|사\s?번|학\s?번|생\s?년|수\s?험|회\s?원|민\s?원\s?번\s?호|확\s?보|응\s?대|ISBN|ISSN/i;
/** 줄·칸의 경계: 줄바꿈(JSON \\n 포함), 표 칸 사이, 태그. 칸 안 <br> 은 phoneContext 가 줄바꿈으로 바꿔 본다 */
const PHONE_BOUND = /\r?\n|\\n|\||<[^<>]{0,80}>/g;
const PHONE_BROKEN = /\r?\n|\\n|\||<br|<[^<>]{0,80}>/i;
const PHONE_CELL_GAP = /(?:\|[ \t]*|<\/t[dh]\s*>\s*<t[dh]\b[^<>]*>[ \t]*)$/i;
/** 번호 뒤의 세는 말·번호 표지("2200-2500건"·"제2026-0041호"·"2025-2026년"·"2000-3000여 건") */
const NOT_PHONE_AFTER = /^\s?(?:여\s?)?(?:호|번지|번길|년도?|개월|세대|가구|페이지|퍼센트|%|㎡|㎥|℃|°C|km|kg|mm|cm|rpm|원|만\s?원|천\s?원|억\s?원|명|건|개|회|쪽|톤|매|점|위|통|장|부|곳|자|콜|대|권|종|평)(?![가-힣A-Za-z])/;
const NOT_PHONE_BEFORE = /(?:제|№|No\.?|#|\(우\)|우\s?[:：)]|〒)\s?$/i;
const YEARISH = /^(?:19|20)\d\d$/;
/** 연도로 보는 국번. 2051 부터는 뒤도 연도일 때만 연도다: "2072-0301"·"2099-0114" 는 서울 국번에 흔하다 */
const YEAR_EXCHANGE = /^20(?:[0-4]\d|50)$/;
const MONTH_DAY = /^(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/;
export const SURNAME = '[김이박최정강조윤장임한오서신권황안송류유전홍고문양손배백허남심노하곽성차주우구나민진지엄채원천방공현함변염여추도소석선설마길연위표명기반왕금옥육인맹제모탁국어은편용]';
export const POSITION = '(?:과장|팀장|국장|실장|부장|차장|계장|소장|원장|관장|단장|센터장|본부장|처장|청장|위원장|담당관|주무관|사무관|서기관|연구관|연구사|연구원|연구위원|주사보?|주임|담당자?|간사|교수|박사)';
/** 부서·기관 이름의 끝말. "결과"·"효과" 같은 낱말은 과가 아니다 */
const OFFICE = '(?:[가-힣]{2,10}(?:(?<![결효성초경통부전사인여투교다])과|팀|(?<!데이터)센터|담당관|사무소|지소)|[가-힣]{0,10}(?:보건소|당직실|대변인실|사무실|상황실|민원실|비서실|도서관|복지관|공단|재단|협회|위원회|본부))';
/** 번호 바로 앞 여는 괄호의 앞이 직위·부서인가: "이가온 과장("·"대변인실("·"담당자 김가온(". 이름만 있는 괄호는 받지 않는다("정원(2200-2500)"·"구간(2000-3000)") */
const WHO_PAREN = new RegExp(`(?:${POSITION}(?:(?:\\s*[:：]\\s*|\\s+)${SURNAME}[가-힣]{2})?|${OFFICE})\\s?\\(\\s?$`);
/** 번호 바로 앞이 직위와 세 글자 이름인가: "홍보담당관 김가온 "·"담당자: 김가온 "·"김가온 주무관 " */
const WHO_PLAIN = new RegExp(`(?:${POSITION}(?:\\s*[:：]\\s*|\\s+)${SURNAME}[가-힣]{2}|(?<![가-힣])${SURNAME}[가-힣]{2}\\s?${POSITION})\\s?[:：]?\\s?$`);
/** 괄호로 적은 지역번호·휴대전화 앞자리 ("(02)"·"[042]"·"031)"). 번호 매긴 목록 "(01)"·"03)" 은 아니다 */
const AREA_BEFORE = /(?:\(\s?AREA\s?\)|\[\s?AREA\s?\]|(?<!\d)AREA\))\s?$/.source.replace(/AREA/g, '0(?:2|3[1-3]|4[1-4]|5[1-5]|6[1-4]|10|1[16-9]|70|80|50\\d?)');
const AREA_BEFORE_RE = new RegExp(AREA_BEFORE);
const ASK_AFTER = /^(?:번)?["”’』」)]?\s?(?:으로|로)\s?(?:문의|연락|전화)/;
const lettersIn = (s: string) => s.replace(/[^가-힣A-Za-z一-龥]/g, '').length;

/** 번호가 놓인 칸·줄에서 번호 앞의 글(own)과, 바로 앞 칸의 글(prev: 표 칸 사이를 한 번 건넌 것) */
function phoneContext(probe: string, at: number): { own: string; prev: string } {
  const pre = probe.slice(Math.max(0, at - 200), at).replace(/<br\s*\/?>/gi, '\n');
  const lastBound = (s: string) => { let end = 0; for (const m of s.matchAll(PHONE_BOUND)) end = m.index + m[0].length; return end; };
  const start = lastBound(pre);
  const head = pre.slice(0, start);
  const gap = PHONE_CELL_GAP.exec(head);
  if (!gap) return { own: pre.slice(start), prev: '' };
  const before = head.slice(0, gap.index);
  return { own: pre.slice(start), prev: before.slice(lastBound(before)).trim() };
}

/** 지역번호 없는 전화 걸림. anchors: 같은 글에서 이미 찾은 전화가 끝난 자리(엔진 걸림). 가린 꼴은 엔진 전화 가림처럼 앞 국번만 가리고 끝 4자리는 둔다
 *  ("02-●●●●-7240" 과 같은 "●●●●-7240") */
export function localPhoneHits(probe: string, maskChar = '●', anchors: readonly number[] = []): RedactHit[] {
  const out: RedactHit[] = [];
  if (probe.search(LOCAL_PHONE) < 0) return out;
  // 이미 가려진 전화("02-●●●●-7240"·"02 ●●● 4701"·"●●●●-7240"·"1588-●●●●")도 앞 전화다 (한글 사본 손질은 엔진이 가린 글에서 찾는다)
  const m0 = maskChar.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const ends = [...anchors];
  if (probe.includes(maskChar)) for (const m of probe.matchAll(new RegExp(`(?:${m0}){3,4}[-.]\\d{4}|0\\d{1,2}[-.) ]\\s?(?:${m0}){3,4}[-. ]\\d{4}|1\\d{3}-(?:${m0}){4}`, 'g'))) ends.push(m.index + m[0].length);
  ends.sort((a, b) => a - b);
  let cells: ReturnType<typeof tableCells> | undefined;
  const headAt = (at: number) => {
    cells ??= tableCells(probe);
    let lo = 0;
    let hi = cells.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cells[mid].index <= at) lo = mid + 1; else hi = mid; }
    return lo > 0 && at < cells[lo - 1].index + cells[lo - 1].text.length ? cells[lo - 1].head.replace(/\s+/g, '') : '';
  };
  let k = 0;
  let last = -1;
  for (const m of probe.matchAll(LOCAL_PHONE)) {
    const at = m.index;
    const end = at + m[0].length;
    while (k < ends.length && ends[k] <= at) last = Math.max(last, ends[k++]);
    const after = probe.slice(end, end + 12);
    const { own, prev } = phoneContext(probe, at);
    if (NOT_PHONE_AFTER.test(after) || NOT_PHONE_BEFORE.test(own)) continue;
    // 이름표: 번호와 가장 가까운 것. 사이는 24자·글자 여섯 자까지이고 다른 번호의 이름표가 없어야 한다
    const near = (re: RegExp) => { let e = -1; for (const x of own.matchAll(re)) e = x.index + x[0].length; return e < 0 ? undefined : own.slice(e); };
    const okGap = (gap: string | undefined, letters = 6): gap is string => gap !== undefined && gap.length <= 24 && lettersIn(gap) <= letters && !PHONE_GAP_STOP.test(gap);
    const marked = okGap(near(PHONE_MARK));
    // ☎ 뒤가 아니면: 연도 둘·연도와 날짜·백 단위로 끝나는 두 수는 범위·날짜다. 연도로 시작하는 번호는 낱말 이름표에 바로 붙었을 때만 전화다
    const year = YEAR_EXCHANGE.test(m[1]);
    const years = YEARISH.test(m[1]) && YEARISH.test(m[3]);
    const date = year && MONTH_DAY.test(m[3]);
    const round = m[1].endsWith('00') && m[3].endsWith('00');
    const range = years || date || round;
    // ("2071-2100" 은 기후 전망 기간에 흔하다)
    const worded = () => { const gap = near(PHONE_WORD) ?? near(PHONE_LETTER); return okGap(gap, year || (YEARISH.test(m[1]) && m[3] === '2100') ? 0 : 6); };
    // 번호 바로 앞 낱말이 다른 번호의 이름("접수번호 2026-1234로 문의")이면 뒤의 "…으로 문의" 로는 전화가 아니다
    const asked = () => ASK_AFTER.test(after) && !PHONE_GAP_STOP.test(own.slice(-12));
    const chain = () => {
      const gap = last >= 0 && at - last <= 20 ? probe.slice(last, at) : undefined;
      return gap !== undefined && /[,/·、]/.test(gap) && !PHONE_BROKEN.test(gap) && !PHONE_GAP_STOP.test(gap) && lettersIn(gap) <= 6 && gap.replace(/\D/g, '').length <= 5 && /^[\s,·、/()[\]:~∼～\\\d가-힣-]*$/.test(gap);
    };
    // 엔진이 이름을 가린 사본("김●● 주무관 2345-7240")에서도 같은 자리를 찾게, 가림 글자는 이름 글자로 본다
    const who = own.includes(maskChar) ? own.split(maskChar).join('김') : own;
    // 앞 칸은 이름표로 끝나는 짧은 칸일 때만("사무실 전화"·"담당자 연락처"·"☏"): "전화 문의가 많은 민원" 칸 옆의 수는 전화가 아니다.
    // 그 열의 머리가 세는 말이면("접수 경로 | 처리 건수" 아래 "전화 | 3210-4000") 아니다
    const badHead = () => { const head = headAt(at); return PHONE_HEAD_NOT.test(head) || PHONE_GAP_STOP.test(head); };
    const cell = prev.replace(/\s+/g, '');
    const labelCell = () => prev.length <= 14 && lettersIn(own) <= 2 && own.length <= 6 && ((!PHONE_HEAD_NOT.test(prev) && !PHONE_GAP_STOP.test(prev)) || WHOSE_LABEL.test(cell))
      && (PHONE_LABEL_END.test(cell) || /^[☎☏℡✆\u{1F57F}\u{1F4DE}]$/u.test(prev)) && !badHead();
    // 결문의 틀 표 "전화 | 345-7712 | /전송 | 345-7995": 한글 사본 손질은 틀 표가 표로 온 글을 보아 팩스 번호가 사본에만 남았다. "/전송" 의 앞 두 칸이 "전화" 와
    // 그 번호(빈칸일 수 있다)일 때만이고, 그 표에서는 결재선 줄("시설관리팀장")이 열 머리로 읽혀 머리는 보지 않는다
    const sent = () => {
      if (!SEND_CELL.test(cell) || lettersIn(own) > 2 || own.length > 6) return false;
      const row = probe.slice(Math.max(0, at - 300), at).replace(/^[^]*\n/, '').split(/\||<\/t[dh]\s*>\s*<t[dh]\b[^<>]*>/i).map((c) => c.replace(/<[^<>]*>|\s+/g, ''));
      return /^전화(?:번호)?$/.test(row.at(-4) ?? '') && /^$|-\d{4}/.test(row.at(-3)!);
    };
    const headed = () => PHONE_COLUMN.test(headAt(at)) && (!badHead() || WHOSE_LABEL.test(headAt(at)));
    // 이름표로 끝나는 머리("연락처"·"사무실 전화") 아래에서 칸(칸 안 줄)이 번호 하나뿐이면 날짜 꼴("2039-0308")과 뒤 수가 더 작은 꼴("6900-4600"·"2088-2011":
    // 범위가 아니다)은 번호다. 실제 엑셀 명부에서 지역번호를 떼어 보면 그런 번호만 남고 남은 곳 0 이었다. 머리가 "전화" 뿐이면 접수 경로를 센 표일 수 있어 날짜 꼴만
    const alone = () => {
      if (!(date || (!year && (years || round) && Number(m[1]) > Number(m[3]))) || own.trim() || !/^\s*(?:$|\||<|\\n|\r?\n)/.test(after) || OTHER_ITEM.test(cell)) return false;
      const head = headAt(at);
      return PHONE_LABEL_END.test(head) && !(date ? /^안전화$/ : /^(?:안?전화|팩스)$/).test(head) && headed();
    };
    const phone = marked || (!range && (worded() || PHONE_TIGHT.test(own) || AREA_BEFORE_RE.test(own) || WHO_PAREN.test(who) || WHO_PLAIN.test(who) || asked() || chain() || labelCell() || sent() || headed())) || alone();
    if (!phone) continue;
    out.push({ rule: 'phone', index: at, length: m[0].length, masked: `${maskChar.repeat(m[1].length)}${m[2]}${m[3]}` });
    last = end;
  }
  return out;
}

/** 엔진 걸림에 지역번호 없는 전화를 더한다 (전화 규칙을 고른 때만). 네 길이 같은 판정을 쓴다: 보낼 글·글 파일 사본·PDF 쪽 글은
 *  redactText·redactMarkdown 이 이 함수를 거치고, 한글 사본 손질은 missedHits 가 같은 localPhoneHits 로 찾는다 */
function withLocalPhones<T extends { text: string; hits: RedactHit[] }>(text: string, found: T, opts: Opts): T {
  if (!(opts.rules ?? DEFAULT_REDACT_RULES).includes('phone')) return found;
  const probe = narrow(text);
  const anchors = found.hits.filter((h) => h.rule === 'phone').map((h) => h.index + h.length);
  const more = notOverlapping(widen(text, probe, localPhoneHits(probe, opts.maskChar || '●', anchors)), found.hits);
  if (!more.length) return found;
  return { ...found, text: applyHits(found.text, more), hits: [...found.hits, ...more].sort((a, b) => a.index - b.index) };
}

/** 줄이 바뀐 주소를 엔진이 첫 줄에서 더 알아본 것 (쪽 글: 좁은 칸의 주소는 어디서나 줄이 바뀐다). 엔진(4.26.11~)은 상세주소를 줄마다 보아
 *  "자양로 117, 광진빌라" / "201호" 와 "자양로 117, 101동 10" / "04호" 는 건물번호까지만, "자양로 117," / "광진빌딩 301호 (자양동)" 은 하나도 잡지 않는다.
 *  → 줄바꿈을 빈칸으로 바꾼 글(자리는 같다)에서 한 번 더 찾아 첫 줄의 몫만 받는다. 다음 줄이 상세주소인지는 withAddress 가 다시 정한다.
 *  엔진은 낱말 사이 빈칸을 하나까지만 보고(PDF 의 줄바꿈은 \r\n 두 글자다) 폭 없는 글자는 건너뛴다 → 남는 자리는 폭 없는 글자로.
 *  층·호 다음 줄의 낱말과 엔진이 잘못 아는 옆 칸의 낱말(MISREAD) 앞은 쌍반점으로 끊는다: "3층" / "건물 용도" 와 "1" / "004호 세대원" 을 이으면 엔진이 "3층 건물"·
 *  "300호 세대" 같은 세는 말로 읽고 그 층·호를 상세주소에서 뺀다. 호수 가운데서 줄이 바뀐 뒤쪽 꼴은 tailRe 로는 못 찾는다 */
const FLAT_GAP = new RegExp(`(?:(?<![^\\S\\r\\n])[^\\S\\r\\n]+)?\\r?\\n[^\\S\\r\\n]*|(?<=호)[^\\S\\r\\n](?=${MISREAD.ho})|(?<=층)[^\\S\\r\\n](?=${MISREAD.floor})`, 'g');
function withWrapped(text: string, found: ReturnType<typeof kordocText>, opts: Opts): ReturnType<typeof kordocText> {
  if (!(opts.rules ?? []).includes('address') || !text.includes('\n')) return found;
  const base = trimLines(text, found);
  const flat = text.replace(FLAT_GAP, (gap, at: number) => '\u200b'.repeat(gap.length - 1)
    + (/^[호층](?!제\d|지[하층])[가-힣]/.test(text[at - 1] + text.slice(at + gap.length, at + gap.length + 2)) ? ';' : ' '));
  // 첫 줄이 시·구 이름뿐이면 가릴 것이 없다 ("서울특별시 광진구" / "자양로 117")
  const more = trimLines(text, kordocText(flat, { ...opts, rules: ['address'] })).hits.filter((h) => h.masked !== text.slice(h.index, h.index + h.length));
  const { add, drop } = mergeAddress(text, more, base.hits);
  return add.length ? { ...base, text: applyHits(base.text, add), hits: [...base.hits.filter((b) => !drop.has(b)), ...add].sort((a, b) => a.index - b.index) } : base;
}

export function redactText(text: string, opts: Opts = {}): ReturnType<typeof kordocText> {
  return withLocalPhones(text, withAddress(text, withWrapped(text, kordocText(text, opts), opts), opts), opts) as ReturnType<typeof kordocText>;
}

export function redactMarkdown(markdown: string, opts: Opts = {}): ReturnType<typeof kordocMarkdown> {
  return withLocalPhones(markdown, withAddress(markdown, kordocMarkdown(markdown, opts), opts), opts) as ReturnType<typeof kordocMarkdown>;
}

/** 숫자·줄표: 전각(０-９·－)도. 반각만 보았더니 PDF 글자층이 전각으로 읽히는 번호("０１０-１２３４-" / "５６７８")는 끊긴 곳을 붙이지
 *  못해 가린 사본에 그대로 남고 "0곳" 으로 나갔다 (한 덩이로 붙은 전각 번호는 kordoc 이 가린다) */
const DIGIT = /[\d０-９]/;
const isDash = (c: string | undefined) => c === '-' || c === '－';

/** 글자 읽기(OCR)는 기호 앞뒤를 띄워 읽곤 한다 ("hong @ gaon.example"·"900101 - 1234567"). 그대로 두면 전자우편·번호 규칙이
 *  걸리지 않아 스캔본·양식 칸의 개인정보가 "0곳"으로 나간다 → @ 앞뒤, 숫자 사이 줄표 앞뒤의 띄어쓰기를 뺀 글. at[i] 는 읽은 글에서의 자리 */
export function tighten(text: string, lines = false): { text: string; at: number[] } {
  // lines: 줄바꿈도 붙인다. 좁은 표 칸에서는 번호가 줄표 자리에서 줄이 바뀐다("010-1234-" / "5678") → 그대로 두면 그 번호만 가려지지 않는다
  const gap = (c: string | undefined) => c === ' ' || c === '\t' || (lines && (c === '\n' || c === '\r'));
  let out = '';
  const at: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (gap(text[i])) {
      let j = i;
      while (gap(text[j])) j++;
      const prev = out.at(-1) ?? '';
      const next = text[j] ?? '';
      // 줄을 넘어 붙일 때, 다음 줄이 "- 숫자+세는 말"이면 목록 항목이다 ("총 인원 900101" / "- 1234567명 참석" 을 주민번호로 잇지 않는다).
      // 세는 말이 없으면 번호가 줄표 앞에서 줄이 바뀐 것일 수 있어 잇는다 ("900101" / "- 1234567", "010-1234" / "- 5678")
      const listItem = lines && isDash(next) && /[\n\r]/.test(text.slice(i, j))
        && /^[-－]\s+[\d０-９][\d０-９,，]*\s*(?:명|건|개|회|원|부|매|쪽|일|시간|분|%|퍼센트|위|차|곳|대|권)/.test(text.slice(j, j + 40));
      const joins = listItem ? false : prev === '@' || next === '@'
        || (isDash(next) && DIGIT.test(prev))
        || (isDash(prev) && DIGIT.test(next) && DIGIT.test(out.at(-2) ?? ''));
      if (joins) { i = j - 1; continue; }
    }
    out += text[i];
    at.push(i);
  }
  return { text: out, at };
}

/** 문서 글(마크다운)에서 줄이 바뀌어 끊긴 번호·전자우편을 붙인 글 — 표 칸의 줄바꿈(<br>)과 기호 앞뒤 띄어쓰기·줄바꿈.
 *  표 줄 자체는 건드리지 않는다(칸 사이 | 는 그대로) */
export function joinBroken(markdown: string): string {
  return tighten(markdown.replace(/(?<=[\d０-９@－-])\s*<br\s*\/?>\s*(?=[\d０-９@－-])/gi, '\n'), true).text;
}

/** 글자 읽기로 얻은 글에서 걸린 곳 수 — 읽은 그대로와 끊긴 곳을 붙인 글 가운데 많은 쪽 */
export function countRead(markdown: string, rules: readonly RedactRule[], keep: (s: string) => boolean): number {
  const count = (s: string) => redactMarkdown(s, { rules }).hits.filter((h) => !keep(s.slice(h.index, h.index + h.length))).length;
  const joined = joinBroken(markdown);
  return joined === markdown ? count(markdown) : Math.max(count(markdown), count(joined));
}

/** 칸을 이어 본 줄에서 쓰는 규칙: 번호 규칙만(주소·전자우편·이름은 칸을 이어도 번호를 만들지 않고, 주소 규칙이 가장 비싸다) */
/** 이어 붙여 한 번에 검사하는 표 줄 사이 (숫자·기호가 아닌 글자: 번호가 줄을 넘어 이어지지 않는다) */
const ROW_SEP = '\n가\n';
/** 한 번에 이어 검사하는 표 줄 수 */
const ROWS_PER_CHECK = 50;
const rowRules = (opts: Opts) => (opts.rules ?? DEFAULT_REDACT_RULES).filter((r) => r !== 'address' && r !== 'email' && r !== 'name');

/** 표 줄의 칸을 이어 본 글에서만 걸리는 곳: 칸에 나눠 적은 주민번호·전화번호(| 900101 | - | 1234567 |)·생년월일(| 생년월일 | 1990 | 1 | 1 |). kordoc 은 칸마다 보아 못 잡는다.
 *  index·length 는 마크다운 자리, masked 는 칸 사이 | 와 빈칸은 그대로 두고 번호 글자만 가린 모양(같은 길이) */
export function splitCellHits(markdown: string, opts: Opts = {}): RedactHit[] {
  const maskChar = opts.maskChar || '●';
  const out: RedactHit[] = [];
  type Row = { at0: number; line: string; pos: number[]; tight: ReturnType<typeof tighten>; off: number };
  const rows: Row[] = [];
  let start = 0;
  let off = 0;
  for (const line of markdown.split('\n')) {
    const at0 = start;
    start += line.length + 1;
    if (!/^\s*\|.*\|\s*$/.test(line) || /^\s*\|[\s:|-]+\|\s*$/.test(line)) continue;
    // 칸 사이를 넘는 번호는 숫자가 든 칸이 둘 넘을 때만 생긴다
    if ((line.match(/\|[^|]*\d/g)?.length ?? 0) < 2) continue;
    // 칸 경계 | 와 둘레 빈칸을 빈칸 하나로 접은 글 ("010 1234 5678"). pos 는 접은 글 → 줄 안 자리
    let flat = '';
    const pos: number[] = [];
    for (let i = 0; i < line.length; i++) {
      const gap = line[i] === '|' || line[i] === ' ' || line[i] === '\t';
      if (gap && flat.endsWith(' ')) continue;
      flat += gap ? ' ' : line[i];
      pos.push(i);
    }
    const tight = tighten(flat);
    rows.push({ at0, line, pos, tight, off });
    off += tight.text.length + ROW_SEP.length;
  }
  if (!rows.length) return out;
  // 줄 몇십 개씩 이어 규칙 검사를 한 번에 (줄마다 kordoc 를 부르니 HTML 표 명부에서 가림 시간의 4할이었다. 한 글로 다 이으면
  // kordoc 검사가 걸린 곳 수에 제곱으로 느려져 명부 1만 줄이 더 느렸다). 줄 사이에 숫자가 아닌 글자를 끼워 번호가 줄을 넘어 이어지지
  // 않게 하고, 그래도 넘는 것은 버린다
  const hits: RedactHit[] = [];
  for (let s = 0; s < rows.length; s += ROWS_PER_CHECK) {
    const chunk = rows.slice(s, s + ROWS_PER_CHECK);
    const joined = chunk.map((r) => r.tight.text).join(ROW_SEP);
    // 주민번호·전화번호와 이름표가 있는 생년월일만: 통계 표의 "-"(빈 값) 칸을 이어 보면 숫자 칸이 계좌번호 꼴(110-3456-7890)이 되어 가려졌다
    // 엔진 규칙만 걸고, 그 가운데 국번부터 적은 전화(가림 글자로 시작하는 꼴)는 뺀다: 지역번호 없는 전화는 칸을 이어 보면 통계 표의 빈 값 칸을 사이에 둔
    // 두 수("| 전화 | 3210 | - | 2984 |")가 전화로 가려진다. 엔진이 그런 번호를 스스로 가리게 되어도 같게
    for (const g of kordocText(joined, { ...opts, rules: rowRules(opts), maskChar }).hits) {
      if (g.rule === 'rrn' || g.rule === 'birth' || (g.rule === 'phone' && !g.masked.startsWith(maskChar))) hits.push({ ...g, index: g.index + chunk[0].off });
    }
  }
  for (const g of hits) {
    let lo = 0;
    let hi = rows.length;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (rows[mid].off <= g.index) lo = mid; else hi = mid; }
    const { at0, line, pos, tight, off: base } = rows[lo];
    const h = { ...g, index: g.index - base };
    if (h.index < 0 || h.index + h.length > tight.text.length) continue;
    const at = (k: number) => pos[tight.at[k]];
    const from = at(h.index);
    const to = at(h.index + h.length - 1) + 1;
    if (!line.slice(from, to).includes('|')) continue; // 한 칸 안이면 보통 가리기가 이미 본다
    const chars = line.slice(from, to).split('');
    for (let k = 0; k < h.length; k++) if (h.masked[k] !== tight.text[h.index + k]) chars[at(h.index + k) - from] = maskChar;
    out.push({ rule: h.rule, index: at0 + from, length: to - from, masked: chars.join('') });
  }
  return out;
}

/** 전각 숫자(０-９), 숫자 옆의 전각 줄표(－), 숫자 사이의 전각 빈칸(U+3000)을 반각으로 바꾼 글 (글자 수·자리 그대로). 한 덩이로 적힌
 *  전각 번호는 kordoc 이 가리지만, 우리 쪽에서 이어 보는 규칙(칸에 나눠 적은 번호·줄바꿈으로 갈린 번호·차량번호·전화 열)은 반각만 보아
 *  전각으로 쓴 같은 번호가 그대로 나갔다 → 이 규칙들은 바꾼 글에서 찾고(narrow), 보낼 글에는 원래 글자를 둔다(widen). 줄표는 숫자
 *  (반각·전각) 옆의 것만: 전각 숫자 옆만 보았더니 반각 숫자를 전각 줄표로 이은 "010－1234－" / "5678" 이 갈린 채 나갔고, 통계 표의
 *  빈 값 "－" 까지 바꾸면 반각 문서에서 재어 둔 범위가 달라진다 */
const WIDE = /[０-９－　]/;
const narrow = (s: string): string => (WIDE.test(s)
  ? s.replace(/[０-９]|(?<=[0-9０-９])－|－(?=[0-9０-９])|(?<=[0-9０-９])　(?=[0-9０-９])/g, (c) => (c === '　' ? ' ' : String.fromCharCode(c.charCodeAt(0) - 0xfee0)))
  : s);
/** 반각으로 바꾼 글(probe)에서 찾은 걸림의 가린 꼴을 원래 글(source) 글자로: 가리지 않고 남긴 글자는 원래 글자(전각) 그대로 */
function widen(source: string, probe: string, hits: RedactHit[]): RedactHit[] {
  if (source === probe) return hits;
  return hits.map((h) => {
    if (h.masked.length !== h.length) return h;
    let masked = '';
    for (let k = 0; k < h.length; k++) masked += h.masked[k] === probe[h.index + k] ? source[h.index + k] : h.masked[k];
    return masked === h.masked ? h : { ...h, masked };
  });
}

/** redactMarkdown + 칸에 나눠 적은 번호 (워드·엑셀 가린 사본, 결재 전 점검) */
export function redactMarkdownCells(markdown: string, opts: Opts = {}): ReturnType<typeof kordocMarkdown> {
  const base = redactMarkdown(markdown, opts);
  const probe = narrow(markdown);
  // 칸에 나눠 적은 번호는 마크다운 표 줄과 HTML 표 줄에서 모두 찾는다: 칸을 합친 표는 HTML 로 와서, 마크다운 표만 보았더니 워드·엑셀의
  // 가린 사본에 "주민등록번호 | 900101 | - | 1234567" 이 그대로 남고 남은 곳 0 으로 나갔다
  const split = splitCellHits(probe, opts);
  const rows = split.concat(notOverlapping(htmlRowHits(probe, opts), split));
  const more = notOverlapping(widen(markdown, probe, rows), base.hits);
  if (!more.length) return base;
  return { ...base, text: applyHits(base.text, more), hits: [...base.hits, ...more].sort((a, b) => a.index - b.index) };
}

/** JSON 글자 배열(편집기 AI 의 표 읽기 결과 ["800101","-","1234560"])을 한 표 줄처럼 이어 보아 칸에 나눠 적은 번호.
 *  splitCellHits 와 같은 모양(index·length 는 text 자리, masked 는 번호 글자만 가림). 이스케이프가 든 칸은 자리를 맞출 수 없어 건너뛴다 */
export function jsonRowHits(text: string, opts: Opts = {}): RedactHit[] {
  const out: RedactHit[] = [];
  for (const arr of text.matchAll(/\[\s*"[^"\\\n]*"(?:\s*,\s*"[^"\\\n]*")+\s*\]/g)) {
    const cells = [...arr[0].matchAll(/"([^"]*)"/g)].map((cell) => ({ index: arr.index! + cell.index! + 1, text: cell[1] }));
    for (const h of rowHits(text, cells, opts)) out.push(h);
  }
  return out;
}

const JSON_CELL = '(?:null|"(?:[^"\\\\\\n]|\\\\.)*")';
/** JSON 칸 배열 한 줄. 결과가 길어 잘린 마지막 줄(닫는 ] 없이 줄이 끝남)까지 */
const JSON_ROW = new RegExp(`\\[\\s*${JSON_CELL}(?:\\s*,\\s*${JSON_CELL})*\\s*(?:\\]|(?=,?\\s*(?:\\n|$)))`, 'g');
/** JSON 2차원 칸 배열(편집기 AI 의 read_table 결과)을 마크다운 표로 바꿔 보아 열 머리가 있어야 걸리는 값: 앞 0 빠진 전화·카드·계좌 열.
 *  head(표 맨 위 줄들)와 cells 가 이어지면 한 표다. 표로 낼 때는 가려지는 값이 JSON 으로 낼 때만 그대로 나갔다 */
function jsonGridHits(text: string, opts: Opts): RedactHit[] {
  const out: RedactHit[] = [];
  let md = '';
  /** md 글자마다의 text 자리 (더한 글자는 -1) */
  let map: number[] = [];
  let rows = 0;
  let end = -1;
  const add = (s: string, at = -1) => { for (let k = 0; k < s.length; k++) map.push(at < 0 ? -1 : at + k); md += s; };
  const flush = () => {
    const source = md;
    const pos = map;
    const n = rows;
    md = ''; map = []; rows = 0;
    if (n < 2) return;
    const base = redactMarkdownCells(source, opts).hits;
    for (const h of [...base, ...notOverlapping(cloudExtraHits(source, opts), base)]) {
      const idx: number[] = [];
      for (let k = h.index; k < h.index + h.length; k++) if (pos[k] >= 0 && h.masked[k - h.index] !== source[k]) idx.push(pos[k]);
      if (!idx.length || h.masked.length !== h.length) continue;
      // 걸린 값 전체를 한 곳으로 (앞뒤에 남기는 글자까지): 되돌리기 대응표가 같은 모양으로 찾는다
      const all = pos.slice(h.index, h.index + h.length).filter((x) => x >= 0);
      const from = all[0];
      const to = all[all.length - 1] + 1;
      const chars = text.slice(from, to).split('');
      for (const i of idx) chars[i - from] = opts.maskChar || '●';
      out.push({ rule: h.rule, index: from, length: to - from, masked: chars.join('') });
    }
  };
  for (const m of text.matchAll(JSON_ROW)) {
    if (!/^\s*(?:,|\]\s*,\s*"cells"\s*:\s*\[)\s*$/.test(end < 0 ? '' : text.slice(end, Math.min(m.index, end + 40)))) flush();
    end = m.index + m[0].length;
    const cells = [...m[0].matchAll(new RegExp(JSON_CELL, 'g'))];
    for (const c of cells) {
      add('| ');
      // 칸 안의 | 는 표를 흐트러뜨리지 않게 같은 길이 글자로
      if (c[0] !== 'null') add(c[0].slice(1, -1).replace(/\|/g, '/'), m.index + c.index + 1);
      add(' ');
    }
    add('|\n');
    if (++rows === 1) add(`|${' --- |'.repeat(cells.length)}\n`);
  }
  flush();
  return out;
}

/** 한 줄의 칸들(글 안 자리·칸 글)을 표 줄처럼 이어 보아 칸에 나눠 적은 번호 (자리는 text 기준, 번호 글자만 가림).
 *  keep: 이어 본 줄(raw)의 걸린 글로 받을지 정한다 */
function rowHits(text: string, cells: Array<{ index: number; text: string }>, opts: Opts, keep?: (rule: string, raw: string) => boolean): RedactHit[] {
  const out: RedactHit[] = [];
  // 가짜 표 줄 "| a | b |" 와 그 글자마다의 text 자리 (칸 경계는 -1)
  let line = '|';
  const map: number[] = [-1];
  for (const cell of cells) {
    line += ' '; map.push(-1);
    for (let k = 0; k < cell.text.length; k++) { line += cell.text[k]; map.push(cell.index + k); }
    line += ' |'; map.push(-1, -1);
  }
  for (const h of splitCellHits(line, opts)) {
    if (keep && !keep(h.rule, line.slice(h.index, h.index + h.length))) continue;
    const idx: number[] = [];
    for (let k = h.index; k < h.index + h.length; k++) if (map[k] >= 0 && h.masked[k - h.index] !== line[k]) idx.push(map[k]);
    if (!idx.length) continue;
    const from = idx[0], to = idx[idx.length - 1] + 1;
    const chars = text.slice(from, to).split('');
    for (const i of idx) chars[i - from] = opts.maskChar || '●';
    out.push({ rule: h.rule, index: from, length: to - from, masked: chars.join('') });
  }
  return out;
}

type HtmlCell = { index: number; text: string; head: string };
/** HTML 표(<table>)의 줄마다 칸: 글 안 자리·칸 글·그 열의 머리 칸 글(heads.ts). kordoc 은 칸을 합친 표를 HTML 로 낸다.
 *  합친 칸(colspan·rowspan)은 열 자리를 맞춰 머리를 찾는다. 안쪽 표를 품은 칸은 글 없는 칸으로 두고 안쪽 표를 따로 본다 */
let lastRows: { text: string; rows: HtmlCell[][] } | null = null;
function htmlRows(text: string): HtmlCell[][] {
  // 한 번 가릴 때 같은 글을 세 번 읽는다(전화·카드 열 머리, 칸에 나눠 적은 번호, 갈린 줄 붙여 보기): 마지막 글 하나만 기억한다
  if (lastRows?.text === text) return lastRows.rows;
  const rows = readHtmlRows(text);
  lastRows = { text, rows };
  return rows;
}

function readHtmlRows(text: string): HtmlCell[][] {
  const rows: HtmlCell[][] = [];
  if (!/<t[dhr]\b/i.test(text)) return rows;
  type Table = { track: ReturnType<typeof headTracker>; spans: number[]; row: HtmlCell[] | null; at: HeadCell[]; col: number };
  const open = (): Table => ({ track: headTracker(), spans: [], row: null, at: [], col: 0 });
  const stack: Table[] = [];
  const endRow = (t: Table) => {
    if (!t.row) return;
    for (let k = 0; k < t.spans.length; k++) if (t.spans[k] > 0) t.spans[k]--;
    if (t.row.length) rows.push(t.row);
    for (const [i, head] of t.track(t.at).entries()) t.row[i].head = head;
    t.row = null;
  };
  const close = /<\/t[dh]\s*>|<table\b/gi;
  for (const m of text.matchAll(/<(\/?)(table|tr|td|th)\b([^>]*)>/gi)) {
    const tag = m[2].toLowerCase();
    // <table> 없이 붙여 넣은 칸 조각("<td>010</td><td>1234</td>…")도 한 표·한 줄로 본다
    if (!m[1] && tag !== 'table' && !stack.length) stack.push(open());
    if (!m[1] && (tag === 'td' || tag === 'th') && !stack.at(-1)!.row) Object.assign(stack.at(-1)!, { row: [], at: [], col: 0 });
    const t = stack.at(-1);
    if (tag === 'table') {
      if (!m[1]) { stack.push(open()); continue; }
      if (t) endRow(t);
      stack.pop();
    } else if (tag === 'tr') {
      if (!t) continue;
      endRow(t);
      if (!m[1]) { t.row = []; t.at = []; t.col = 0; }
    } else if (!m[1] && t?.row) {
      while ((t.spans[t.col] ?? 0) > 0) t.col++;
      const span = Math.min(64, Math.max(1, Number(/colspan\s*=\s*"?(\d+)/i.exec(m[3])?.[1] ?? 1)));
      const down = Math.max(1, Number(/rowspan\s*=\s*"?(\d+)/i.exec(m[3])?.[1] ?? 1));
      const index = m.index + m[0].length;
      close.lastIndex = index;
      const end = close.exec(text);
      // 칸 글은 닫는 태그까지. 안쪽 표가 먼저 열리면 글 없는 칸
      const cellText = end && end[0].startsWith('</') ? text.slice(index, end.index) : '';
      t.row.push({ index, text: cellText, head: '' });
      t.at.push({ col: t.col, span, text: cellText });
      for (let k = 0; k < span; k++) t.spans[t.col + k] = down;
      t.col += span;
    }
  }
  for (const t of stack) endRow(t);
  return rows;
}

/** HTML 표 줄의 칸에 나눠 적은 번호 (<td>010</td><td>1234</td><td>5678</td>). 마크다운 표 줄은 splitCellHits 가 본다.
 *  통계 표(엑셀)는 숫자 칸이 이어져 번호 꼴이 된다(실문서: "971011 | 1107155" 가 주민번호로, "1572 | -2064" 가 대표번호로 41곳·3곳):
 *  주민번호는 칸 사이에 줄표가 있거나 그 줄·머리에 "주민"이 있을 때만, 전화는 0·+ 로 시작할 때만 */
function htmlRowHits(text: string, opts: Opts): RedactHit[] {
  return htmlRows(text).filter((r) => r.length > 1).flatMap((r) => {
    const born = opts.rules?.includes('birth') ? htmlBirthHits(text, r, opts) : [];
    const labelled = r.some((c) => RRN_LABEL.test(c.text) || RRN_LABEL.test(c.head));
    // 아래 받는 조건(주민: 이름표·줄표, 전화: 0·+ 로 시작)에 들 수 없는 줄은 규칙 검사를 하지 않는다: 엑셀 통계 표는 줄마다 숫자 칸이라
    // 줄마다 kordoc 를 불러 63차 HTML 표 규칙이 실문서 가림 시간을 16.2초에서 22.9초로 늘렸다
    // 칸을 넘는 번호의 앞 칸은 번호 앞부분으로 끝나고(주민 앞 6자리, 전화 0·+ 로 시작한 숫자) 주민 뒤 칸은 7자리로 시작한다
    const plain = r.map((c) => c.text.replace(/<[^>]*>/g, ' ').trim());
    const rrnPair = plain.some((t) => /\d{6}[\s-]*$/.test(t)) && plain.some((t) => /^[\s-]*\d{7}/.test(t));
    const phoneHead = plain.some((t) => /(?<!\d)(?:\+\d|0\d)[\d\s-]*$/.test(t));
    if (!(rrnPair && (labelled || plain.some((t) => t.includes('-')))) && !phoneHead) return born;
    return [...born, ...rowHits(text, r, opts, (rule, raw) => (rule === 'rrn' ? labelled || raw.includes('-') : rule === 'phone' && /^[0+]/.test(raw)))];
  });
}

const BIRTH_LABEL = /생\s*년\s*월\s*일|출\s*생/;
/** 연·월·일 칸에 나눠 적은 생년월일. 이름표가 그 줄에 없고 열 머리에만 있으면(합친 머리 칸 아래) 이름표를 앞에 둔 줄로 본다. 한글 사본은 엔진이 같은 자리를 가린다 */
function htmlBirthHits(text: string, row: HtmlCell[], opts: Opts): RedactHit[] {
  const said = row.some((c) => BIRTH_LABEL.test(c.text));
  const cells = said ? row : row.filter((c) => BIRTH_LABEL.test(c.head));
  if (cells.length < 2) return [];
  return rowHits(text, said ? cells : [{ index: 0, text: '생년월일' }, ...cells], { ...opts, rules: ['birth'] });
}

/** 마크다운 표(머리 줄 + 나눔 줄 + 칸 줄)와 HTML 표의 칸마다 자리(글 안)·칸 글·그 열의 머리 칸 글 (자리 순) */
function tableCells(markdown: string): Array<{ index: number; text: string; head: string }> {
  // 칸을 합친 표는 kordoc 이 HTML 로 낸다: 연락처 열의 앞 0 빠진 번호가 그 표에서만 가려지지 않았다
  const html = htmlRows(markdown).flat();
  const pipe = pipeCells(markdown);
  return html.length ? [...pipe, ...html].sort((a, b) => a.index - b.index) : pipe;
}

function pipeCells(markdown: string): Array<{ index: number; text: string; head: string }> {
  const out: Array<{ index: number; text: string; head: string }> = [];
  const lines = markdown.split('\n');
  const isRow = (l: string) => /^\s*\|.*\|\s*$/.test(l);
  const isSep = (l: string) => /^\s*\|(?:\s*:?-{3,}:?\s*\|)+\s*$/.test(l);
  const cells = (l: string) => {
    const bars: number[] = [];
    for (let i = 0; i < l.length; i++) if (l[i] === '|' && l[i - 1] !== '\\') bars.push(i);
    return bars.slice(0, -1).map((b, k) => ({ from: b + 1, text: l.slice(b + 1, bars[k + 1]) }));
  };
  let start = 0;
  const starts = lines.map((l) => { const s = start; start += l.length + 1; return s; });
  for (let i = 0; i + 1 < lines.length; i++) {
    if (!isRow(lines[i]) || !isSep(lines[i + 1])) continue;
    const track = headTracker();
    const headsOf = (row: Array<{ text: string }>) => track(row.map((c, col) => ({ col, span: 1, text: c.text })));
    headsOf(cells(lines[i]));
    let j = i + 2;
    for (; j < lines.length && isRow(lines[j]); j++) {
      const row = cells(lines[j]);
      const heads = headsOf(row);
      for (const [k, c] of row.entries()) out.push({ index: starts[j] + c.from, text: c.text, head: heads[k] });
    }
    i = j - 1;
  }
  return out;
}

// 전화 열의 일반 숫자 칸: 엑셀은 앞 0 이 빠진 숫자로 준다(1023456789). 명부 여러 장 만들기(template formatCell)가 010-… 로
// 고쳐 쓰는 것과 같은 규칙(머리 칸이 전화·연락처·휴대폰·핸드폰·팩스, 8자리는 서울 02 만)으로 보고 앞에 0 을 붙여 전화 규칙에 대 본다
const PHONE_HEAD = /(전화|연락처|휴대폰|핸드폰|팩스)/;
/** 전화를 세거나 값을 매긴 열("전화 상담 건수"·"전화 요금")은 번호 열이 아니다 */
const PHONE_HEAD_NOT = /(건수|횟수|요금|금액|비용|시간|수량|통화량|\(원\))/;
const PHONE_NO_ZERO = /^(?:2\d{7,8}|[13-7]\d{8,9})$/;
// 카드번호 4-4-4-4 (빈칸이나 줄표로 같게 띄움). 카드번호 검사(룬)에 맞는 것은 kordoc 이 이름표 없이 가리고,
// 여기서는 검사에 안 맞아도 앞(같은 줄 40자 안)이나 그 열 머리 칸에 "카드"가 있을 때만 가린다
const CARD4 = /(?<![\w-])(\d{4})([- ])(\d{4})\2(\d{4})\2(\d{4})(?![\w-])(?![- ]\d)/g;
/** 붙여 쓴 16자리 (이름표 있을 때만, 룬 검사에 맞으면 kordoc 이 이미 가린다) */
const CARD16 = /(?<![\w-])(\d{4})(\d{8})(\d{4})(?![\w-])/g;
const CARD_LABEL = /카\s*드/;
// 글로 풀어 쓴 전자우편 "hong [at] korea [dot] kr" (kordoc 은 @·(at) 꼴만 본다). 아이디 첫 글자만 남기고 가린다
const EMAIL_SPELLED = /(?<![\w.%+-])([A-Za-z0-9][\w.%+-]*)(\s*[[({]\s*(?:at|골뱅이)\s*[\])}]\s*)([A-Za-z0-9-]+(?:\s*(?:[[({]\s*(?:dot|점)\s*[\])}]|\.)\s*[A-Za-z0-9-]+)+)/gi;
// 주민등록번호 13자리를 붙여 쓰거나 빈칸으로 띄운 꼴. kordoc 은 이 꼴을 바로 앞(같은 칸·40자)에 "주민번호·주민등록·생년월일" 이름표가
// 있을 때만 가려 "주민 9001011234567"·이름표 없는 명부 칸이 그대로 나갔다. 외부 AI 로 보낼 글만:
//  - 같은 줄이나 그 열 머리 칸에 "주민"이 있으면 줄표·점으로 띄운 꼴까지 날짜를 보지 않고 가린다
//  - 이름표가 없으면 앞 6자리가 있을 수 있는 생년월일이고 성별 자리가 1~8 일 때만(검증 숫자는 보지 않는다: 2020년 10월 뒤
//    발급 번호는 뒤 자리가 임의 번호라 맞지 않는 것도 있을 수 있다). 같은 줄 앞이나 열 머리에 다른 번호 이름표(법인·사업자·계좌·카드·
//    문서번호 등)가 있으면 그 번호로 본다
const RRN13 = /(?<![\w@.-])(\d{6})( {0,2}- {0,2}|[  .·/~_]{0,2})(\d{7})(?![\w@-])(?![.·/~]\d)/g;
const RRN_LABEL = /주\s*민/;
const OTHER_NO_LABEL = /법\s*인|사\s*업\s*자|계\s*좌|예\s*금|은\s*행|카\s*드|문\s*서|접\s*수|관\s*리|일\s*련|고\s*유|코\s*드|바\s*코\s*드|주\s*문|송\s*장|운\s*송|등\s*기|과\s*제|사\s*건|ISBN|ISSN/i;
/** 있을 수 있는 생년월일(앞 6자리)과 성별 자리(1·2·5·6 은 1900년대, 3·4·7·8 은 2000년대, 올해까지) */
function birthOk(front: string, gender: string): boolean {
  const g = Number(gender);
  if (g < 1 || g > 8) return false;
  const year = (g === 3 || g === 4 || g === 7 || g === 8 ? 2000 : 1900) + Number(front.slice(0, 2));
  const month = Number(front.slice(2, 4));
  const day = Number(front.slice(4, 6));
  if (year > new Date().getFullYear() || month < 1 || month > 12 || day < 1) return false;
  return day <= new Date(year, month, 0).getDate();
}

/** kordoc·주소 규칙 밖에서 외부 AI 로 보낼 글만 더 가리는 곳: 전화 열의 앞 0 빠진 숫자, 이름표 달린 카드번호, 붙여 쓴 주민번호,
 *  글로 풀어 쓴 전자우편 */
function cloudExtraHits(text: string, opts: Opts): RedactHit[] {
  const rules = opts.rules ?? DEFAULT_REDACT_RULES;
  const maskChar = opts.maskChar || '●';
  const out: RedactHit[] = [];
  const phone = rules.includes('phone');
  const card = rules.includes('card');
  const rrn = rules.includes('rrn');
  const email = rules.includes('email');
  if (!phone && !card && !rrn && !email) return out;
  const cells = tableCells(text);
  // 칸은 자리 순: 이분 찾기 (명부 1만 줄에서 칸마다 다 훑지 않게)
  const cellAt = (at: number) => {
    let lo = 0;
    let hi = cells.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cells[mid].index <= at) lo = mid + 1; else hi = mid; }
    return lo > 0 && at < cells[lo - 1].index + cells[lo - 1].text.length ? cells[lo - 1] : undefined;
  };
  if (rrn) {
    for (const m of text.matchAll(RRN13)) {
      const at = m.index;
      const end = at + m[0].length;
      const from = text.lastIndexOf('\n', at - 1) + 1;
      const to = text.indexOf('\n', end);
      const before = text.slice(Math.max(from, at - 200), at);
      const line = before + text.slice(end, to < 0 ? Math.min(text.length, end + 200) : Math.min(to, end + 200));
      const head = cellAt(at)?.head ?? '';
      const labelled = RRN_LABEL.test(line) || RRN_LABEL.test(head);
      // 밑줄로 이은 꼴("900101_1234567")은 붙여 쓴 꼴처럼 생년월일·성별 자리로 본다(63차: 이름표가 없으면 그대로 나갔다)
      if (!labelled && (/-/.test(m[2]) || /[.·/~]/.test(m[2]) || !birthOk(m[1], m[3][0]) || OTHER_NO_LABEL.test(before.slice(-40)) || OTHER_NO_LABEL.test(head))) continue;
      if (/^(\d)\1*$/.test(m[1] + m[3])) continue;
      out.push({ rule: 'rrn', index: at, length: m[0].length, masked: `${m[1]}${m[2]}${maskChar.repeat(7)}` });
    }
  }
  if (phone) {
    for (const c of cells) {
      const t = c.text.trim();
      const head = c.head.replace(/\s+/g, '');
      if (!PHONE_NO_ZERO.test(t) || !PHONE_HEAD.test(head) || PHONE_HEAD_NOT.test(head)) continue;
      const h = kordocText(`0${t}`, { rules: ['phone'], maskChar }).hits[0];
      if (h?.index === 0 && h.length === t.length + 1) out.push({ rule: 'phone', index: c.index + c.text.indexOf(t), length: t.length, masked: h.masked.slice(1) });
    }
  }
  if (card) {
    for (const m of text.matchAll(CARD4)) {
      const at = m.index;
      const line = text.slice(Math.max(0, at - 40), at);
      const cell = cellAt(at);
      if (/^(\d)\1*$/.test(m[1] + m[3] + m[4] + m[5])) continue;
      if (!CARD_LABEL.test(line.slice(line.lastIndexOf('\n') + 1)) && !CARD_LABEL.test(cell?.head ?? '')) continue;
      const sep = m[2];
      out.push({ rule: 'card', index: at, length: m[0].length, masked: `${m[1]}${sep}${maskChar.repeat(4)}${sep}${maskChar.repeat(4)}${sep}${m[5]}` });
    }
    for (const m of text.matchAll(CARD16)) {
      const at = m.index;
      const line = text.slice(Math.max(0, at - 40), at);
      if (/^(\d)\1*$/.test(m[0])) continue;
      if (!CARD_LABEL.test(line.slice(line.lastIndexOf('\n') + 1)) && !CARD_LABEL.test(cellAt(at)?.head ?? '')) continue;
      out.push({ rule: 'card', index: at, length: 16, masked: `${m[1]}${maskChar.repeat(8)}${m[3]}` });
    }
  }
  if (email) {
    for (const m of text.matchAll(EMAIL_SPELLED)) {
      if (m[1].length < 2) continue;
      out.push({ rule: 'email', index: m.index, length: m[1].length, masked: m[1][0] + maskChar.repeat(m[1].length - 1) });
    }
  }
  return out;
}

/** 다른 모양 숫자 → 0~9: 아라비아·페르시아 숫자, 수학 숫자(굵은·겹선 등), 동그라미 숫자 */
function digitOf(cp: number): number | undefined {
  if (cp >= 0x660 && cp <= 0x669) return cp - 0x660;
  if (cp >= 0x6f0 && cp <= 0x6f9) return cp - 0x6f0;
  if (cp >= 0x1d7ce && cp <= 0x1d7ff) return (cp - 0x1d7ce) % 10;
  if (cp === 0x24ea || cp === 0x24ff) return 0;
  for (const start of [0x2460, 0x2776, 0x2780, 0x278a]) if (cp >= start && cp <= start + 8) return cp - start + 1;
  return undefined;
}
/** 숫자 옆에 오면 0 으로 보는 글자: 키릴·그리스 О·о */
const O_LIKE = new Set([0x41e, 0x43e, 0x39f, 0x3bf]);
const ODD_DIGIT = /[٠-٩۰-۹①-⑨⓪⓿❶-❾➀-➈➊-➒ОоΟο\u{1D7CE}-\u{1D7FF}]/u;
/** 한글로 읽어 쓴 숫자("공일공 일이삼사 오육칠팔"·"영일영"): 숫자 글자만 세 자 넘게 이어진 낱말(앞뒤가 한글이 아님)일 때만 숫자로 본다 */
const KO_DIGIT: Record<string, number> = { 공: 0, 영: 0, 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 칠: 7, 팔: 8, 구: 9 };
const KO_RUN = /(?<![가-힣])[공영일이삼사오육칠팔구]{3,}(?![가-힣])/g;
/** JSON 글의 숫자·줄표·점·빈칸 이스케이프("010-1234-5678"): 그 글자 하나로 본다 */
const FOLDABLE = new RegExp(`${ODD_DIGIT.source}|${KO_RUN.source}|\\\\u00(?:3\\d|2[dDbBeE0])`, 'u');
const foldable = (s: string) => FOLDABLE.test(s);

/** 다른 모양으로 쓴 번호: 다른 모양 숫자("٠١٠-١٢٣٤-٥٦٧٨"·"𝟎𝟏𝟎-…"·"⓪①⓪-…"·"О10-…"), 한글로 읽어 쓴 숫자, JSON 이스케이프.
 *  0~9 와 기호로 바꾼 글에서 번호 규칙에 걸리고 그 자리에 바꾼 글자가 든 것만. 보낼 글은 원래 글자를 두고 가린 자리만 ●
 *  (글자 하나가 UTF-16 두 칸이면 ● 둘, 이스케이프 "1" 이면 ● 여섯: 자리 길이를 맞춘다) */
function oddDigitHits(source: string, opts: Opts): RedactHit[] {
  if (!foldable(source)) return [];
  // 줄마다 본다: 동그라미 숫자 글머리("① 개요")는 흔해서 문서 전체를 다시 가려 보면 느리다
  const out: RedactHit[] = [];
  let start = 0;
  for (const line of source.split('\n')) {
    const at0 = start;
    start += line.length + 1;
    if (foldable(line)) for (const h of oddLineHits(line, opts)) out.push({ ...h, index: h.index + at0 });
  }
  return out;
}

function oddLineHits(source: string, opts: Opts): RedactHit[] {
  const maskChar = opts.maskChar || '●';
  // 한 칸 = 원래 글의 한 조각(글자 하나·이스케이프 하나)과 바꾼 글자(d: 숫자, sym: 기호)
  const chars: Array<{ ch: string; at: number; d?: number; sym?: string }> = [];
  const ko = new Set<number>();
  for (const m of source.matchAll(KO_RUN)) for (let k = 0; k < m[0].length; k++) ko.add(m.index + k);
  for (let i = 0; i < source.length;) {
    const esc = source[i] === '\\' ? /^\\u00(?:3\d|2[dDbBeE0])/.exec(source.slice(i, i + 6)) : null;
    if (esc) {
      const c = String.fromCharCode(parseInt(esc[0].slice(2), 16));
      chars.push({ ch: esc[0], at: i, ...(/\d/.test(c) ? { d: Number(c) } : { sym: c }) });
      i += 6;
      continue;
    }
    const ch = String.fromCodePoint(source.codePointAt(i)!);
    chars.push({ ch, at: i, d: ko.has(i) ? KO_DIGIT[ch] : digitOf(ch.codePointAt(0)!) });
    i += ch.length;
  }
  const digitish = (c?: { ch: string; d?: number }) => !!c && (c.d !== undefined || (c.ch >= '0' && c.ch <= '9'));
  for (const [k, c] of chars.entries()) if (O_LIKE.has(c.ch.codePointAt(0)!) && (digitish(chars[k - 1]) || digitish(chars[k + 1]))) c.d = 0;
  // 바꾼 글자가 다른 숫자와 붙어(사이에 줄표·점·빈칸 하나까지) 번호를 이룰 때만 더 본다
  const sep = (c?: { ch: string; sym?: string }) => /^[-. ]$/.test(c?.sym ?? c?.ch ?? '');
  const near = (k: number, s: number) => digitish(chars[k + s]) || (sep(chars[k + s]) && digitish(chars[k + 2 * s]));
  if (!chars.some((c, k) => (c.d !== undefined || c.sym !== undefined) && (near(k, -1) || near(k, 1)))) return [];
  // 바꾼 글의 한 칸(UTF-16)마다 원래 자리·길이·바꾼 글자인지
  let folded = '';
  const map: Array<{ at: number; w: number; odd: boolean }> = [];
  for (const c of chars) {
    if (c.d !== undefined || c.sym !== undefined) { folded += c.sym ?? String(c.d); map.push({ at: c.at, w: c.ch.length, odd: true }); continue; }
    folded += c.ch;
    for (let k = 0; k < c.ch.length; k++) map.push({ at: c.at + k, w: 1, odd: false });
  }
  const rules = (opts.rules ?? DEFAULT_REDACT_RULES).filter((r) => r !== 'address' && r !== 'email' && r !== 'name');
  const hits = [...kordocText(folded, { rules, maskChar }).hits, ...cloudExtraHits(folded, { ...opts, rules })];
  const out: RedactHit[] = [];
  for (const h of hits) {
    const span = map.slice(h.index, h.index + h.length);
    if (!span.some((m) => m.odd)) continue;
    const same = h.masked.length === h.length ? (k: number) => h.masked[k] === folded[h.index + k] : (k: number) => !/\d/.test(folded[h.index + k]);
    const masked = span.map((m, k) => (same(k) ? source.slice(m.at, m.at + m.w) : maskChar.repeat(m.w))).join('');
    const last = span[span.length - 1];
    out.push({ rule: h.rule, index: span[0].at, length: last.at + last.w - span[0].at, masked });
  }
  return out;
}

/** 번호 규칙의 앞뒤 조건(\w)에 밑줄과 영문이 들어, 밑줄로 이은 파일 이름("신청서_홍길동_900101-1234567.hwpx")과 "Tel010-1234-5678" 이
 *  통째로 나갔다. 파일 이름은 늘 함께 보낸다 → 밑줄과 번호 앞 영문 한 글자를 빈칸으로 바꾼 글에서 더 걸리는 곳(사본 이름의 maskName 과
 *  같은 방법, 자리가 그대로다). 바꾼 글자에 닿은 곳만 받고, 보낼 글에는 원래 글자를 둔다. 띄어 쓴 차량번호도 본다: JSON 칸의 줄바꿈 뒤
 *  "차량 목록\n12가 3456" 을 엔진은 앞 글자에 붙은 수로 본다 */
const GLUED_LETTER = /(?<=(?<![A-Za-z0-9-])[A-Za-z]{0,9})[A-Za-z](?=0\d{1,2}[-. )]\d{3,4}[-. ]\d{4}(?!\d)|\d{6}-\d{7}(?!\d)|\d{2,3}\s?[가-힣]\s\d{4}(?!\d))/g;
function gluedHits(source: string, opts: Opts): RedactHit[] {
  // 밑줄이나 영문에 닿은 숫자가 든 줄만
  const starts: number[] = [];
  const lines: string[] = [];
  let at = 0;
  for (const line of source.split('\n')) {
    if (/_/.test(line) ? /[\d@]/.test(line) : /[A-Za-z]\d/.test(line) && line.search(GLUED_LETTER) >= 0) { starts.push(at); lines.push(line); }
    at += line.length + 1;
  }
  const maskChar = opts.maskChar || '●';
  const out: RedactHit[] = [];
  for (const [i, line] of lines.entries()) {
    const probe = line.replace(/_/g, ' ').replace(GLUED_LETTER, ' ');
    if (probe === line) continue;
    const base = redactText(probe, { ...opts, maskChar }).hits;
    for (const h of [...base, ...notOverlapping(cloudExtraHits(probe, opts), base)]) {
      const end = h.index + h.length;
      const a = Math.max(0, h.index - 1);
      if (h.masked.length !== h.length || line.slice(a, end + 1) === probe.slice(a, end + 1)) continue;
      // 주소창 글의 13자리 관리번호("cntntsId=CNTNTS_0000001234567")는 생년월일 꼴이 아니다 (실문서)
      const digits = probe.slice(h.index, end).replace(/\D/g, '');
      if (h.rule === 'rrn' && !birthOk(digits.slice(0, 6), digits[6])) continue;
      const masked = [...h.masked].map((c, k) => (c === probe[h.index + k] ? line[h.index + k] : maskChar)).join('');
      out.push({ rule: h.rule, index: starts[i] + h.index, length: h.length, masked });
    }
  }
  return out;
}

/** 줄이 바뀐 자리: 표 칸 안 줄바꿈(<br>), JSON 글의 \n, 실제 줄바꿈(한글 강제 줄바꿈은 문서 읽기에서 실제 줄바꿈으로 온다). 앞뒤 빈칸까지 */
const BREAK = /[ \t]*(?:<br\s*\/?>|\\n|\r?\n)[ \t]*/gi;
/** 붙여 볼 자리. ways = 붙일 때 넣을 글(차례대로 해 봄), rules = 붙인 글에서 이 규칙이 그 자리를 넘어 걸려야 붙인다(없으면 아무 규칙) */
type Gap = { from: number; to: number; ways: string[]; rules?: readonly string[]; joined?: string };

function gapsOf(text: string): Gap[] {
  const out: Gap[] = [];
  for (const m of text.matchAll(BREAK)) {
    const from = m.index;
    const to = from + m[0].length;
    const before = text.slice(Math.max(0, from - 64), from);
    const after = text.slice(to, to + 16);
    const p = before.at(-1) ?? '';
    const n = after[0] ?? '';
    // 전자우편: @ 앞뒤에서 갈림("hong<br>@gaon.go.kr"), @ 뒤 도메인의 점 앞뒤에서 갈림("hong@gaon.⏎go.kr")
    const domain = ((p === '.' && /[A-Za-z0-9]/.test(n)) || (/[A-Za-z0-9]/.test(p) && n === '.')) && /[\w.%+-]@[A-Za-z0-9.-]*$/.test(before);
    if (p === '@' || n === '@' || domain) out.push({ from, to, ways: [''], rules: ['email'] });
    // 줄표 자리에서 갈린 번호("010-1234-⏎5678", "900101⏎-1234568"). "- 항목" 목록 줄은 줄표 뒤가 빈칸이라 보지 않는다
    else if ((/\d-$/.test(before) && /^\d/.test(after)) || (/\d$/.test(before) && /^-\d/.test(after))) out.push({ from, to, ways: [''] });
    // 숫자와 숫자 사이: 번호 꼴(전화 3·4·4, 주민 6·7, 카드)로 이어질 때만. 번호 안에 줄표·빈칸이 있으면 같은 것으로 이어 본다("010 2345⏎6789")
    else if (/\d$/.test(before) && /^\d/.test(after)) {
      const run = `${/\d[\d -]*$/.exec(before)?.[0] ?? ''}|${/^[\d -]*\d/.exec(after)?.[0] ?? ''}`;
      const sep = /\d-\d/.test(run) ? '-' : /\d \d/.test(run) ? ' ' : '';
      out.push({ from, to, ways: sep ? [sep, ''] : [''], rules: ['rrn', 'phone', 'card'] });
    }
  }
  return out;
}

/** hits 가운데 rules 에 든 것이 [p, q) 를 덮고 그 앞뒤 글자까지 걸치는지 (자리 순 + 앞에서부터 가장 먼 끝으로 이분 찾기) */
function crossing(hits: RedactHit[]): (p: number, q: number) => boolean {
  const sorted = [...hits].sort((a, b) => a.index - b.index);
  const far: number[] = [];
  let f = -Infinity;
  for (const h of sorted) { f = Math.max(f, h.index + h.length); far.push(f); }
  return (p, q) => {
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid].index < p) lo = mid + 1; else hi = mid; }
    return lo > 0 && far[lo - 1] > q;
  };
}

/** 줄이 바뀌어 갈린 번호·전자우편을 붙인 글. 붙여 본 글에서 가릴 것이 그 자리를 넘어 걸릴 때만 붙이고, 아니면 원래 글(줄바꿈 그대로)로 둔다:
 *  숫자 사이 줄바꿈을 다 지웠더니 칸 안 두 줄 "12⏎30"·"2026-10-01⏎2026-10-05"·"1,000⏎2,000" 이 "1230"·"2026-10-012026-10-05" 로 나갔다 */
function joinBreaks(text: string, opts: Opts, probe = text): string {
  // probe: 전각 숫자를 반각으로 바꾼 같은 길이의 글. 갈린 자리는 거기서 찾고, 붙인 글은 원래 글자로 만든다
  const gaps = gapsOf(probe);
  if (!gaps.length) return text;
  const rules = opts.rules ?? DEFAULT_REDACT_RULES;
  for (let pass = 0; pass < 2; pass++) {
    const todo = gaps.filter((g) => g.joined === undefined && g.ways[pass] !== undefined && (!g.rules || g.rules.some((r) => rules.includes(r as RedactRule))));
    if (!todo.length) break;
    const trying = new Set(todo);
    let trial = '';
    let i = 0;
    const at = new Map<Gap, number>();
    for (const g of gaps) {
      const w = g.joined ?? (trying.has(g) ? g.ways[pass] : undefined);
      if (w === undefined) continue;
      trial += probe.slice(i, g.from);
      at.set(g, trial.length);
      trial += w;
      i = g.to;
    }
    trial += probe.slice(i);
    const hits = [...redactMarkdown(trial, opts).hits, ...cloudExtraHits(trial, opts)];
    const any = crossing(hits);
    const email = crossing(hits.filter((h) => h.rule === 'email'));
    const number = crossing(hits.filter((h) => h.rule === 'rrn' || h.rule === 'phone' || h.rule === 'card'));
    for (const g of todo) {
      const p = at.get(g)!;
      const w = g.ways[pass];
      const check = !g.rules ? any : g.rules.includes('email') ? email : number;
      if (check(p, p + w.length)) g.joined = w;
    }
  }
  let out = '';
  let i = 0;
  for (const g of gaps) {
    if (g.joined === undefined) continue;
    out += text.slice(i, g.from) + g.joined;
    i = g.to;
  }
  return out + text.slice(i);
}

/** 글에 든 그림 바이트 (마크다운 ![](data:…)·<img src="data:…">) */
const DATA_URI = /data:image\/[\w.+-]+;base64,[A-Za-z0-9+/=]+/gi;

/** 외부 AI 로 보낼 글 가리기. 문서 가리기·결재 전 점검과 같은 범위:칸에 나눠 적은 번호(마크다운·HTML 표, JSON 칸 배열)와
 *  줄바꿈(칸 안 <br>, JSON 의 \n, 강제 줄바꿈)으로 갈린 번호·전자우편·주소, 전화 열의 앞 0 빠진 숫자, 이름표 달린 카드번호까지.
 *  갈린 곳은 가릴 것이 걸칠 때만 붙인 글로 보낸다(되돌리기 대응표도 같은 글로 만든다) */
export function redactForCloud(text: string, opts: Opts = {}): ReturnType<typeof kordocMarkdown> & { source: string } {
  const o: Opts = { ...opts, breaks: true };
  // 폭 없는 글자(U+200B 등)는 빼고 본다: 번호 사이에 끼면 "010-1234-​5678" 이 어느 규칙에도 안 걸려 그대로 나갔다.
  // 보낼 글·되돌리기 대응표(source)·걸린 자리가 모두 뺀 글 기준이라 자리가 어긋나지 않는다(보이지 않는 글자라 뜻은 그대로)
  // 글에 든 그림(data URI)은 짧은 표지로: kordoc 은 data:image 가 든 줄을 통째로 건너뛰어 같은 줄의 전화·전자우편이 그대로 나갔다
  // (외부 AI 에는 쓸모없는 긴 글이기도 하다)
  const clean = text.replace(INVISIBLE, '').replace(DATA_URI, '(그림)');
  const source = joinBreaks(clean, o, narrow(clean));
  // 전각 숫자로 쓴 번호: 아래 우리 규칙은 반각으로 바꾼 글(probe, 자리 그대로)에서 찾고 가린 꼴만 원래 글자로 되돌린다(widen)
  const probe = narrow(source);
  const base = redactMarkdownCells(source, o);
  // 칸에 나눠 적은 번호: JSON 칸 배열 (표 줄은 redactMarkdownCells 가 본다)
  const rows = notOverlapping(jsonRowHits(probe, o), base.hits);
  const more = [...rows, ...notOverlapping(cloudExtraHits(probe, o), [...base.hits, ...rows])];
  // 다른 모양 숫자로 쓴 번호 (아라비아·수학·동그라미 숫자, 숫자 옆 키릴 О)
  // 펼쳐 넘기지 않는다: 걸린 곳이 12만 곳쯤을 넘으면 인자 한도로 영어 스택 넘침이었다(64차, CSV 글 보기와 같은 꼴)
  for (const h of notOverlapping(jsonGridHits(probe, o), [...base.hits, ...more])) more.push(h);
  for (const h of notOverlapping(gluedHits(probe, o), [...base.hits, ...more])) more.push(h);
  for (const h of notOverlapping(oddDigitHits(probe, o), [...base.hits, ...more])) more.push(h);
  if (!more.length) return { ...base, source };
  const added = widen(source, probe, more);
  return { ...base, text: applyHits(base.text, added), hits: [...base.hits, ...added].sort((a, b) => a.index - b.index), source };
}

/** end 가 엔진이 가린 주소의 괄호 참고항목 끝("●●● ●●● (●●●, ●●●●●)")인가: 괄호 안이 가림 글자·빈칸·쉼표뿐이고 여는 괄호 앞도 가림 글자.
 *  "●)" 만 보았더니 이름·주민등록번호가 가려진 괄호("동대표(홍●●) 101동"·"(주민등록번호 900101-●●●●●●●) 2호 서식") 뒤의 동·호를
 *  주소로 가렸다 */
function maskedAddressParen(text: string, end: number, maskChar: string): boolean {
  const open = text.lastIndexOf('(', end - 1);
  if (open < 0 || end - open > 40) return false;
  const inner = text.slice(open + 1, end - 1).split(maskChar).join('');
  return /^[\s,]*$/.test(inner) && text.slice(Math.max(0, open - 4), open).trimEnd().endsWith(maskChar);
}

/** 엔진이 가린 주소(시·군·구 이름 뒤가 가림 글자·빈칸·쉼표·줄표뿐)가 끝난 자리. 이름("홍●●")·번호("900101-●●●●●●●") 뒤는 아니다 */
const MASKED_END = /(?<=[가-힣](?:시|군|구|도)[ \t]+)([^\s가-힣A-Za-z0-9<>|()][^\n가-힣A-Za-z0-9<>|()]*)/g;
/** 가림 글자가 한글 한 글자("모"·"공")이면 위 식은 가린 주소를 글로 본다: 가림 글자로 시작해 가림 글자·빈칸·쉼표·줄표만 이어진 것을 찾는다
 *  (영문·숫자 가림 글자는 엔진이 받지 않는다). 못 알아보면 둘째 줄의 동·호가 가린 사본에 남고 남은 곳 0 으로 나갔다 */
const maskedEnd = (maskChar: string) => (/[가-힣]/.test(maskChar) ? new RegExp(`(?<=[가-힣](?:시|군|구|도)[ \\t]+)(${maskChar}(?:${maskChar}|[ \\t,-])*)`, 'g') : MASKED_END);

/** 가린 주소의 다음 줄이 가림 글자뿐인가: 엔진이 둘째 줄의 동·호까지 가린 꼴("●●● ●●●<br>●●●● ●●●●<br>(자양동, 광진아파트)").
 *  그 줄의 끝도 주소가 끝난 자리다. 첫 줄 끝만 보면 셋째 줄의 괄호 참고항목이 가린 한글 사본에 그대로 남는다 */
const maskedLine = (maskChar: string) => new RegExp(`[ \\t,]*<br\\s*/?>(?:[ \\t,-]*${maskChar.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})+(?=[ \\t,]*(?:<br|\\||\\(|\\n|$))`, 'iy');

/** kordoc 주소 규칙이 못 잡는 주소만 (같은 글에서 kordoc 이 잡은 곳과 겹치면 뺀다).
 *  tail: 이미 센 주소(엔진이 가렸거나 여기서 찾은 것)의 괄호 뒤에 이어진 상세주소. 마저 가리되 건수에는 더하지 않는다.
 *  owner: 그 앞 주소가 이 글에 가려지지 않은 채 있을 때 그 걸림 (남길 글 판정을 한 주소로 하려고) */
export function missedAddressHits(text: string, maskChar = '●'): Array<RedactHit & { tail?: true; owner?: RedactHit }> {
  const base = kordocMarkdown(text, { rules: ['address'], maskChar }).hits;
  const probe = narrow(text);
  // 칸 안 줄바꿈(<br>)을 넘는 주소도: 엔진은 칸 안 줄(문단)마다 보아 둘째 줄의 동·호가 가린 사본에 남았다
  const extra = notOverlapping(widen(text, probe, extraAddressHits(probe, maskChar, true)), base);
  // 엔진이 잡은 주소 뒤의 상세주소(보낼 글·글 파일 사본과 같은 판정 detailAfter): 엔진이 이 글에서 찾은 주소가 끝난 자리와,
  // 엔진이 이미 가린 자리 뒤 (가린 사본에서는 앞 주소가 걸리지 않는다). 끝 자리 → 그 자리에서 끝난 주소 걸림(owner). 이미 가린 자리는 걸림이 없다
  const ends = new Map<number, RedactHit | undefined>();
  for (const h of base) ends.set(h.index + h.length, h);
  const shut = `${maskChar})`;
  for (let i = text.indexOf(shut); i >= 0; i = text.indexOf(shut, i + 1)) if (maskedAddressParen(text, i + shut.length, maskChar) && !ends.has(i + shut.length)) ends.set(i + shut.length, undefined);
  // 엔진이 가린 주소("광진구 ●●● ●●●")가 끝난 자리 (같은 줄의 괄호 참고항목, 줄이 바뀐 뒤의 동·호)
  // 끝은 마지막 가림 글자 바로 뒤: 그 뒤의 빈칸·쉼표는 detailAfter 가 원문에서와 같은 규칙으로 건너뛴다
  const nextLine = maskedLine(maskChar);
  for (const m of text.matchAll(maskedEnd(maskChar))) {
    let end = m.index + m[0].lastIndexOf(maskChar) + maskChar.length;
    if (!m[1].includes(maskChar)) continue;
    if (!ends.has(end)) ends.set(end, undefined);
    for (nextLine.lastIndex = end; nextLine.test(text);) {
      end = nextLine.lastIndex;
      if (!ends.has(end)) ends.set(end, undefined);
    }
  }
  const tails = [...ends].flatMap(([end, owner]) => {
    const d = detailAfter(probe, end, true);
    if (!d) return [];
    const masked = maskOf(text.slice(d.from, d.to), maskChar);
    // 이미 다 가려진 자리(가림 글자가 한글일 때의 가린 괄호)는 더 가릴 것이 없다
    return masked === text.slice(d.from, d.to) ? [] : [{ rule: 'address' as const, index: d.from, length: d.to - d.from, masked, tail: true as const, ...(owner ? { owner } : {}) }];
  });
  if (!tails.length) return extra;
  return [...extra, ...notOverlapping(tails, [...base, ...extra])].sort((a, b) => a.index - b.index);
}

/** 엔진이 가린 글을 줄마다 원본 줄로 되돌린다(원본에서 글자만 가린 줄일 때). 길이와 자리는 text 와 같다. 줄 수가 다르면 견줄 수 없어 text 그대로 */
function unmasked(text: string, orig: string, maskChar: string): string {
  const lines = text.split('\n');
  const raw = orig.split('\n');
  if (lines.length !== raw.length) return text;
  const fits = (a: string, b: string) => {
    if (a.length !== b.length) return false;
    for (let k = 0; k < a.length; k++) if (a[k] !== b[k] && a[k] !== maskChar) return false;
    return true;
  };
  return lines.map((line, i) => (fits(line, raw[i]) ? raw[i] : line)).join('\n');
}

/** 한글 사본 손질이 마저 가릴 곳: 엔진 주소 규칙이 못 잡는 주소(missedAddressHits)와 엔진 전화 규칙이 못 잡는 지역번호 없는 전화.
 *  전화는 보낼 글·글 파일 사본·PDF 쪽 글과 같은 판정(localPhoneHits)이다. 엔진이 같은 글에서 잡은 곳·주소 걸림과 겹치면 뺀다.
 *  orig: text 를 가리기 전의 원본 글. 주면 원본에서 찾아 text 에 남은 글자만 돌려준다. 가린 글에서만 찾으면 앞부분이 가려진 주소를 알아보지 못한다:
 *  엔진은 "지하1층 B02호" 의 층까지만 가리고, 한 주소에서 찾은 "101동 1004호" 를 문서 전체에서 가려 다른 주소의 "자양현대 6차 ●●●● ●●●●●" 를 남긴다.
 *  둘 다 사본에 그대로 남고 남은 곳 0 이었다. done: 그 주소에서 엔진이 이미 가린 토막(따로 한 곳으로 셌을 수 있다) */
export function missedHits(text: string, rules: readonly RedactRule[], maskChar = '●', orig?: string): Array<ReturnType<typeof missedAddressHits>[number] & { done?: string[] }> {
  const raw = orig === undefined ? text : unmasked(text, orig, maskChar);
  if (raw !== text) {
    const m0 = maskChar.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const run = new RegExp(`${m0}(?:[ \\t,()-]*${m0})*\\)?`, 'g');
    return missedHits(raw, rules, maskChar).flatMap(({ owner, ...h }) => {
      const now = text.slice(h.index, h.index + h.length);
      const masked = Array.from({ length: h.length }, (_, k) => (h.masked[k] === maskChar ? maskChar : now[k])).join('');
      if (masked === now) return [];
      const done = [...now.matchAll(run)].filter((m) => !raw.startsWith(m[0], h.index + m.index)).map((m) => m[0]);
      // owner 는 앞 주소가 text 에 가려지지 않은 채 있을 때만이다
      return [{ ...h, masked, ...(owner && raw.startsWith(text.slice(owner.index, owner.index + owner.length), owner.index) ? { owner } : {}), ...(done.length ? { done } : {}) }];
    });
  }
  const address = rules.includes('address') ? missedAddressHits(text, maskChar) : [];
  if (!rules.includes('phone')) return address;
  const probe = narrow(text);
  if (probe.search(LOCAL_PHONE) < 0) return address;
  const base = kordocMarkdown(text, { rules, maskChar }).hits;
  const anchors = base.filter((h) => h.rule === 'phone').map((h) => h.index + h.length);
  const phones = notOverlapping(widen(text, probe, localPhoneHits(probe, maskChar, anchors)), [...base, ...address]);
  return phones.length ? [...address, ...phones].sort((a, b) => a.index - b.index) : address;
}
