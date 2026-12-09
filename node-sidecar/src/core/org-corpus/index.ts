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
import JSZip from 'jszip';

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
  /** 줄 지문 (같은 문서의 HWP·HWPX 를 둘 다 넣지 않게) */
  prints?: string[];
  /** 글 전체 지문 (줄 지문이 셋도 안 되는 짧은 문서의 HWP·HWPX 를 가른다) */
  whole?: string;
  /** 서식 한 줄 요약 (용지·글꼴·기호) */
  summary: string;
  /** 구성 뼈대: 제목·장·항목부호 줄 (글은 줄임) */
  skeleton: string[];
  /** 표현 후보: 짧은 줄, 숫자는 ○ (같은 갈래 여러 문서에 나온 것이 자주 쓰는 표현) */
  lines: string[];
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
/** 깨진 목록을 옆에 옮겨 두었다는 알림: 옮겨 둔 파일(index.json.broken-시각)이 지금 목록보다 새로우면(다음에 저장할 때까지) 목록마다 싣는다.
 *  파일로 본다: 엔진 메모리에 두면 MCP 엔진이 먼저 읽어 옮겼을 때 앱 화면에는 알림 없이 빈 목록만 보였다 */
function brokenNotice(): string {
  try {
    const at = Math.max(0, ...readdirSync(root()).filter((f) => f.startsWith('index.json.broken-')).map((f) => Number(f.slice('index.json.broken-'.length)) || 0));
    return at && at > (statSync(indexPath(), { throwIfNoEntry: false })?.mtimeMs ?? 0) ? BROKEN_NOTICE : '';
  } catch {
    return '';
  }
}
/** 돌고 있는 넣기 (멈춘 뒤 목록을 새로 읽는 쪽이 넣기가 진행분을 다 넣을 때까지 기다리게) */
const running = new Set<Promise<unknown>>();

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
    const strs = (x: unknown) => (Array.isArray(x) ? x.filter((v): v is string => typeof v === 'string') : []);
    const str = (x: unknown) => (typeof x === 'string' ? x : '');
    // 손으로 고친 목록의 빠지거나 꼴이 다른 칸은 기본값으로: 원문 오류("Cannot read properties of undefined")로 목록·AI 초안이 함께 실패했다
    const docs = c.docs.filter((d) => d && typeof d.id === 'string' && ID_RE.test(d.id) && typeof d.kind === 'string' && knownKind(d.kind))
      .map((d) => ({ ...d, name: str(d.name) || `${d.id}.hwpx`, title: str(d.title) || str(d.name) || d.id, path: str(d.path), summary: str(d.summary), sha1: str(d.sha1), added_at: str(d.added_at), skeleton: strs(d.skeleton), lines: strs(d.lines), ...(d.prints ? { prints: strs(d.prints) } : {}), rich: typeof d.rich === 'number' ? d.rich : undefined }));
    const exemplars = Object.fromEntries(Object.entries(c.exemplars ?? {}).filter(([k, id]) => knownKind(k) && docs.some((d) => d.id === id)));
    const picked = strs(c.picked).filter((k) => exemplars[k]);
    return { version: 1, docs, exemplars, ...(picked.length ? { picked } : {}) };
  } catch (err) {
    // 깨진 목록은 지우지 않고 옆에 남긴 뒤 빈 목록으로 (다음 저장이 덮어쓰지 않게)
    const keep = `${indexPath()}.broken-${Date.now()}`;
    await rename(indexPath(), keep).catch(() => undefined);
    logger.warn(`우리 기관 문서 모음 목록을 읽지 못해 옮겨 두었습니다: ${keep} (${errorText(err)})`);
    return { version: 1, docs: [], exemplars: {} };
  }
}

async function save(c: OrgCorpus): Promise<void> {
  mkdirSync(root(), { recursive: true });
  await atomicWriteFile(indexPath(), JSON.stringify(c, null, 1));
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
const TITLE_NAME = new RegExp(`(?:${TITLES})\\s*[가-힣][가-힣○◯*]{1,3}(?![가-힣])|(?<![가-힣])[가-힣]{2,4}\\s+(?:${TITLES})(?![가-힣])`);
const NAME_ROW = /^(?:[가-힣]{3}\s+)+[가-힣]{3}$/;
/** 이름 뒤 기관장 ("홍길동 가온시장은 …") */
const NAME_HEAD = /(?<![가-힣])[가-힣]{3}\s+[가-힣]{1,6}(?:시장|구청장|군수|도지사|교육감|청장|원장|총장)(?:은|는|이|가|을|를|의)?(?![가-힣])/;
/** kordoc 이 HTML 로 낸 표 줄 */
const HTML_LINE = /<\/?(?:table|tr|td|th|tbody|thead|br)\b/i;
/** 흔한 성씨 + 한두 글자 = 이름 꼴 (직위가 없는 이름을 가린다) */
const SURNAME = '(?:남궁|선우|제갈|황보|독고|사공|서문|[김이박최정강조윤장임한오서신권황안송류유홍전고문양손배백허남심노하곽성차주우구민진나지엄채원천방공현함변염여추도소석선설마길연위표명기반왕금옥육인맹제모탁국어은편용예봉])';
const NAME = `${SURNAME}[가-힣○◯]{1,2}`;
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
/** 부호를 뗀 줄로도 본다 ("□ 감사관 홍길동" · "ㅇ 김가온 이가온") */
const personal = (line: string) => {
  const bare = line.replace(MARK, '').trim();
  return CONTACT.test(line) || TITLE_NAME.test(line) || NAME_HEAD.test(line) || NAME_ROW.test(bare) || RANK_NAME.test(line) || NAME_FORMS.test(line)
    || (bare === line.trim() && SIGN_ROW.test(bare));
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
      if (!tag || TITLE_NAME.test(tag) || NAME_HEAD.test(tag) || NAME_ROW.test(tag.trim()) || RANK_NAME.test(tag) || NAME_FORMS.test(tag)) continue;
      rest = `${tag.trim()}:`;
    } else if (SUB_MARK.test(m[0].trim())) {
      // 하위 항목은 부호와 이름표만: 사람 이름 꼴을 다 알아볼 수 없어(직함 없는 이름·별명) 값을 AI 지시문에 싣지 않는다
      rest = tag ? `${tag.trim()}:` : '…';
    }
    out.push(`${' '.repeat(Math.min(indent, 8))}${m[0].trim()} ${rest.length > 28 ? rest.slice(0, 28).trimEnd() : rest}`.trimEnd());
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

/** 줄 지문이 95% 넘게 겹치면 같은 문서 (같은 문서의 HWP·HWPX 는 0.99 넘게 겹친다. 틀이 같은 정기 보고는 표·본문의 숫자가 갈린다.
 *  제목으로는 가르지 않는다: HWP·HWPX 를 다시 읽은 첫 줄이 서로 다를 때가 있다) */
function sameDoc(d: OrgDoc, prints: string[], whole: string): boolean {
  // 짧은 문서(줄 지문 셋 미만)는 글 전체 지문으로: 같은 문서의 HWP·HWPX 가 둘 다 들어가 그 줄이 "자주 쓰는 표현"으로 올라갔다
  if (d.whole && d.whole === whole) return true;
  if (!d.prints) return false;
  const n = Math.min(d.prints.length, prints.length);
  if (n < 3) return false;
  const set = new Set(d.prints);
  return prints.filter((x) => set.has(x)).length / n >= 0.95;
}

/** 제목: 기안문 "제목" 줄 → 서식 읽기가 글자 크기·상자로 찾은 제목 → 맨 앞 "# " 줄 → 글이 있는 첫 줄.
 *  표·그림·표어·기관 이름·날짜·보도시점·"1. 관련" 줄은 제목이 아니다(실문서 276건 중 111건이 그런 줄을 제목으로 보였다) */
function titleOf(markdown: string, name: string, big?: string, head?: OrgDoc['head']): string {
  const clean = (l: string) => l.replace(/<[^>]{1,40}>/g, '').replace(/\*\*/g, '').replace(/^#+\s*/, '').replace(/\\(.)/g, '$1').replace(/\s+/g, ' ').trim();
  const junk = (t: string) => !t || t.length < 4 || /^!\[|^\|/.test(t) || HTML_LINE.test(t) || FRAME_LINE.test(t)
    || /^[\d\s.,:~()년월일시분요화수목금토-]+$/.test(t) || /보도\s*(?:시점|일시)|배포\s*일시|엠바고/.test(t) || /^\d{1,2}\.\s*관련/.test(t)
    || [head?.slogan, head?.org].some((x) => x && squash(x) === squash(t));
  const subject = /^\s*제\s?목\s*[:：]?\s*(\S.*)$/m.exec(markdown)?.[1];
  const candidates = [subject, big, ...markdown.split('\n').filter((l) => /^#\s/.test(l)), ...markdown.split('\n')];
  const pick = candidates.map((l) => clean(l ?? '')).find((t) => !junk(t));
  return (pick ?? '').slice(0, 80) || name.replace(/\.[^.]+$/, '');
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
  const fresh: OrgDoc[] = [];
  let stopped: unknown = null;
  let committed = 0;
  let added = 0;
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
    const same = [...known.docs, ...fresh].find((d) => sameDoc(d, prints, whole));
    if (same) { skipped.push({ path: f.path, reason: `이미 넣은 문서입니다(같은 내용: ${same.name}).` }); return; }
    const id = m.sha1.slice(0, 12);
    mkdirSync(join(root(), 'files'), { recursive: true });
    // 사본 자리가 심볼릭 링크면 링크만 지우고 새로 쓴다 (따라가면 앱 데이터 밖 파일을 덮었다)
    await rm(sampleFile(id), { force: true });
    // 같은 파일을 동시에 두 번 넣으면 다른 넣기가 그새 같은 사본(같은 해시)을 썼다: 그대로 둔다
    await writeFile(sampleFile(id), m.bytes, { flag: 'wx' }).catch((err: NodeJS.ErrnoException) => { if (err.code !== 'EEXIST') throw err; });
    fresh.push({
      id, path: f.path, name: f.name, title: titleOf(m.markdown, f.name, m.titleText, m.head), kind: m.preset, added_at: new Date().toISOString(), sha1: m.sha1, prints, whole,
      summary: m.summary, skeleton: skeletonOf(m.markdown), lines: phraseLines(m.markdown),
      ...(m.head ? { head: m.head } : {}),
      rich: m.rich,
    });
    // 열 건마다 목록에 넣는다: 끝에 한 번만 저장하면 넣는 도중 엔진이 꺼질 때 목록은 비고 사본만 남았다
    if (fresh.length - committed >= COMMIT_EVERY) {
      const r = await commit(fresh.slice(committed));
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
  const done = await commit(fresh.slice(committed));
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
/** 새 문서를 잠금 안에서 목록에 합쳐 저장한다 (이미 있는 파일은 건너뜀) */
function commit(docs: OrgDoc[]): Promise<{ c: OrgCorpus; added: number; dups: OrgDoc[] }> {
  return locked(async () => {
    const c = await load();
    let added = 0;
    const dups: OrgDoc[] = [];
    for (const d of docs) {
      if (c.docs.some((x) => x.sha1 === d.sha1)) { dups.push(d); continue; }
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

/** 목록에 없는 사본 파일 정리 (넣는 도중 엔진이 꺼져 남은 것). 넣기가 돌지 않을 때만, 한 시간 넘은 것만 */
async function dropOrphans(c: OrgCorpus): Promise<void> {
  if (running.size) return;
  const ids = new Set(c.docs.map((d) => d.id));
  const dir = join(root(), 'files');
  let names: string[] = [];
  try { names = readdirSync(dir); } catch { return; }
  for (const n of names) {
    const id = n.replace(/\.hwpx$/, '');
    if (!ID_RE.test(id) || ids.has(id)) continue;
    const st = statSync(join(dir, n), { throwIfNoEntry: false });
    if (st && Date.now() - st.mtimeMs > 60 * 60 * 1000) await rm(join(dir, n), { force: true }).catch(() => undefined);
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
  for (const d of docs) {
    for (const l of new Set(d.lines)) if (!personal(l) && !FRAME_LINE.test(l) && !frame.has(squash(l))) counts.set(l, (counts.get(l) ?? 0) + 1);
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
