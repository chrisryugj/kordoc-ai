/** 우리 기관 문서 모음 — 기관 문서(HWP·HWPX)를 갈래별로 모아 대표 견본·구성 뼈대·자주 쓰는 표현을 둔다.
 *
 * 쓰는 곳: AI 초안(지시문에 구성·표현), 생성(org_corpus_reference 의 apply 를 generate_hwpx 에 더함), 한글 편집기 AI(org_format).
 * 생성 서식: 기안문은 공문 모드(두문·결문 규격)에 견본의 단계 서식·표어만, 그 밖의 갈래는 kordoc 견본 모드(쪽·글꼴·문단·표가 견본 그대로).
 * 갈래·두문은 서식 읽기(extractStyle)가 정한다. 저장: 앱 데이터 org-corpus/index.json + files/<id>.hwpx (HWP 는 HWPX 로 바꾼 사본, 원본을 옮겨도 된다)
 * AI 로 가는 글(뼈대·표현)에는 사람·연락처 줄을 넣지 않는다.
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { OrgCorpusView, OrgReference } from '../../types/rpc-contract.js';
import { dataDir, getSettings } from '../../infra/config.js';
import { logger } from '../../infra/logger.js';
import { sendProgress } from '../../infra/progress.js';
import { errorText } from '../errors.js';
import { scanPaths, TOO_MANY_FILES } from '../files/index.js';
import { atomicWriteFile } from '../files/io.js';
import { levelsFrom, PRESETS } from '../gongmun/index.js';
import { tooBigForRhwp } from '../render/rhwp.js';
import { extractStyle } from '../style/extract.js';
import { registerJob, runJob } from '../../infra/worker.js';
import { headerFlags, isHwp5 } from '../hwp-save/hwp5.js';
import { findSame, inChunks, indexDoc, legacyOf, newIndex, readText, strs, textDir, textFile, writeText, type DocText, type PrintIndex } from './text.js';
import JSZip from 'jszip';
import { headOf } from '../../../studio-plugin/whole-cut.mjs';

interface OrgDoc {
  id: string;
  /** 넣은 원본 */
  path: string;
  name: string;
  title: string;
  /** 문서 갈래 (공문 프리셋 id) */
  kind: string;
  added_at: string;
  /** 파일 해시 (같은 파일 두 번 넣기 막기) */
  sha1: string;
  /** 글 전체 지문 (줄 지문이 셋도 안 되는 짧은 문서의 HWP·HWPX 를 가른다). 줄 지문·표현 후보는 목록 밖 파일(text.ts) */
  whole?: string;
  /** 옛 판이 목록에 적은 줄 지문·표현 후보: 다음 저장 때 목록 밖 파일로 옮긴다(옮기지 못하면 목록에 그대로) */
  legacy?: Partial<DocText>;
  /** 서식 한 줄 요약 (용지·글꼴·기호) */
  summary: string;
  /** 구성 뼈대: 제목·장·항목부호 줄 (글은 줄임) */
  skeleton: string[];
  /** 기안문 두문의 기관 이름·표어 */
  head?: { org?: string; slogan?: string };
  /** 견본으로 쓸 서식이 얼마나 든 문서인가 (읽어 낸 단계 서식 수 + 표 서식): 대표 견본 고르기 */
  rich?: number;
}

interface OrgCorpus {
  version: 1;
  docs: OrgDoc[];
  /** 갈래 → 대표 견본 문서 id */
  exemplars: Record<string, string>;
  /** 사용자가 대표를 직접 고른 갈래 (그 밖의 갈래는 서식이 가장 많이 든 문서를 대표로) */
  picked?: string[];
}

const root = () => join(dataDir(), 'org-corpus');
const indexPath = () => join(root(), 'index.json');
const sampleFile = (id: string) => join(root(), 'files', `${id}.hwpx`);
/** 손으로 고친 목록이 앱 데이터 밖 경로를 가리키지 않게 id 꼴을 지킨다 */
const ID_RE = /^[0-9a-f]{12}$/;

const KIND_LABEL: Record<string, string> = Object.fromEntries(PRESETS.map((p) => [p.id, p.label]));
const KIND_ORDER = PRESETS.map((p) => p.id as string);
const knownKind = (k: string) => Object.hasOwn(KIND_LABEL, k);
const labelOf = (k: string) => (knownKind(k) ? KIND_LABEL[k] : k);

/** 목록 고치기는 하나씩 (읽고 고치고 쓰는 사이 다른 요청이 끼면 한쪽 변경이 사라진다) */
let chain: Promise<unknown> = Promise.resolve();
function locked<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
}

const BROKEN_NOTICE = '문서 모음 목록 파일이 깨져 새로 시작했습니다. 문서를 다시 넣으세요(넣어 둔 사본은 그대로 있습니다).';
/** 깨진 목록을 옆에 옮겨 두었다는 알림: 옮겨 둔 파일(index.json.broken-시각)이 있고 목록 파일이 없는 동안(다음에 저장할 때까지) 목록마다 싣는다.
 *  파일로 본다: 엔진 메모리에 두면 MCP 엔진이 먼저 읽어 옮겼을 때 앱 화면에는 알림 없이 빈 목록만 보였다.
 *  시각은 견주지 않는다: 옮긴 시각은 엔진 시계, 목록의 수정 시각은 파일 시스템 시계라 백업에서 되살린 목록(옛 수정 시각)·시계가 늦은
 *  파일 서버·Windows 의 파일 시각 눈금(약 16ms)에서 목록을 되살리거나 다시 저장한 뒤에도 알림이 남았다(97차) */
function brokenNotice(): string {
  try {
    if (existsSync(indexPath())) return '';
    return readdirSync(root()).some((f) => f.startsWith('index.json.broken-')) ? BROKEN_NOTICE : '';
  } catch {
    return '';
  }
}
/** 돌고 있는 넣기 (멈춘 뒤 목록을 새로 읽는 쪽이 넣기가 진행분을 다 넣을 때까지 기다리게) */
const running = new Set<Promise<unknown>>();

/** 읽은 목록에서 load 가 뺀 것: 사본 정리(dropOrphans)가 목록에서 빠진 문서의 사본을 지우지 않게.
 *  dropped: 깨진 목록을 옮겼거나 id 가 틀린 문서를 버렸다 · ids: 목록 파일에 적힌 모든 id ·
 *  hidden: 이 판이 모르는 갈래의 문서와 그 갈래의 대표 견본·고른 표시(저장할 때 그대로 다시 쓴다) */
const loaded = new WeakMap<OrgCorpus, { dropped: boolean; ids: Set<string>; hidden: OrgDoc[]; hiddenExemplars: Record<string, string>; hiddenPicked: string[] }>();

async function load(): Promise<OrgCorpus> {
  let raw: string;
  try {
    raw = await readFile(indexPath(), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, docs: [], exemplars: {} };
    // 권한·잠김으로 못 읽은 목록을 빈 목록으로 보면 다음 저장이 덮어쓴다
    throw new Error(`우리 기관 문서 모음 목록을 읽지 못했습니다. 다른 프로그램이 쥐고 있으면 닫고 다시 하세요. (${errorText(err)})`);
  }
  try {
    const c = JSON.parse(raw) as Partial<OrgCorpus>;
    if (!c || !Array.isArray(c.docs)) throw new Error('docs 가 없음');
    const str = (x: unknown) => (typeof x === 'string' ? x : '');
    const validId = (d: Partial<OrgDoc> | null) => !!d && typeof d.id === 'string' && ID_RE.test(d.id);
    // 손으로 고친 목록의 빠지거나 꼴이 다른 칸은 기본값으로: 원문 오류("Cannot read properties of undefined")로 목록·AI 초안이 함께 실패했다
    // 옛 판이 목록에 적은 줄 지문·표현 후보는 legacy 로 들고 있다가 다음 저장 때 목록 밖 파일로 옮긴다
    const docs = c.docs.filter((d) => validId(d) && typeof d.kind === 'string' && knownKind(d.kind))
      .map((x) => {
        const { prints, lines, legacy: _l, ...d } = x as OrgDoc & { prints?: unknown; lines?: unknown };
        const legacy = legacyOf(prints, lines);
        return { ...d, name: str(d.name) || `${d.id}.hwpx`, title: str(d.title) || str(d.name) || d.id, path: str(d.path), summary: str(d.summary), sha1: str(d.sha1), added_at: str(d.added_at), skeleton: strs(d.skeleton), rich: typeof d.rich === 'number' ? d.rich : undefined, ...(legacy ? { legacy } : {}) };
      });
    const exemplars = Object.fromEntries(Object.entries(c.exemplars ?? {}).filter(([k, id]) => knownKind(k) && docs.some((d) => d.id === id)));
    const picked = strs(c.picked).filter((k) => exemplars[k]);
    const out: OrgCorpus = { version: 1, docs, exemplars, ...(picked.length ? { picked } : {}) };
    // 새 판에서 생긴 갈래·손으로 고친 갈래의 문서는 목록에 보이지 않아도 저장할 때 그 대표 견본·고른 표시와 함께 그대로 둔다
    // (빼고 저장하면 다음 읽기가 그 사본을 고아로 지웠다)
    const hidden = c.docs.filter((d) => validId(d) && !docs.some((x) => x.id === d.id));
    const hiddenIds = new Set(hidden.map((d) => d.id));
    const hiddenExemplars = Object.fromEntries(Object.entries(c.exemplars ?? {}).filter(([k, id]) => !knownKind(k) && hiddenIds.has(id)));
    const hiddenPicked = strs(c.picked).filter((k) => hiddenExemplars[k]);
    // 버린 것은 id 가 없거나 꼴이 틀린 문서만 (숨긴 문서의 id 는 ids 가 지킨다)
    loaded.set(out, { dropped: c.docs.some((d) => !validId(d)), ids: new Set(c.docs.filter(validId).map((d) => d.id)), hidden, hiddenExemplars, hiddenPicked });
    if (docs.some((d) => d.legacy) || hidden.some(legacyHidden)) migrateSoon();
    return out;
  } catch (err) {
    // 깨진 목록은 지우지 않고 옆에 남긴 뒤 빈 목록으로 (다음 저장이 덮어쓰지 않게)
    const keep = `${indexPath()}.broken-${Date.now()}`;
    await rename(indexPath(), keep).catch(() => undefined);
    logger.warn(`우리 기관 문서 모음 목록을 읽지 못해 옮겨 두었습니다: ${keep} (${errorText(err)})`);
    const out: OrgCorpus = { version: 1, docs: [], exemplars: {} };
    loaded.set(out, { dropped: true, ids: new Set(), hidden: [], hiddenExemplars: {}, hiddenPicked: [] });
    return out;
  }
}

const legacyHidden = (h: OrgDoc) => legacyOf((h as { prints?: unknown }).prints, (h as { lines?: unknown }).lines);

/** 옛 판 목록이면 곧 다시 저장해 지문·표현을 목록 밖으로 옮긴다 (읽기만 하는 길에서도 다음 읽기부터 작은 목록을 읽게). 잠금 줄에 세운다 */
let migrating = false;
function migrateSoon(): void {
  if (migrating) return;
  migrating = true;
  void locked(async () => { await save(await load()); })
    .catch((err) => logger.warn(`우리 기관 문서 모음 목록을 새 꼴로 옮기지 못했습니다(다음에 다시): ${errorText(err)}`))
    .finally(() => { migrating = false; });
}

/** 목록에 적을 문서: 옛 판 지문·표현은 목록 밖 파일로 옮기고 뺀다(파일에 있던 값과 합침). 옮기지 못하면 목록에 그대로 둔다(잃지 않게) */
async function stored(d: OrgDoc): Promise<OrgDoc> {
  const { legacy: own, ...rest } = d as OrgDoc & { prints?: unknown; lines?: unknown };
  const legacy = own ?? legacyHidden(d);
  const { prints: _p, lines: _l, ...plain } = rest as OrgDoc & { prints?: unknown; lines?: unknown };
  if (!legacy) return plain;
  try {
    await writeText(d.id, await readText(d.id, legacy));
    delete d.legacy;
    return plain;
  } catch (err) {
    logger.warn(`우리 기관 문서 모음 ${d.id} 의 지문·표현을 목록 밖으로 옮기지 못했습니다: ${errorText(err)}`);
    return { ...plain, ...legacy };
  }
}

async function save(c: OrgCorpus): Promise<void> {
  mkdirSync(root(), { recursive: true });
  const info = loaded.get(c);
  // 같은 파일을 다시 넣어 보이는 문서가 된 것은 숨긴 쪽을 뺀다 (같은 id 가 두 번 적혔다)
  const hidden = (info?.hidden ?? []).filter((h) => !c.docs.some((d) => d.id === h.id));
  const docs = await inChunks([...c.docs, ...hidden], stored);
  const out = !hidden.length ? { ...c, docs } : {
    ...c, docs,
    exemplars: { ...c.exemplars, ...info!.hiddenExemplars },
    ...(c.picked?.length || info!.hiddenPicked.length ? { picked: [...(c.picked ?? []), ...info!.hiddenPicked] } : {}),
  };
  await atomicWriteFile(indexPath(), JSON.stringify(out, null, 1));
}

/** 제목·장(Ⅰ.)·항목부호 줄 (HWP 를 다시 읽은 글은 # 없이 "Ⅰ 추진 배경", 부호 뒤 탭) */
const MARK = /^\s*(#{1,6}\s+|[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]\.?\s+|[□■○◦ㅇ❍▪•·※-]\s*|\d{1,2}\.\s+|[가-하]\.\s+|\d{1,2}\)\s+|[가-하]\)\s+|\(\d{1,2}\)\s+|\([가-하]\)\s+)/;

/** 사람·연락처: 전화·전자우편·☎·담당·작성자 같은 사람 칸, 직위 앞뒤 이름("과장 홍길동"·"홍길동 주무관"·"주무관 류○○"),
 *  세 글자 낱말만 늘어선 줄(결재란 서명 "김가온 이가온") */
// 문의·내선·☏·휴대·성명·주민·참석 줄과 빈칸으로 띄운 번호(010 1234 5678)도: 빠져 있어 "□ 문의처: 기획팀 홍길동 010 1234 5678" 이
// 모든 문서에 되풀이돼 자주 쓰는 표현 맨 앞에 서고 AI 초안이 옛 담당자를 그대로 적었다
// 사람 이름표(작성: · 강사: · 신청인: …)와 주소 줄도: 빠져 있어 "ㅇ 작성: 기획예산과 홍길동" · "강사: 김가온 교수" · "주소: …" 가 AI 지시문에 실렸다
const CONTACT = /☎|☏|담당|연락처|전화|휴대|내선|팩스|전송|문의|성명|주민|참석|보고자|작성자|기안자|검토자|결재자|협조자|발신자|(?:작성|보고|강사|신청인|민원인|대표자|주소|소재지|거주지)\s*[:：]|\d{2,4}[-.)]\s?\d{3,4}[-.]\d{4}|\d{2,4}\s\d{3,4}\s\d{4}|@/;
const TITLES = '교수|위원|의원|씨|귀하|선생님?|주무관|주사보?|서기보?|사무관|서기관|부이사관|이사관|연구사|연구관|지도사|감사관|조사관|전문위원|팀장|과장|국장|실장|부장|차장|계장|소장|센터장|원장|단장|본부장|처장|기획관|담당관|위원장|대리|주임|시장|구청장|군수|도지사';
/** 부서 이름이 붙은 직위 ("자치행정과장" · "총무팀장" · "서울도서관장"). 부서 이름은 두 글자 이상(한 글자면 "새단장"이 걸린다) */
const DEPT_HEAD = '[가-힣]{2,10}(?:과장|팀장|국장|실장|단장|소장|부장|처장|계장|센터장|본부장|관장|원장|담당관)';
/** 직위 뒤 조사 ("김가온 과장이 회의를 주재" · "이누리 총무팀장이 맡았다") */
const JOSA = '(?:은|는|이|가|을|를|의|께서|께|에게|과|와|도|만|님)';
const NAME_ROW = /^(?:[가-힣]{3}\s+)+[가-힣]{3}$/;
/** 이름 뒤 기관장 ("홍길동 가온시장은 …") */
const NAME_HEAD = /(?<![가-힣])[가-힣]{3}\s+[가-힣]{1,6}(?:시장|구청장|군수|도지사|교육감|청장|원장|총장)(?:은|는|이|가|을|를|의)?(?![가-힣])/;
/** kordoc 이 HTML 로 낸 표 줄 */
const HTML_LINE = /<\/?(?:table|tr|td|th|tbody|thead|br)\b/i;
/** 흔한 성씨 + 한두 글자 = 이름 꼴 (직위가 없는 이름을 가린다) */
const SURNAME = '(?:남궁|선우|제갈|황보|독고|사공|서문|[김이박최정강조윤장임한오서신권황안송류유홍전고문양손배백허남심노하곽성차주우구민진나지엄채원천방공현함변염여추도소석선설마길연위표명기반왕금옥육인맹제모탁국어은편용예봉])';
const NAME = `${SURNAME}[가-힣○◯]{1,2}`;
// 이름 뒤 직위는 부서가 붙은 것·조사가 뒤따르는 것도: 빠져 있어 "김가온 자치행정과장이"·"김가온 과장이" 줄이 AI 지시문에 실렸다.
// 이 둘은 앞 낱말이 이름 꼴일 때만 (아무 낱말이면 "최근 3년간 봉사단장"·"거대한 시장과" 같은 글도 걸린다)
const TITLE_NAME = new RegExp(`(?:${TITLES})\\s*[가-힣][가-힣○◯*]{1,3}(?![가-힣])|(?<![가-힣])[가-힣]{2,4}\\s+(?:${TITLES})(?![가-힣])`
  + `|(?<![가-힣])${NAME}\\s+(?:${TITLES}|${DEPT_HEAD})${JOSA}?(?![가-힣])`);
/** 소방·경찰 계급과 기관장·학교·단체 직함 (TITLES 에 없던 것: "조사자 : 소방위 김가온 외 2명" 이 실렸다). 낱말로 흔한 것이 많아 이름 꼴과 붙을 때만 */
const RANKS = '소방(?:위|장|교|사|령|정|경|감|준감|정감)|경위|경사|경장|순경|경감|경정|총경|경무관|대장|반장|조장|관장|회장|이사장|대표|총장|부시장|부구청장|부군수|부지사|동장|면장|읍장|청장|교감|교장|교사|간호사|간사|박사';
const RANK_NAME = new RegExp(`(?:${RANKS})\\s*${NAME}(?![가-힣])|(?<![가-힣])${NAME}\\s*(?:${RANKS})(?![가-힣])`);
/** 이름 꼴: "김가온 외 3명" · "홍길동님" · "홍길동(주무관)" · "팀장(김가온)" · "홍길동 (인)" · 영문 "John Smith" · 결재 줄 "검토 이가온" ·
 *  늘어선 이름 "김가온, 이가온, 박가온" · 사람 이름표("대상자:"·"수상자:"·"예금주 홍길동") */
const NAME_FORMS = new RegExp([
  `(?<![가-힣])${NAME}\\s*외\\s*[\\d○]+\\s*(?:명|인)`,
  `(?<![가-힣])${NAME}님`,
  `(?<![가-힣])${NAME}\\s*\\(\\s*(?:${TITLES}|${RANKS})\\s*\\)`,
  `(?:${TITLES}|${RANKS})\\s*\\(\\s*${NAME}\\s*\\)`,
  '\\(\\s*인\\s*\\)',
  '\\b[A-Z][a-z]+ [A-Z][a-z]+\\b',
  `(?:기안|검토|결재|협조|전결|대결)\\s+${NAME}(?![가-힣])`,
  `(?<![가-힣])${SURNAME}[가-힣]{2}(?:\\s*[,·]\\s*${SURNAME}[가-힣]{2}(?![가-힣])){2,}`,
  '(?:대상자|수상자|피해자|가해자|발표자|발제자|토론자|연사|조사자|추천자|당선자|응시자|지원자|후보자|예금주|소유자|입금자|신고인|신고자|청구인|진정인|보호자|수령인|수취인|생년월일)\\s*[:：]',
  `(?:피해자|가해자|소유자|예금주|대상자|수상자|추천자)\\s*\\(?\\s*${NAME}(?![가-힣])`,
  // 이름으로 시작하는 인사 제목("홍길동 표창 추천"), 하이픈 없는 휴대폰 번호, 이름표 없는 주소("행복로 12, 101동 202호")
  `(?<![가-힣])${SURNAME}[가-힣]{2}\\s*(?:표창|포상|퇴임|정년|추천|임용|승진|전보|징계|부고)`,
  '01[016789]\\d{7,8}',
  '[가-힣](?:로|길)\\s*\\d+(?:-\\d+)?\\s*,|\\d+\\s*동\\s*\\d+\\s*호',
].join('|'));
/** 부호 없이 이름만 늘어선 서명 줄: 세 명 이상("김솔 이준 박하") 또는 두 글자 성 이름 둘 이상("남궁가온 선우가람") */
const SIGN_ROW = new RegExp(`^(?:${SURNAME}[가-힣]{1,2}\\s+){2,}${SURNAME}[가-힣]{1,2}$|^(?:(?:남궁|선우|제갈|황보|독고|사공|서문)[가-힣]{1,2}\\s*){2,}$`);
/** 성씨 + 한두 글자 꼴인 이름표 가운데 사람 이름이 아닌 낱말 (실문서 뼈대의 이름표 + 공문에 흔한 이름표). 띄어 쓴 것("장 소")은 붙여 본다 */
const TAG_WORDS = new Set(`장소 장비 장애 장기 장단점 기간 기한 기준 기관 기타 기능 기금 기술 기대 기본 기록 기안 기획 기일 기여 기초 기존 기재 기수 기념
  인원 인력 인건비 인증 인계 인수 인가 인솔 인사 인구 조사자 조사 조치 조건 조직 조정 조회 조례 조항 조서 조성 조달
  주제 주최 주관 주요 주소 주기 주체 주의 주문 주차 주민 주안점 주간 주말 주재 주무 주택 금액 금지 금리 금회 금년 금일
  위치 위원 위원회 위반 위탁 위험 위임 위촉 위상 용도 용역 용역명 용량 용어 용지 용수 노무비 노선 노력 노후 노동
  공사 공사명 공고 공고명 공문 공개 공급 공종 공정 공법 공간 공모 공시 공지 공통 공유 공동 공무원 제목 제출 제안 제한 제도 제품 제조 제공 제외 제외일 제재 제원
  반납 반납자 반영 반기 반려 지급 지급일 지원 지역 지침 지시 지정 지표 지출 지점 지구 지번 지목 지분 지사 성과 성명 성격 성별 성적 성능 성분
  정책 정원 정도 정보 정산 정의 정비 정기 정족수 정류장 강사 강의 강좌 강화 강평 임무 임기 임대 임차 임금 임원 임시 한도 한계 한정 오류 오전 오후
  서식 서류 서명 서비스 서약 서면 신청 신청서 신청인 신고 신고인 신규 신설 신축 신분 권한 권고 권역 권장 안건 안내 안전 안정 송부 송금 송달
  유형 유의 유지 유효 유무 유사 유통 홍보 전망 전략 전화 전체 전년 전결 전공 전형 전문 전달 전환 전기 고려 고지 고시 고객 고용 고장
  문제 문의 문서 문항 문화 양식 양도 손해 손실 배경 배정 배치 배부 배포 배점 백서 허가 허용 심사 심의 하자 하천 차량 차수 차례 차기 차이 차시
  우선 우편 구분 구성 구성원 구비 구입 구매 구역 구조 구간 구청 민원 민원인 민간 진행 진단 진도 진정인 채용 채점 채택 원인 원본 원가 원칙 원안 원문 채주 채권 채무
  방법 방식 방안 방향 방문 방침 방송 현황 현장 현안 현재 현행 변경 변동 여부 여건 여비 추진 추가 추천 추정 추천자 도입 도면 도서 도로 도착
  소요 소관 소속 소재 소재지 소계 소득 소유 소유자 소방서 소식 선정 선발 선택 선거 설명 설치 설계 설문 마감 마을 연도 연락 연락처 연번 연계 연장 연구 연사 연령 연간 연혁
  표준 표시 표지 명칭 명단 명세 명의 모집 국비 국고 국가 은행 편성 예산 예정 예시 예방 예비비 예금주 예외 봉사
  신청일 제출일 공고일 기준일 변경일 신고일 마감일 정산일 지정일 조사일 신청자 제출자 심사자 공급자 구매자 위탁자 위임자
  기관명 지역명 제품명 정책명 문서명 서식명 구역명 노선명 지원서 제안서 정산서 신고서`.split(/\s+/));
/** 알려진 이름표 낱말 + 꼬리 한 글자 ("지급액" · "공사비" · "제출처"). 이름 끝에 흔한 글자(일·자·명·서·수·안 …)는 꼬리로 받지 않는다:
 *  "정기수"·"조정자" 같은 이름이 이름표로 남는다. 그런 낱말은 TAG_WORDS 에 통째로 적는다 */
const TAG_TAILS = '액비처표량별품';
const knownTag = (t: string) => TAG_WORDS.has(t) || (t.length === 3 && TAG_WORDS.has(t.slice(0, 2)) && TAG_TAILS.includes(t[2]));
/** 이름표 자리에 든 사람 이름 ("ㅇ 김가온: 주민참여예산 확대" · "- 박하늘: 010-…"): 성씨 + 한두 글자 꼴인데 알려진 이름표 낱말이 아니면 */
const NAME_TAG = new RegExp(`^${NAME}$`);
const nameTag = (tag: string) => { const t = tag.replace(/\s+/g, ''); return NAME_TAG.test(t) && !knownTag(t); };
/** 직함 없는 이름이 사람 일에 쓰인 꼴 ("홍가상 (남, 45세) 우울증 치료"·"홍가상(7세)" · "수급자 홍가상 생계급여 정지"·"피해 아동 홍가상 보호" ·
 *  "홍가상의 이의신청 처리"): 장 제목은 하위 항목과 달리 글째 싣는데 이름표도 직함도 없어 이름과 병력이 다른 문서의 AI 지시문에 실렸다.
 *  나이의 범위("65세 이상"·"20세~39세")는 사람이 아니라 대상이다. 저장된 뼈대는 숫자가 ○ 라 ○ 도 본다.
 *  겹친 자리도 보게 앞보기로 찾는다: "노인 이용자 홍가상" 은 "노인 + 이용자" 가 먼저 걸려 "이용자 홍가상" 을 건너뛰고 이름이 실렸다 */
const AGE = '만?\\s*[\\d○]{1,3}\\s*세(?!\\s*(?:이상|미만|이하|초과|부터|까지|[~∼～-]))';
const PERSON_NOTE = `(?:[남여](?:성|자)?\\s*(?:[,·/)）\\]]|${AGE})|${AGE}|[\\d○]{1,3}\\s*(?:대\\s*[,·/]?|[,·/])\\s*[남여](?:성|자)?\\s*[)）\\]]|[\\d○]{2,4}\\s*[년.][^()]{0,12}생)`;
const CASE_ROLE = '(?:수급(?:권)?자|민원인|신청인|신청자|청구인|진정인|환자|아동|학생|청소년|유족|사망자|이용자|입소자|입원자|상담자|내담자|보호자|피보호자|체납자|채무자|위반자|어르신|노인|장애인|산모)';
const CASE_OF = '(?:이의|신청|청구|민원|진정|고소|고발|소송|급여|치료|상담|병력|진단|입원|퇴원|사망|질병|장애|징계|복직|휴직|병가|퇴직|채용|임용|체납|채무|재산|소득|학대|폭행|피해|사건|주장|진술|요구|요청|의견|가족|자녀|보호)';
const FULL_NAME = `(?:(?:남궁|선우|제갈|황보|독고|사공|서문)[가-힣]{1,2}|${SURNAME}[가-힣]{2})`;
const CASE_NAME = new RegExp(`(?=${[
  `(?<![가-힣])(${NAME})\\s*[(（\\[]\\s*${PERSON_NOTE}`,
  `${CASE_ROLE}(?:\\s+|\\s*[(（]\\s*)(${FULL_NAME})(?:(?:${JOSA}|에|씨)(?![가-힣])|(?![가-힣]))`,
  `(?<![가-힣])(${FULL_NAME})의\\s+(?:[가-힣]+\\s+)?[가-힣]{0,3}${CASE_OF}`,
].join('|')})`, 'g');
/** 위 자리에 흔한, 사람 이름이 아닌 낱말 (실문서 3,787건의 제목·표현 줄에서 걸린 것). 앞 두 글자가 알려진 이름표 낱말이고 끝이 낱말 꼬리면
 *  ("추천서"·"고용률"·"표지판")도 이름이 아니다 */
const NOT_NAME = new Set(`정년 이유 유아 유아부 유치부 노인 여성 성인 장애인 고령자 고령층 임산부 임신부 구민 전원 편의성 유가족 인터뷰 장학금 기능인 주차장 안내문 조용하 최선의
  이용자 신청자 지원금 위법성 노동자 공무원 임차인 구직자 소비자 조합원 예술인 주인공 전문의 전문가 전국민 한국인 연구원 지자체 주요국 국방부 권익위 여러분 공직자 용역자 선발자 모집인 선정자 주민들 여자들 권리자 상담사 전동기 기숙사 이동권 연금액 주소지 도지사 채권자 채무자`.split(/\s+/));
const notName = (w: string) => NOT_NAME.has(w) || knownTag(w)
  // 두 글자 낱말 + 조사·들("육성을"·"하단에"·"국민들")은 세 글자 이름이 아니다
  || (w.length === 3 && ('을를의에는등들'.includes(w[2]) || ((TAG_WORDS.has(w.slice(0, 2)) || NOT_NAME.has(w.slice(0, 2))) && '서판률비표전시단식적권금가법망'.includes(w[2]))));
const caseName = (line: string) => [...line.matchAll(CASE_NAME)].some((m) => !notName(m[1] ?? m[2] ?? m[3]));
/** 부호를 뗀 줄로도 본다 ("□ 감사관 홍길동" · "ㅇ 김가온 이가온") */
const personal = (line: string) => {
  const bare = line.replace(MARK, '').trim();
  const tag = /^([^:：]{1,12})[:：]/.exec(bare)?.[1];
  return CONTACT.test(line) || TITLE_NAME.test(line) || NAME_HEAD.test(line) || NAME_ROW.test(bare) || RANK_NAME.test(line) || NAME_FORMS.test(line) || caseName(line)
    || (bare === line.trim() && SIGN_ROW.test(bare)) || (!!tag && nameTag(tag));
};
/** 하위 항목 부호: 이 아래 글은 사람·값이 많아 부호와 이름표(쌍점 앞)만 남긴다 */
const SUB_MARK = /^(?:[○◦ㅇ❍▪•·※-]|[가-하]\.|\d{1,2}\)|[가-하]\)|\(\d{1,2}\)|\([가-하]\))$/;
/** 기안문 두문·결문 줄 (수신·경유·제목·시행·접수·주소·공개 구분·붙임): 자주 쓰는 표현에서 뺀다. 앱이 서식대로 넣는 줄이라
 *  AI 가 본문에 옮겨 쓰면 시행·접수·표어가 두 번 나왔다 */
const FRAME_LINE = /^(?:수\s?신|\(?\s*경\s?유\s*\)?|제\s?목|시\s?행|접\s?수|발\s?신|우(?:\s|[\d○])|우편|홈페이지|https?:|www\.|공개\s*구분|비\s?공\s?개|부분\s?공개|붙\s?임(?:\s|$))/;

/** 마크다운 → 구성 뼈대 (제목·장·항목부호 줄만, 글은 28자까지, 40줄까지). 사람·연락처가 든 줄은 "□ 문의:" 처럼 이름표만 */
export function skeletonOf(markdown: string): string[] {
  const out: string[] = [];
  for (const raw of markdown.split('\n')) {
    const line = raw.replace(/\*\*/g, '').trimEnd();
    if (!line.trim() || line.trimStart().startsWith('|') || HTML_LINE.test(line)) continue;
    const m = MARK.exec(line);
    if (!m) continue;
    const indent = /^\s*/.exec(line)![0].length;
    // 숫자는 ○ 로 (자주 쓰는 표현과 같게): 옛 문서번호·주민등록번호·날짜가 그대로 AI 지시문에 실렸다
    // 사람·연락처는 숫자를 바꾸기 전 글로 본다: ○ 로 바꾼 뒤에는 "홍길동 010-1234-5678" 의 번호를 못 알아봐 이름이 남았다
    const said = line.slice(m[0].length).trim();
    let rest = said.replace(/\d/g, '○');
    const tag = /^([^:：]{1,12})[:：]/.exec(rest)?.[1];
    if (personal(said)) {
      // 이름표("문의처:"·"담당:")는 구성으로 남기고 값은 뺀다. 이름표에 사람 이름이 들었으면 줄째 뺀다
      // (이름표가 이름 꼴이면 알려진 이름표 낱말일 때만 남긴다: "ㅇ 김가온: …" 발언자·"- 박하늘: 010-…" 의 이름이 이름표로 실렸다)
      if (!tag || nameTag(tag) || TITLE_NAME.test(tag) || NAME_HEAD.test(tag) || NAME_ROW.test(tag.trim()) || RANK_NAME.test(tag) || NAME_FORMS.test(tag) || caseName(tag)) continue;
      rest = `${tag.trim()}:`;
    } else if (SUB_MARK.test(m[0].trim())) {
      // 하위 항목은 부호와 이름표만: 사람 이름 꼴을 다 알아볼 수 없어(직함 없는 이름·별명) 값을 AI 지시문에 싣지 않는다
      rest = tag ? `${tag.trim()}:` : '…';
    }
    out.push(`${' '.repeat(Math.min(indent, 8))}${m[0].trim()} ${rest.length > 28 ? headOf(rest, 28).trimEnd() : rest}`.trimEnd());
    if (out.length >= 40) break;
  }
  return out;
}

/** 표현 후보 줄: 표·제목·그림·사람·연락처 아닌 4~60자 한글 줄, 숫자는 ○ (문서 하나에 같은 줄은 한 번) */
export function phraseLines(markdown: string): string[] {
  const seen = new Set<string>();
  for (const raw of markdown.split('\n')) {
    const line = raw.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
    // 그림 줄·숫자만 있는 줄("○. ○.")은 표현이 아니다
    if (line.length < 4 || line.length > 60 || line.startsWith('|') || line.startsWith('#') || line.startsWith('![') || !/[가-힣]{2}/.test(line) || HTML_LINE.test(line) || personal(line) || FRAME_LINE.test(line)) continue;
    seen.add(line.replace(/\d+/g, '○'));
    if (seen.size >= 400) break;
  }
  return [...seen];
}

/** 글 전체 지문: 꾸밈 표지·역슬래시·빈칸을 걷은 글 */
const wholeOf = (markdown: string) => createHash('sha1').update(markdown.replace(/\*\*|<[^>]{1,40}>|\\/g, '').replace(/\s+/g, '')).digest('hex').slice(0, 16);

/** 같은 문서인지 가를 줄 지문: 숫자는 그대로(표 줄 포함, 칸 나눔은 걷음), 제목·인용 표시·장 번호·항목부호·빈칸은 걷고 4자 넘는 줄만.
 *  줄 앞 역슬래시도 걷는다: kordoc 4.24.81~ HWPX 파서는 문단 첫 「- 」를 `\-` 로 쓰고 HWP 파서는 그대로라, 남기면 같은 문서의 HWP·HWPX 가 갈린다 */
function fingerprint(markdown: string): string[] {
  const out = new Set<string>();
  for (const raw of markdown.split('\n')) {
    if (/^\s*\|[\s:|-]+\|\s*$/.test(raw)) continue; // 표 머리 구분 줄
    const line = raw.replace(/\*\*|<[^>]{1,40}>/g, '').replace(/^[\s#>\\]*(?:[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]\.?\s*)?[□■○◦ㅇ❍▪•·※-]?\s*/, '').replace(/[\s|]+/g, '');
    if (line.length >= 4) out.add(createHash('sha1').update(line).digest('hex').slice(0, 8));
    if (out.size >= 400) break;
  }
  return [...out];
}

/** 목록 문서들의 줄 지문 색인 (지문은 목록 밖 파일에서, 옛 판 목록이면 목록의 값). 같은 문서 가르기는 text.ts findSame */
async function addToIndex(ix: PrintIndex, docs: OrgDoc[]): Promise<void> {
  const fresh = docs.filter((d) => !ix.ids.has(d.id));
  const texts = await inChunks(fresh, (d) => readText(d.id, d.legacy));
  fresh.forEach((d, i) => indexDoc(ix, d.id, texts[i].prints, d.whole));
}

/** 직위 낱말(부서 이름이 붙은 것 포함, "동물복지1과장")만 둘 이상 이어진 글 */
const SIGN_TITLES = new RegExp(`^(?:[가-힣\\d]{0,10}?(?:${TITLES}|${RANKS})){2,}$`);

/** 제목: 기안문 "제목" 줄 → 서식 읽기가 글자 크기·상자로 찾은 제목 → 맨 앞 "# " 줄 → 글이 있는 첫 줄.
 *  표·그림·표어·기관 이름·날짜·보도시점·"1. 관련" 줄은 제목이 아니다(실문서 276건 중 111건이 그런 줄을 제목으로 보였다) */
function titleOf(markdown: string, name: string, big?: string, head?: OrgDoc['head']): string {
  const clean = (l: string) => l.replace(/<[^>]{1,40}>/g, '').replace(/\*\*/g, '').replace(/^#+\s*/, '').replace(/\\(.)/g, '$1').replace(/\s+/g, ' ').trim();
  // 결재란 직위만 이어 붙은 줄("주무관행정지원과장서울도서관장")도 제목이 아니다 (실문서 117건 중 4건이 그 줄을 제목으로 보였다)
  const junk = (t: string) => !t || t.length < 4 || /^!\[|^\|/.test(t) || HTML_LINE.test(t) || FRAME_LINE.test(t) || SIGN_TITLES.test(squash(t))
    || /^[\d\s.,:~()년월일시분요화수목금토-]+$/.test(t) || /보도\s*(?:시점|일시)|배포\s*일시|엠바고/.test(t) || /^\d{1,2}\.\s*관련/.test(t)
    || [head?.slogan, head?.org].some((x) => x && squash(x) === squash(t));
  const subject = /^\s*제\s?목\s*[:：]?\s*(\S.*)$/m.exec(markdown)?.[1];
  // HTML 표 줄은 맨 뒤 후보로(표만 든 문서의 머리 칸 제목): 태그를 걷으면 표 줄인지 몰라 결재란 직위 줄·"서명 날짜" 줄이 앞의 본문 제목보다 먼저 잡혔다
  const all = markdown.split('\n');
  const lines = [...all.filter((l) => !HTML_LINE.test(l)), ...all.filter((l) => HTML_LINE.test(l))];
  const candidates = [subject, big, ...lines.filter((l) => /^#\s/.test(l)), ...lines];
  const pick = candidates.map((l) => clean(l ?? '')).find((t) => !junk(t));
  return headOf(pick ?? '', 80) || name.replace(/\.[^.]+$/, '');
}

function view(c: OrgCorpus): OrgCorpusView {
  // 갈래 수·대표 견본은 사본이 있는 문서로만(orgCorpusReference 와 같은 규칙): 사본이 지워진 문서를 대표로 표시하고 수에 넣어
  // 목록은 "대표·2건" 인데 초안은 다른 문서 1건으로 만들었다
  const has = new Map(c.docs.map((d) => [d.id, existsSync(sampleFile(d.id))]));
  const exemplarOf = (kind: string) => (has.get(c.exemplars[kind]) ? c.exemplars[kind] : c.docs.find((d) => d.kind === kind && has.get(d.id))?.id);
  const kinds = [...KIND_ORDER, ...new Set(c.docs.map((d) => d.kind).filter((k) => !KIND_ORDER.includes(k)))]
    .map((kind) => ({ kind, label: labelOf(kind), count: c.docs.filter((d) => d.kind === kind && has.get(d.id)).length, exemplar_id: exemplarOf(kind) }))
    .filter((k) => k.count > 0);
  const docs = c.docs.map((d) => ({
    id: d.id, title: d.title, name: d.name, path: d.path, kind: d.kind, summary: d.summary, added_at: d.added_at,
    exemplar: exemplarOf(d.kind) === d.id, missing: !has.get(d.id),
  }));
  const notice = brokenNotice();
  return { kinds, docs, ...(notice ? { notice } : {}) };
}

/** settle: 돌고 있는 넣기가 끝날 때까지 기다린 뒤 (멈춘 넣기가 진행분을 다 넣은 목록을 보려고) */
export async function orgCorpusList(settle = false): Promise<OrgCorpusView> {
  if (settle) await Promise.allSettled([...running]);
  const c = await load();
  await dropOrphans(c);
  return view(c);
}

/** 문서·폴더 넣기 (HWP·HWPX 만). 갈래마다 처음 들어온 문서가 대표 견본. 멈추면 그때까지 읽은 것은 넣고 멈춘다 */
export function orgCorpusAdd(paths: string[], signal?: AbortSignal): Promise<{ added: number; skipped: Array<{ path: string; reason: string }>; corpus: OrgCorpusView; notice?: string }> {
  const job = addDocs(paths, signal);
  running.add(job);
  void job.finally(() => running.delete(job)).catch(() => undefined);
  return job;
}

async function addDocs(paths: string[], signal?: AbortSignal): Promise<{ added: number; skipped: Array<{ path: string; reason: string }>; corpus: OrgCorpusView; notice?: string }> {
  // 한글 문서가 아닌 것(PDF·워드 …)은 상한에 세지 않고 건너뜀으로 알린다
  const scan = await scanPaths(paths, (f) => f === 'hwp' || f === 'hwpx' || f === 'hwp3');
  const rejected = scan.rejected ?? [];
  if (!scan.files.length && !rejected.length) throw new Error('넣을 문서를 찾지 못했습니다. 파일·폴더가 있는지 확인하세요.');
  // 무거운 읽기는 잠금 밖에서: 이미 넣은 것과 견주는 데만 쓰고, 넣을 때는 잠금 안에서 목록을 다시 읽어 합친다
  const known = await load();
  const skipped: Array<{ path: string; reason: string }> = rejected.map((path) => ({ path, reason: '한글 문서(HWP·HWPX)만 넣습니다. 서식 견본으로 쓰려면 한글 파일이어야 합니다.' }));
  const files = scan.files.filter((f) => {
    if (f.format === 'hwp' || f.format === 'hwpx') return true;
    skipped.push({ path: f.path, reason: '한글 97 이전(HWP 3.0) 문서는 견본으로 쓸 수 없습니다. 한글에서 HWPX로 저장해 넣으세요.' });
    return false;
  });
  const fresh: Array<OrgDoc & { prints: string[] }> = [];
  let stopped: unknown = null;
  let committed = 0;
  let added = 0;
  // 이미 넣은 문서의 줄 지문 색인 (새 문서마다 목록 전체와 견주지 않고 새 문서의 지문만 찾는다)
  const index = newIndex();
  await addToIndex(index, known.docs);
  const byId = new Map(known.docs.map((d) => [d.id, d]));
  // 문서 읽기·서식 재기는 작업자 하나에서 차례로 (주 스레드에서 큰 HWPX 를 풀면 328건 넣은 뒤에도 엔진 메모리가 770MB 로 남았다.
  // 작업자는 끝나면 메모리와 함께 사라진다). 읽은 문서는 하나씩 돌아와 여기서 견주고 사본·목록에 넣는다
  const seen = new Set(known.docs.map((d) => d.sha1));
  let chain: Promise<void> = Promise.resolve();
  const take = async (m: OrgRead) => {
    // 멈춘 뒤에 온 것은 넣지 않는다 (작업자를 끝내기 전에 보낸 결과가 늦게 닿는다)
    if (signal?.aborted) return;
    const f = files[m.i];
    if ('start' in m) { sendProgress({ current: m.i + 1, total: files.length, message: `${f.name} 읽는 중 (${m.i + 1}/${files.length})` }); return; }
    if ('skip' in m) { skipped.push({ path: f.path, reason: m.skip }); return; }
    const prints = fingerprint(m.markdown);
    const whole = wholeOf(m.markdown);
    const sameId = findSame(index, prints, whole);
    if (sameId) { skipped.push({ path: f.path, reason: `이미 넣은 문서입니다(같은 내용: ${byId.get(sameId)?.name ?? sameId}).` }); return; }
    const id = m.sha1.slice(0, 12);
    mkdirSync(join(root(), 'files'), { recursive: true });
    // 사본 자리가 심볼릭 링크면 링크만 지우고 새로 쓴다 (따라가면 앱 데이터 밖 파일을 덮었다)
    await rm(sampleFile(id), { force: true });
    // 같은 파일을 동시에 두 번 넣으면 다른 넣기가 그새 같은 사본(같은 해시)을 썼다: 그대로 둔다
    await writeFile(sampleFile(id), m.bytes, { flag: 'wx' }).catch((err: NodeJS.ErrnoException) => { if (err.code !== 'EEXIST') throw err; });
    // 줄 지문·표현 후보는 목록 밖 파일로 (목록이 커지지 않게)
    await rm(textFile(id), { force: true });
    await writeText(id, { prints, lines: phraseLines(m.markdown) });
    const doc = {
      id, path: f.path, name: f.name, title: titleOf(m.markdown, f.name, m.titleText, m.head), kind: m.preset, added_at: new Date().toISOString(), sha1: m.sha1, whole,
      summary: m.summary, skeleton: skeletonOf(m.markdown),
      ...(m.head ? { head: m.head } : {}),
      rich: m.rich,
    };
    fresh.push({ ...doc, prints });
    byId.set(id, doc);
    indexDoc(index, id, prints, whole);
    // 열 건마다 목록에 넣는다: 끝에 한 번만 저장하면 넣는 도중 엔진이 꺼질 때 목록은 비고 사본만 남았다
    if (fresh.length - committed >= COMMIT_EVERY) {
      const r = await commit(fresh.slice(committed), index);
      added += r.added;
      for (const d of r.dups) skipped.push({ path: d.path, reason: '이미 넣은 문서입니다.' });
      committed = fresh.length;
    }
  };
  const job = runJob<void>('org-read', { files: files.map((f) => ({ path: f.path, format: f.format })), seen: [...seen] }, {
    signal,
    // 사본·목록 쓰기가 실패한 문서는 까닭과 함께 건너뜀으로 (다음 문서는 계속 넣는다)
    onMessage: (m: OrgRead) => { chain = chain.then(() => take(m)).catch((err) => { skipped.push({ path: files[m.i].path, reason: addFailure(err) }); }); },
  });
  try {
    await job.result;
  } catch (err) {
    if (!signal?.aborted) throw err;
  }
  await chain;
  if (signal?.aborted) stopped = signal.reason ?? new Error('멈췄습니다');
  // 읽은 것까지는 목록에 (멈춰도 사본과 목록이 어긋나지 않게)
  const done = await commit(fresh.slice(committed), index);
  added += done.added;
  // 다른 넣기가 그새 넣은 문서도 까닭을 알린다 (까닭 없이 "새로 넣은 문서가 없습니다"만 나왔다)
  for (const d of done.dups) skipped.push({ path: d.path, reason: '이미 넣은 문서입니다.' });
  if (stopped) throw stopped;
  return { added, skipped, corpus: view(done.c), ...(scan.truncated ? { notice: TOO_MANY_FILES } : {}) };
}

/** 작업자가 돌려주는 것: 읽기 시작(start) · 건너뜀(skip, 까닭) · 읽은 문서 */
type OrgRead = { i: number; start: true } | { i: number; skip: string }
  | { i: number; sha1: string; bytes: Uint8Array; markdown: string; titleText?: string; preset: string; summary: string; head?: OrgDoc['head']; rich: number };

registerJob('org-read', async ({ files, seen }: { files: Array<{ path: string; format: string }>; seen: string[] }, port) => {
  const known = new Set(seen);
  for (const [i, f] of files.entries()) {
    port.send({ i, start: true });
    try {
      const raw = new Uint8Array(await readFile(f.path));
      const sha1 = createHash('sha1').update(raw).digest('hex');
      if (known.has(sha1)) { port.send({ i, skip: '이미 넣은 문서입니다.' }); continue; }
      const shut = await lockedDoc(raw);
      if (shut) { port.send({ i, skip: shut }); continue; }
      if (f.format === 'hwp') {
        const big = await tooBigForRhwp(raw);
        if (big) { port.send({ i, skip: `문서가 너무 깁니다(약 ${big}쪽). 견본은 짧은 문서로 넣으세요.` }); continue; }
      }
      const { format, bytes, markdown, titleText } = await extractStyle(f.path);
      known.add(sha1);
      port.send({ i, sha1, bytes, markdown, ...(titleText ? { titleText } : {}), preset: format.preset, summary: format.summary, ...(format.head ? { head: format.head } : {}), rich: format.levels.length + (format.table ? 1 : 0) });
    } catch (err) {
      port.send({ i, skip: addFailure(err) });
    }
  }
});

const COMMIT_EVERY = 10;
/** 새 문서를 잠금 안에서 목록에 합쳐 저장한다 (이미 있는 파일·같은 문서는 건너뜀).
 *  같은 문서는 줄 지문으로도 본다: 넣기는 시작할 때 읽은 목록과만 견줘, 같은 문서의 HWP·HWPX 를 따로 동시에 넣으면 둘 다 들어갔다.
 *  index: 이 넣기의 지문 색인 (그새 다른 넣기가 넣은 문서를 더해 견준다) */
function commit(docs: Array<OrgDoc & { prints: string[] }>, index: PrintIndex): Promise<{ c: OrgCorpus; added: number; dups: OrgDoc[] }> {
  return locked(async () => {
    const c = await load();
    const others = c.docs.filter((x) => !index.ids.has(x.id));
    await addToIndex(index, others);
    let added = 0;
    const dups: OrgDoc[] = [];
    for (const { prints, ...d } of docs) {
      // 앞서 써 둔 사본은 목록에 없으니 한 시간 뒤 사본 정리(dropOrphans)가 치운다 (같은 파일을 동시에 넣는 다른 넣기가 같은 사본을 쓸 수 있어 여기서 지우지 않는다)
      if (c.docs.some((x) => x.sha1 === d.sha1) || (others.length && findSame(index, prints, d.whole ?? '', d.id))) { dups.push(d); continue; }
      c.docs.push(d);
      added++;
    }
    for (const kind of new Set(docs.map((d) => d.kind))) autoExemplar(c, kind);
    if (added) await save(c);
    return { c, added, dups };
  });
}

/** 사용자가 고르지 않은 갈래의 대표 견본: 서식(단계 서식·표 서식)이 가장 많이 든 문서, 같으면 지금 대표·먼저 넣은 것.
 *  처음 넣은 문서를 대표로 하면 단계 서식이 없는 빈약한 문서가 대표가 되어 초안이 "가까운 서식으로 대신" 했다(실문서 276건 중 69건) */
function autoExemplar(c: OrgCorpus, kind: string): void {
  if (c.picked?.includes(kind) && c.docs.some((d) => d.id === c.exemplars[kind] && d.kind === kind)) return;
  c.picked = c.picked?.filter((k) => k !== kind);
  const docs = c.docs.filter((d) => d.kind === kind);
  if (!docs.length) { delete c.exemplars[kind]; return; }
  const cur = docs.find((d) => d.id === c.exemplars[kind]);
  const best = docs.reduce((b, d) => ((d.rich ?? 0) > (b.rich ?? 0) ? d : b), cur ?? docs[0]);
  c.exemplars[kind] = best.id;
}

const LOCKED_PW = '암호가 걸린 문서는 넣을 수 없습니다. 한글에서 암호를 풀어 저장한 사본을 넣으세요.';
const LOCKED_DIST = '배포용(또는 보안 설정된) 문서는 넣을 수 없습니다. 한글에서 일반 문서로 저장한 사본을 넣으세요.';
/** 암호·배포용·DRM 문서인가: 서식을 읽기 전에 가려 "파일이 손상됐거나"·영문 XML 오류 대신 할 일을 알린다.
 *  HWP 는 파일 머리 속성(암호 0x02·배포용 0x04·DRM 0x10, HWP 5.0 공개 문서), HWPX 는 목록 파일(META-INF/manifest.xml)의 암호 표시 */
async function lockedDoc(raw: Uint8Array): Promise<string | undefined> {
  if (isHwp5(raw)) {
    let f = 0;
    try { f = headerFlags(raw); } catch { return undefined; } // 잘린 파일은 서식 읽기가 까닭을 낸다
    return f & 0x02 ? LOCKED_PW : f & (0x04 | 0x10) ? LOCKED_DIST : undefined;
  }
  if (raw[0] !== 0x50 || raw[1] !== 0x4b) return undefined;
  try {
    const manifest = await (await JSZip.loadAsync(raw)).file('META-INF/manifest.xml')?.async('string');
    return manifest && /encryption-data/.test(manifest) ? LOCKED_PW : undefined;
  } catch {
    return undefined;
  }
}

/** 넣지 못한 까닭: 암호·배포용·영문 원문 오류는 할 일을 말하는 문장으로 */
function addFailure(err: unknown): string {
  const t = errorText(err);
  if (/암호|password|encrypt/i.test(t)) return '암호가 걸린 문서는 넣을 수 없습니다. 한글에서 암호를 풀어 저장한 사본을 넣으세요.';
  if (/배포용|distribut|DRM/i.test(t)) return '배포용 문서는 넣을 수 없습니다. 한글에서 일반 문서로 저장한 사본을 넣으세요.';
  if (!/[가-힣]/.test(t) || /유효하지 않은 파일|FileHeader|PDF_PARSE/.test(t)) return '이 문서를 읽지 못했습니다. 한글에서 열어 HWPX로 다시 저장한 뒤 넣으세요.';
  return t;
}

/** 목록에 없는 사본 파일 정리 (넣는 도중 엔진이 꺼져 남은 것). 넣기가 돌지 않을 때만, 한 시간 넘은 것만.
 *  이번 읽기가 깨진 목록을 옮겼거나 목록에서 문서를 뺐으면, 그리고 "사본은 그대로 있습니다" 알림이 떠 있는 동안(다시 넣어 저장할 때까지)은 하지 않는다:
 *  같은 읽기가 그 알림을 내면서 한 시간 넘은 사본을 모두 지웠다. 남길 id 는 목록 파일에 적힌 모든 id */
async function dropOrphans(c: OrgCorpus): Promise<void> {
  if (running.size) return;
  const info = loaded.get(c);
  if (info?.dropped || brokenNotice()) return;
  const ids = new Set([...c.docs.map((d) => d.id), ...(info?.ids ?? [])]);
  // 사본과 목록 밖 글 파일(지문·표현)을 같은 규칙으로
  for (const [dir, ext] of [[join(root(), 'files'), /\.hwpx$/], [textDir(), /\.json$/]] as const) {
    let names: string[] = [];
    try { names = readdirSync(dir); } catch { continue; }
    for (const n of names) {
      const id = n.replace(ext, '');
      if (!ID_RE.test(id) || ids.has(id)) continue;
      const st = statSync(join(dir, n), { throwIfNoEntry: false });
      if (st && Date.now() - st.mtimeMs > 60 * 60 * 1000) await rm(join(dir, n), { force: true }).catch(() => undefined);
    }
  }
}

/** 갈래 바꾸기·대표로 */
export function orgCorpusSet(p: { id: string; kind?: string; exemplar?: boolean }): Promise<OrgCorpusView> {
  return locked(async () => {
    const c = await load();
    const doc = c.docs.find((d) => d.id === p.id);
    if (!doc) throw new Error('목록에 없는 문서입니다. 목록을 새로 고친 뒤 다시 하세요.');
    if (p.kind && p.kind !== doc.kind) {
      if (!knownKind(p.kind)) throw new Error(`모르는 갈래입니다: ${p.kind}`);
      const from = doc.kind;
      doc.kind = p.kind;
      if (c.exemplars[from] === doc.id) c.picked = c.picked?.filter((k) => k !== from);
      autoExemplar(c, from);
      autoExemplar(c, p.kind);
    }
    if (p.exemplar) {
      c.exemplars[doc.kind] = doc.id;
      c.picked = [...new Set([...(c.picked ?? []), doc.kind])];
    }
    await save(c);
    return view(c);
  });
}

export function orgCorpusRemove(id: string): Promise<OrgCorpusView> {
  return locked(async () => {
    const c = await load();
    const doc = c.docs.find((d) => d.id === id);
    if (!doc) throw new Error('목록에 없는 문서입니다. 목록을 새로 고친 뒤 다시 하세요.');
    c.docs = c.docs.filter((d) => d.id !== id);
    if (c.exemplars[doc.kind] === id) c.picked = c.picked?.filter((k) => k !== doc.kind);
    autoExemplar(c, doc.kind);
    await save(c);
    await rm(sampleFile(id), { force: true });
    await rm(textFile(id), { force: true });
    return view(c);
  });
}

const squash = (s?: string) => (s ?? '').replace(/\s+/g, '');

/** 갈래의 참고: 대표 견본·구성 뼈대·자주 쓰는 표현(같은 갈래 둘 이상에 나온 줄, 많이 나온 순 12개)·생성에 더할 값. 사본이 있는 그 갈래 문서가 없으면 null */
export async function orgCorpusReference(kind: string, signal?: AbortSignal): Promise<OrgReference | null> {
  const c = await load();
  // 사본이 지워진 문서는 건너뛴다 (목록에는 "사본 없음" 으로 보인다)
  const docs = c.docs.filter((d) => d.kind === kind && existsSync(sampleFile(d.id)));
  if (!docs.length) return null;
  const ex = docs.find((d) => d.id === c.exemplars[kind]) ?? docs[0];
  const counts = new Map<string, number>();
  // 저장된 줄도 지금 규칙으로 다시 거른다 (옛 판이 넣은 목록의 이름·두문 줄이 그대로 실렸다)
  const frame = new Set(docs.flatMap((d) => [d.head?.slogan, d.head?.org]).filter((x): x is string => !!x).map(squash));
  // 표현 후보는 문서마다 목록 밖 파일에서 (옛 판 목록이면 목록의 값)
  const texts = await inChunks(docs, (d) => readText(d.id, d.legacy));
  for (const t of texts) {
    for (const l of new Set(t.lines)) if (!personal(l) && !FRAME_LINE.test(l) && !frame.has(squash(l))) counts.set(l, (counts.get(l) ?? 0) + 1);
  }
  const phrases = [...counts].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([l]) => l);
  const path = sampleFile(ex.id);
  let apply: OrgReference['apply'] = { template_path: path };
  if (kind === 'official' || kind === 'notice') {
    // 기안문 두문·결문은 공문 규격 그대로 → 견본에선 단계 서식과 표어(우리 기관 이름이 같은 견본만).
    // 통지문도 기안문 본문(1. 가. 1) 과 끝.)이라 같다: 견본 모드로 짜면 "1." 이 "□", "1)" 이 "ㅇ" 가 되고 둘째 항목이 아래 단계로 갔다.
    // 표 서식 프로필은 표 차례·모양이 같은 문서에만 맞아 새 초안에는 거의 걸리지 않아 넣지 않는다
    const levels = Object.keys(await levelsFrom(path, signal).catch(() => ({}))).length > 0;
    const slogan = ex.head?.slogan && squash(ex.head.org) && squash(ex.head.org) === squash(getSettings().org.name) ? ex.head.slogan : undefined;
    apply = { ...(levels ? { levels_from: path } : {}), ...(slogan ? { slogan } : {}) };
  }
  const ref = {
    kind, label: labelOf(kind), count: docs.length,
    exemplar: { id: ex.id, title: ex.title, name: ex.name, template_path: path },
    skeleton: skeletonOf(ex.skeleton.join('\n')), phrases, apply,
  };
  return { ...ref, text: referenceText(ref) };
}

/** AI 지시문에 넣을 글 */
function referenceText(r: Omit<OrgReference, 'text'>): string {
  const parts = [
    `우리 기관 ${r.label} ${r.count}건에서 뽑은 구성과 표현입니다. 내용은 지시와 참고 문서대로 쓰되, 장·항목의 차례와 항목부호, 맺음 표현은 이 구성을 따르세요.`,
    // 제목에 사람이 들면("… 결과 보고(홍길동 팀장 외 2명)") 제목은 빼고 구성만: 뼈대 줄은 거르는데 이 줄만 그대로 실렸다
    personal(r.exemplar.title) ? '대표 문서의 구성:' : `대표 문서 "${r.exemplar.title.replace(/\d/g, '○')}" 의 구성:`, ...r.skeleton.map((l) => `  ${l}`),
  ];
  // 기안문·통지문의 두문·결문은 앱이 공문 규격대로 넣는다: 본문에 옮겨 쓰면 시행·접수·표어가 두 번 나왔다
  if (r.kind === 'official' || r.kind === 'notice') parts.push('두문(수신·경유·제목)과 결문(발신명의·시행·접수·주소·표어)은 앱이 서식대로 넣으니 본문에 쓰지 마세요.');
  if (r.phrases.length) parts.push('자주 쓰는 표현(○ 는 숫자, 값은 지시대로 바꿔 씀):', ...r.phrases.map((l) => `  - ${l}`));
  return parts.join('\n');
}
