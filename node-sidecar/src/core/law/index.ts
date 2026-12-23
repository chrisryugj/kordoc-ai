/** 법령 근거 확인 — 글·문서 속 「법령명」 제N조 인용을 찾아 법제처 현행 법령과 대조 (law_check·law_test)
 *
 * 폐쇄망 모드·아이디(OC) 없음이면 인용 찾기만 한다(checked:false). 법제처 통신은 drf.ts(net-guard 관문 경유).
 * 상태: ok(법령·조문·항·호·목 있음) · article_missing(조·항·호·목 없음·삭제, missing·reason 에 어느 단계인지) · renamed(옛 이름, current_name=현행 이름)
 *       · not_found(현행 법령에 없음, 비슷한 이름이 있으면 current_name) · unchecked(묻지 못함·자치법규)
 * 더해서: 인용 문장과 조문 내용 맞춰 보기(match.ts, 낱말 겹침 + AI 가 있으면 앞의 MAX_AI 건 판단),
 *        문서 날짜(시행일) 당시 판과 현행 비교(changed_since: 개정됨·그 당시엔 없던 조문·지금은 삭제, asof.ts).
 * checks 에 확인한 것·확인 못 한 것을 까닭까지 남긴다.
 */

import type { LawCheckResult, LawCitation } from '../../types/rpc-contract.js';
import { getSettings, secretUnreadable } from '../../infra/config.js';
import { OfflineBlockedError } from '../../infra/net-guard.js';
import { sendProgress } from '../../infra/progress.js';
import { parseDoc } from '../converter/index.js';
import { cacheSave } from './cache.js';
import { aiConfigured } from '../../infra/llm/index.js';
import { isIsoDate, todayIso } from '../inbox/dates.js';
import { articleFull, findLevel, josa, ro } from './article.js';
import { documentDate, koDate, sameText, wordDiff, ymd } from './asof.js';
import { findCitations, normalizeText, normName, type FoundCitation } from './cite.js';
import { aiMatch, citingSentence, wordMatch } from './match.js';
import { LawAuthError, LawNetError, LawNoticeError, articleKey, lawArticles, searchLaws, type ArticleInfo, type DrfOptions, type LawNetKind, type LawRow } from './drf.js';

export const NOTE_OFFLINE = '폐쇄망 모드라 법제처에 묻지 않았습니다. 인용만 찾았습니다.';
export const NOTE_NO_OC = '설정 › 법령 확인에서 법제처 Open API 아이디(OC)를 넣으면 현행 법령과 대조합니다.';
const NOTE_NONE = '법령 인용이 없어 확인할 것이 없습니다.';
const NOTE_AUTH = '법제처가 아이디(OC)를 확인하지 못해 대조하지 않았습니다. 설정 › 법령 확인에서 아이디를 고치고 연결 확인을 눌러 보세요.';
const NOTE_NET = '법제처에 연결하지 못한 인용은 확인하지 못했습니다. 인터넷 연결을 확인하고 다시 확인하세요.';
const NOTE_MAINT = '법제처 누리집이 점검 중이라(점검 안내로 넘겨짐) 대조하지 못한 인용이 있습니다. 점검이 끝난 뒤 다시 확인하세요.';
/** 법령 검색은 됐는데 조문만 받지 못했다(시간 초과·연결 끊김): 인터넷은 된다 */
const NOTE_ARTICLE_NET = '법제처에서 조문을 받지 못해(시간 초과·연결 끊김) 법령 이름만 확인한 인용이 있습니다. 잠시 뒤 다시 확인하세요.';
/** 법령 자료 대신 웹 페이지(HTTP 200 HTML)가 왔다: 기관 보안 장비의 차단 안내이거나 점검 안내 */
const NOTE_PAGE = '법제처 주소에서 법령 자료 대신 웹 페이지가 와서(기관 보안 장비의 차단 안내이거나 법제처 점검 안내) 대조하지 못한 인용이 있습니다. 브라우저로 www.law.go.kr 이 열리는지 확인하고, 막혀 있으면 기관 정보통신 담당자에게 문의하세요.';
/** 연결은 됐는데 법제처 서버가 오류로 답했다(503 등) */
const noteServer = (status: string) => `법제처 서버가 오류(${status})로 답해 대조하지 못한 인용이 있습니다. 인터넷 문제가 아니니 잠시 뒤 다시 확인하세요.`;
/** 법제처가 연결은 됐는데 오류 안내(요청 한도 등)를 줬다: 인터넷 탓이 아니니 법제처가 준 까닭을 그대로 */
const noteNotice = (reason: string) => `법제처가 "${reason}"라고 답해 대조하지 못한 인용이 있습니다. 법제처 안내대로 한 뒤 다시 확인하세요.`;
const NOTE_LOCAL = '조례 같은 자치법규는 법제처 현행 법령 목록에 없어 대조하지 않았습니다.';
/** 문서 하나에서 법제처에 물을 법령 수 상한 */
const MAX_LAWS = 30;
const NOTE_LIMIT = `법령이 많아 앞의 ${MAX_LAWS}개만 대조했습니다.`;
/** 문서 하나에서 법제처에 묻는 데 쓰는 시간 상한. 받지 못함이 잇달아 두 번이면 그 갈래를 그만 묻는 규칙은 느리지만 실패하지 않는 서버에는
 *  걸리지 않는다: 요청마다 9초(시간 초과 10초 바로 아래)면 인용 40개 문서(법령 상한 30개)에 요청 80번, 약 12분이었다(1/10 축척 실측 72.8초).
 *  제때 답하는 법제처는 요청 사이 간격(0.15초)까지 쳐도 80번에 1분 안쪽이다 */
const SLOW_BUDGET_MS = 3 * 60_000;
const NOTE_SLOW = '법제처 응답이 느려 정해 둔 시간 안에 묻지 못한 인용은 확인하지 못했습니다. 잠시 뒤 다시 확인하세요.';

const ERR_AUTH = '법제처가 아이디(OC)를 확인하지 못했습니다. open.law.go.kr에 신청한 아이디가 맞는지, 신청할 때 등록한 IP 주소·도메인이 이 PC와 맞는지 확인하세요.';
const ERR_NET = '법제처에 연결하지 못했습니다. 인터넷 연결을 확인하고 다시 시험하세요.';
const ERR_MAINT = '법제처 누리집이 점검 중입니다(점검 안내로 넘겨짐). 점검이 끝난 뒤 다시 시험하세요.';
const ERR_PAGE = '법제처 주소에서 법령 자료 대신 웹 페이지가 왔습니다(기관 보안 장비의 차단 안내이거나 법제처 점검 안내). 브라우저로 www.law.go.kr 이 열리는지 확인하고, 막혀 있으면 기관 정보통신 담당자에게 문의하세요.';
const errServer = (status: string) => `법제처 서버가 오류(${status})로 답했습니다. 인터넷 문제가 아니니 잠시 뒤 다시 시험하세요.`;
const errNotice = (reason: string) => `법제처가 "${reason}"라고 답했습니다. 법제처 안내대로 한 뒤 다시 시험하세요.`;

/** 저장한 법제처 아이디를 풀지 못해 빈 칸일 때의 안내. 없으면 null(정말 넣지 않음).
 *  Windows 는 아이디를 이 PC 의 암호 키로 암호화해 두는데, 그 키는 앱이 자격 증명 관리자에서 읽어 앱 엔진에만 넘긴다:
 *  AI 프로그램이 띄운 MCP 엔진은 풀 수 없어 "아이디를 넣으세요"만 보였다(이미 넣은 사람에게 할 일이 없는 안내) */
function lockedOcNote(): string | null {
  const why = secretUnreadable('law');
  if (!why) return null;
  if (why === 'changed') return '저장한 법제처 아이디(OC)를 풀지 못했습니다(이 PC 의 암호 키가 바뀜). 설정 › 법령 확인에서 아이디를 다시 넣고 저장하세요.';
  return process.argv.includes('--mcp')
    ? '이 PC 는 법제처 아이디(OC)를 암호화해 저장해서, AI 프로그램에 연결한 KorDoc AI 에서는 읽지 못해 대조하지 않았습니다. 현행 법령 대조는 KorDoc AI 앱을 열어 결재 전 점검에서 하세요.'
    : '이번 실행에서 이 PC 의 암호 키를 읽지 못해 저장한 법제처 아이디(OC)를 풀지 못했습니다. 앱을 끝냈다 다시 켜세요.';
}

type Options = Pick<DrfOptions, 'base' | 'timeoutMs'> & { /** 오늘 (시험용, YYYY-MM-DD) */ today?: string; /** 법제처에 묻는 시간 상한 (시험용) */ budgetMs?: number };
type Params = { text?: string; path?: string; ai?: boolean; as_of?: string };
/** 그 당시 판을 물을 법령 수 상한 */
const MAX_HISTORY = 10;
/** 문서 하나에서 AI 로 맞춰 볼 인용 수 상한 */
const MAX_AI = 5;

type Resolution =
  | { kind: 'found'; name: string; row: LawRow; arts?: Record<string, ArticleInfo> | null; then?: Then }
  | { kind: 'renamed'; name: string; current: string }
  | { kind: 'missing'; name: string; suggestion?: string }
  | { kind: 'unchecked'; name: string; reason: 'local' | 'net' | 'limit' | 'slow' };

/** 자치법규는 target=law 에 없다: 조례·조례 시행규칙, 또는 ○○시·군·구·도로 시작하는 이름(못 찾았을 때만) */
const isOrdinance = (name: string) => /조례(?: ?시행규칙)?$/.test(name);
const looksLocal = (name: string) => /^[가-힣]{1,6}(?:특별시|광역시|특별자치시|특별자치도|도|시|군|구) /.test(name);
const SUB = /\s*(?:시행령|시행규칙)$/;

/** 법제처 법령 화면 주소 (law.go.kr/법령/이름/제N조 → 현행 판으로 열린다) */
function lawUrl(name: string, jo?: number, branch?: number): string {
  return `https://www.law.go.kr/법령/${name.replace(/\s+/g, '')}${jo ? `/제${jo}조${branch ? `의${branch}` : ''}` : ''}`;
}

/** 현행 행 중 이름(또는 약칭)이 정확히 같은 것 — 띄어쓰기·가운뎃점은 무시 */
function exactRow(rows: LawRow[], name: string): LawRow | undefined {
  const n = normName(name);
  return rows.find((r) => r.current && normName(r.name) === n) ?? rows.find((r) => r.current && r.abbr !== '' && normName(r.abbr) === n);
}

/** 글자 둘씩 겹침(Dice) — 0~1 */
function similarity(a: string, b: string): number {
  const grams = (s: string) => {
    const m = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i++) m.set(s.slice(i, i + 2), (m.get(s.slice(i, i + 2)) ?? 0) + 1);
    return m;
  };
  const x = grams(normName(a));
  const y = grams(normName(b));
  let inter = 0;
  let total = 0;
  for (const [g, c] of x) { inter += Math.min(c, y.get(g) ?? 0); total += c; }
  for (const c of y.values()) total += c;
  return total ? (2 * inter) / total : 0;
}

function closest(name: string, rows: LawRow[]): string | undefined {
  let best: string | undefined;
  let score = 0.5;
  for (const r of rows) {
    const s = r.current ? similarity(name, r.name) : 0;
    if (s > score) { score = s; best = r.name; }
  }
  return best;
}

/** 확인 안 한 인용의 주소 — 이름이 확실할 때만(따옴표 없는 이름은 앞 어절이 섞였을 수 있다), 자치법규는 빼고 */
const uncheckedUrl = (f: FoundCitation) => (f.names.length === 1 && !isOrdinance(f.names[0]) ? { url: lawUrl(f.names[0], f.jo, f.branch) } : {});

function uncheckedAll(found: FoundCitation[], note: string, sentenceOf: Map<FoundCitation, string>, why: string): LawCheckResult {
  return {
    checked: false,
    note,
    unchecked: found.length,
    citations: found.map((f) => {
      const sentence = sentenceOf.get(f);
      return {
        text: f.texts[0],
        law: f.names[0],
        ...(f.article ? { article: f.article } : {}),
        ...levelOf(f),
        status: 'unchecked' as const,
        ...(sentence ? { sentence } : {}),
        ...uncheckedUrl(f),
      };
    }),
    checks: {
      done: ['인용 찾기(법령 이름·조·항·호·목)'],
      skipped: [`법령 이름과 조문이 현행 법령에 있는지: ${why}`, '인용 문장과 조문 내용: 법제처 원문을 받지 못해 비교하지 않았습니다', '그 당시 조문: 법제처 연혁을 받지 못해 비교하지 않았습니다'],
    },
  };
}

const levelOf = (f: FoundCitation) => ({
  ...(f.paragraph ? { paragraph: f.paragraph } : {}),
  ...(f.item ? { item: f.item } : {}),
  ...(f.subitem ? { subitem: f.subitem } : {}),
});

async function readText(p: { text?: string; path?: string }, signal?: AbortSignal): Promise<string> {
  if (p.text !== undefined) return p.text;
  if (!p.path) throw new Error('확인할 글이나 파일을 넣으세요.');
  const md = (await parseDoc(p.path, { images: false, ocr: 'off', signal })).markdown;
  // 글자층이 없는 스캔본(받은 공문)은 설정의 글자 읽기로 다시 읽는다: "법령 인용이 없어 확인할 것이 없습니다"로 지나갔다
  return /[가-힣]/.test(md) ? md : (await parseDoc(p.path, { images: false, signal })).markdown;
}

/** 시험·화면 검증용 가짜 법제처 주소 — 이 PC(127.0.0.1·localhost)일 때만, 평소엔 꺼져 있다 */
function testBase(): string | undefined {
  const b = process.env.KORDOC_LAW_BASE;
  return b && /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//.test(b) ? b : undefined;
}

const artName = (jo: number, branch?: number) => `제${jo}조${branch ? `의${branch}` : ''}`;
const unitName = (f: FoundCitation) => (f.subitem ? '목' : f.item ? '호' : f.paragraph ? '항' : '조문');

/** 그 당시 판: arts(조문 목록) · none(그 당시 판을 못 찾음) · net(받지 못함) · limit(상한) */
type Then = { arts: Record<string, ArticleInfo> } | { fail: 'none' | 'net' | 'limit' | 'slow' };

export async function lawCheck(p: Params, signal?: AbortSignal, opts: Options = {}): Promise<LawCheckResult> {
  const raw = await readText(p, signal);
  const found = findCitations(raw);
  if (!found.length) return { citations: [], checked: false, note: NOTE_NONE, unchecked: 0 };
  const text = normalizeText(raw);
  const cites = [...new Set(found.flatMap((f) => [...f.texts, ...f.names]))];
  const sentenceOf = new Map(found.map((f) => [f, citingSentence(text, f.start, f.end, cites)]));

  // 그 당시 조문 기준 날짜: 부른 쪽이 준 날짜(받은 공문 시행일) → 글의 시행일·날짜 줄
  const today = opts.today ?? todayIso();
  const given = p.as_of && isIsoDate(p.as_of) ? { date: p.as_of, source: '받은 공문 시행일' as const } : undefined;
  const asOf = given ?? documentDate(raw, today);
  const asOfLabel = asOf ? `${asOf.source === '문서 날짜' ? '문서 날짜' : '공문 시행일'}(${koDate(asOf.date)})` : '';

  const s = getSettings();
  if (s.privacy.offline) return uncheckedAll(found, NOTE_OFFLINE, sentenceOf, '폐쇄망 모드라 법제처에 묻지 않았습니다');
  const oc = s.law.oc.trim();
  if (!oc) {
    const locked = lockedOcNote();
    return uncheckedAll(found, locked ?? NOTE_NO_OC, sentenceOf, locked ? '저장한 법제처 아이디(OC)를 풀지 못했습니다' : '법제처 Open API 아이디(OC)가 없습니다');
  }
  const o: DrfOptions = { ...opts, base: opts.base ?? testBase(), oc, signal };
  // 묻는 시간이 상한을 넘으면 새 물음을 시작하지 않는다 (하던 물음은 요청마다의 시간 초과로 끝난다)
  const startedAt = Date.now();
  const late = () => Date.now() - startedAt > (opts.budgetMs ?? SLOW_BUDGET_MS);

  let asked = 0;
  // 받지 못함이 잇달아 두 번이면 그 갈래(검색·조문·연혁)는 더 묻지 않는다: 시간 초과마다 10초씩 기다린다.
  // 갈래마다 센다: 하나로 세면 검색이 될 때마다 0 으로 돌아가 조문만 막힌 때 법령마다 시간 초과를 기다렸다(6개면 6번)
  const fails = { search: 0, article: 0, history: 0 };
  /** 받지 못한 까닭 (안내 문장을 고른다) */
  const kinds = new Set<LawNetKind>();
  let server = '';
  /** 법제처가 준 오류 안내(연결은 됨) */
  let notice = '';
  const sawNetError = (err: LawNetError) => {
    kinds.add(err.kind);
    if (err.kind === 'server') server = err.message;
    if (err instanceof LawNoticeError) notice = err.reason;
  };
  let histAsked = 0;
  const thenOf = async (name: string, row: LawRow): Promise<Then | undefined> => {
    if (!asOf || (row.ef && ymd(asOf.date) >= row.ef)) return undefined; // 그날 시행 중이던 판이 현행
    if (fails.history >= 2) return { fail: 'net' };
    if (late()) return { fail: 'slow' };
    if (histAsked >= MAX_HISTORY) return { fail: 'limit' };
    histAsked++;
    try {
      const until = ymd(asOf.date);
      const pickFrom = (rows: LawRow[]) => rows.filter((r) => r.id === row.id && r.ef && r.ef <= until).sort((x, y) => y.ef.localeCompare(x.ef))[0];
      const pick = pickFrom(await searchLaws('eflaw', '', o, { until, lid: row.id })) ?? pickFrom(await searchLaws('eflaw', name, o, { until }));
      // 현행 글을 쓰는 것은 같은 판(법령일련번호와 시행일이 같음)일 때만: 한 번 공포된 개정이 부칙으로 시행일 둘로 나뉘면 같은 일련번호에
      // 시행일이 다른 판이 있어, 현행 글을 그 당시 글로 써서 그 뒤 개정·신설된 조문을 놓쳤다
      const then: Then = !pick ? { fail: 'none' } : { arts: pick.mst === row.mst && pick.ef === row.ef ? await lawArticles(row.mst, o) : await lawArticles(pick.mst, o, { efYd: pick.ef }) };
      // 연혁 검색이 되고 조문은 막힌 때도 두 번에서 멈추게, 다 받았을 때만 0 으로
      fails.history = 0;
      return then;
    } catch (err) {
      if (!(err instanceof LawNetError)) throw err;
      sawNetError(err);
      fails.history++;
      return { fail: 'net' };
    }
  };

  const resolve = async (names: string[], needArticles: boolean): Promise<Resolution> => {
    const first = names[0];
    if (isOrdinance(first)) return { kind: 'unchecked', name: first, reason: 'local' };
    if (asked >= MAX_LAWS) return { kind: 'unchecked', name: first, reason: 'limit' };
    if (fails.search >= 2) return { kind: 'unchecked', name: first, reason: 'net' };
    if (late()) return { kind: 'unchecked', name: first, reason: 'slow' };
    asked++;
    try {
      const seen: LawRow[] = [];
      let hit: { name: string; row: LawRow } | undefined;
      if (names.length === 1) {
        const rows = await searchLaws('law', first, o);
        const row = exactRow(rows, first);
        if (row) hit = { name: first, row };
        seen.push(...rows);
      } else {
        // 따옴표 없이 쓴 법령명은 어디서 시작하는지 모른다(후보 = 인용한 글의 끝 어절들). 짧은 후보부터 묻고, 찾아진 법령 가운데
        // 이름(또는 약칭)이 인용한 글의 끝 어절들과 같은 것이 있으면 그 법령이다. 여럿이면 가장 긴 이름
        // ("…하나인 공공기관의 정보공개에 관한 법률" → 공공기관의 정보공개에 관한 법률). 대개 첫 물음에서 끝난다
        // 법제처에는 가장 짧은 후보(마지막 어절들) 하나만 보낸다: 긴 후보는 앞의 문장 어절("민원인 홍길동이 …")까지 담아 사람 이름이
        // 검색어로 나갔다. 검색은 이름 일부로도 찾으니 짧은 후보로 받은 법령 가운데 끝 어절이 맞는 것을 고른다
        const words = first.split(/\s+/);
        const tails = new Set(words.map((_, k) => normName(words.slice(k).join(' '))));
        const nameOf = (r: LawRow) => (tails.has(normName(r.name)) ? r.name : r.abbr !== '' && tails.has(normName(r.abbr)) ? r.abbr : '');
        const query = names[names.length - 1];
        const rows = await searchLaws('law', query, o);
        const row = rows.filter((r) => r.current && nameOf(r)).sort((a, b) => normName(nameOf(b)).length - normName(nameOf(a)).length)[0];
        if (row) hit = { name: row.name, row };
        seen.push(...rows);
      }
      fails.search = 0;
      if (hit) {
        if (!needArticles) return { kind: 'found', ...hit };
        // 조문을 잇달아 못 받았으면 이름만 확인한 채로 둔다 (arts: null)
        if (fails.article >= 2) return { kind: 'found', ...hit, arts: null };
        let arts: Record<string, ArticleInfo> | null;
        try {
          arts = await lawArticles(hit.row.mst, o);
          fails.article = 0;
        } catch (err) {
          if (!(err instanceof LawNetError)) throw err;
          sawNetError(err);
          fails.article++;
          return { kind: 'found', ...hit, arts: null };
        }
        return { kind: 'found', ...hit, arts, then: await thenOf(hit.name, hit.row) };
      }
      // 옛 이름이면 eflaw 검색이 같은 법령ID 의 현행 행(바뀐 이름)을 함께 준다. 따옴표 없는 이름도 짧은 후보로 묻고 끝 어절로 맞춘다
      const words = first.split(/\s+/);
      const tails = names.length === 1 ? new Set([normName(first)]) : new Set(words.map((_, k) => normName(words.slice(k).join(' '))));
      const hist = await searchLaws('eflaw', names.length === 1 ? first : names[names.length - 1], o);
      const old = hist.filter((r) => tails.has(normName(r.name)));
      const ids = new Set(old.map((r) => r.id));
      const now = hist.find((r) => r.current && ids.has(r.id) && !tails.has(normName(r.name)));
      if (now) return { kind: 'renamed', name: old[0]?.name ?? first, current: now.name };
      if (looksLocal(first)) return { kind: 'unchecked', name: first, reason: 'local' };
      if (!seen.length && SUB.test(first)) seen.push(...(await searchLaws('law', first.replace(SUB, ''), o)));
      return { kind: 'missing', name: first, suggestion: closest(first, seen) };
    } catch (err) {
      if (!(err instanceof LawNetError)) throw err;
      sawNetError(err);
      fails.search++;
      return { kind: 'unchecked', name: first, reason: 'net' };
    }
  };

  // 같은 법령명(후보 묶음)은 한 번만 묻는다
  const keyOf = (f: FoundCitation) => f.names.map(normName).join('|');
  const groups = new Map<string, FoundCitation[]>();
  for (const f of found) groups.set(keyOf(f), [...(groups.get(keyOf(f)) ?? []), f]);
  const done = new Map<string, Resolution>();
  try {
    let i = 0;
    for (const [key, fs] of groups) {
      sendProgress({ current: ++i, total: groups.size, message: `법제처 현행 법령과 대조하는 중 (${i}/${groups.size})` });
      done.set(key, await resolve(fs[0].names, fs.some((f) => f.jo)));
    }
  } catch (err) {
    if (err instanceof LawAuthError) return uncheckedAll(found, NOTE_AUTH, sentenceOf, '법제처가 아이디(OC)를 확인하지 못했습니다');
    if (err instanceof OfflineBlockedError) return uncheckedAll(found, NOTE_OFFLINE, sentenceOf, '폐쇄망 모드라 법제처에 묻지 않았습니다');
    throw err;
  } finally {
    await cacheSave();
  }

  const reasons = new Set<string>();
  const histFails = new Set<'none' | 'net' | 'limit' | 'slow'>();
  let thinSentences = 0;
  let checked = false;
  /** 조문까지 대조한 인용 · 이름만 확인하고 조문을 받지 못한 인용 */
  let artChecked = 0;
  let artFailed = 0;
  const rows = found.map((f): { law: string; c: LawCitation } => {
    const r = done.get(keyOf(f))!;
    const at = Math.max(0, f.names.indexOf(r.name));
    const sentence = sentenceOf.get(f);
    const base: LawCitation = {
      text: f.texts[at], law: r.name, ...(f.article ? { article: f.article } : {}), ...levelOf(f), status: 'unchecked',
      ...(sentence ? { sentence } : {}),
    };
    if (r.kind === 'unchecked') {
      reasons.add(r.reason);
      return { law: r.name, c: { ...base, status: 'unchecked', ...(r.reason === 'local' ? {} : uncheckedUrl(f)) } };
    }
    checked = true;
    if (r.kind === 'renamed') return { law: r.current, c: { ...base, status: 'renamed', current_name: r.current, url: lawUrl(r.current), reason: `법령 이름이 「${r.current}」${ro(r.current).slice(r.current.length)} 바뀌었습니다. 조 번호도 현행 법령에서 다시 확인하세요.` } };
    if (r.kind === 'missing') return { law: r.name, c: { ...base, status: 'not_found', ...(r.suggestion ? { current_name: r.suggestion } : {}) } };
    const law = r.row.name;
    if (!f.jo) return { law, c: { ...base, status: 'ok', url: lawUrl(law) } };
    if (r.arts === null) {
      // 이름은 확인했고 조문만 받지 못했다 (이름부터 못 받은 'net' 과 안내가 다르다)
      artFailed++;
      return { law, c: { ...base, status: 'unchecked', url: lawUrl(law, f.jo, f.branch), reason: `법령 이름은 현행 법령에 있습니다. 법제처에서 조문을 받지 못해 ${josa(artName(f.jo, f.branch), '은', '는')} 확인하지 못했습니다.` } };
    }
    artChecked++;
    const art = artName(f.jo, f.branch);
    const a = r.arts?.[articleKey(f.jo, f.branch)];
    let c: LawCitation;
    let nowText: string | undefined;
    let nowSig: string | undefined;
    if (!a || a.deleted) {
      c = {
        ...base, status: 'article_missing', missing: 'article', ...(a ? { article_text: a.text } : {}), url: lawUrl(law),
        reason: a ? `현행 법령에서 삭제된 조문입니다(${a.text}).` : `현행 「${law}」에 ${josa(art, '이', '가')} 없습니다. 조 번호를 확인하세요.`,
      };
    } else {
      const hit = findLevel(a, f, art);
      const shared = { ...(a.title ? { article_title: a.title } : {}), article_text: a.text, article_full: articleFull(a), url: lawUrl(law, f.jo, f.branch) };
      if (hit.missing) {
        c = { ...base, status: 'article_missing', missing: hit.missing, ...shared, ...(hit.text ? { cited_text: hit.text } : {}), reason: hit.reason };
      } else {
        nowText = hit.text;
        nowSig = hit.sig;
        c = { ...base, status: 'ok', ...shared, cited_text: hit.text };
        const m = sentence ? wordMatch(sentence, [a.title ?? '', hit.text ?? ''].join(' '), cites) : undefined;
        if (m) c.match = m;
        else thinSentences++;
      }
    }
    // 그 당시 조문
    if (asOf && r.then === undefined) c.as_of = asOf.date;
    else if (asOf && r.then && 'fail' in r.then) histFails.add(r.then.fail);
    else if (asOf && r.then && 'arts' in r.then) {
      c.as_of = asOf.date;
      const t = r.then.arts[articleKey(f.jo, f.branch)];
      const th = t && !t.deleted ? findLevel(t, f, art) : undefined;
      const thenText = th && !th.missing ? th.text : undefined;
      const unit = unitName(f);
      if (thenText === undefined && nowText !== undefined) {
        c.changed_since = { kind: 'added_later', reason: `${asOfLabel} 당시에는 없던 ${unit}입니다. 그 뒤에 새로 생겼습니다.` };
      } else if (thenText !== undefined && nowText === undefined) {
        c.changed_since = { kind: 'deleted_since', reason: `${asOfLabel} 당시에는 있었으나 지금은 ${c.missing === 'article' && !a ? '없는' : '삭제된'} ${unit}입니다.`, then_text: thenText };
      } else if (thenText !== undefined && nowText !== undefined && !sameText(thenText, nowText)) {
        c.changed_since = { kind: 'amended', reason: `${asOfLabel} 이후 개정되었습니다(현행과 다름).`, then_text: thenText, ...wordDiff(thenText, nowText) };
      } else if (thenText !== undefined && nowText !== undefined && th?.sig && nowSig && th.sig !== nowSig && (thenText.includes('…') || nowText.includes('…'))) {
        // 여기 보이는 글은 길어서 잘린 것이다. 잘린 글은 같아도 전체 글(지문)이 다르면 뒤쪽이 개정된 것이다
        c.changed_since = { kind: 'amended', reason: `${asOfLabel} 이후 개정되었습니다(현행과 다름). 조문이 길어 바뀐 곳이 여기 보이는 부분 밖에 있습니다. 법제처에서 전문을 확인하세요.`, then_text: thenText };
      } else if (thenText === undefined && nowText === undefined && c.reason) {
        c.reason = `${c.reason} ${asOfLabel} 당시에도 없었습니다.`;
      }
    }
    return { law, c };
  });

  // 인용 문장과 조문 내용: AI 가 있으면 낱말이 덜 겹치는 것부터 몇 건만
  const useAi = p.ai !== false && aiConfigured();
  const aiTargets = useAi ? rows.filter((x) => x.c.status === 'ok' && x.c.match && x.c.cited_text).sort((x, y) => (x.c.match!.score ?? 0) - (y.c.match!.score ?? 0)) : [];
  let aiDone = 0;
  for (const x of aiTargets.slice(0, MAX_AI)) {
    signal?.throwIfAborted();
    sendProgress({ current: aiDone + 1, total: Math.min(MAX_AI, aiTargets.length), message: `AI가 인용 문장과 조문 내용을 맞춰 보는 중 (${aiDone + 1}/${Math.min(MAX_AI, aiTargets.length)})` });
    const m = await aiMatch({ sentence: x.c.sentence!, cite: x.c.text, title: x.c.article_title, article: x.c.cited_text!, signal });
    if (m) { x.c.match = m; aiDone++; }
  }

  // 서로 다르게 적었어도 같은 법령·조문이면 한 번만, 조문을 인용한 법령의 "법령만 인용"은 뺀다
  const withArticle = new Set(rows.filter((x) => x.c.article).map((x) => normName(x.law)));
  const seen = new Set<string>();
  const citations = rows.filter((x) => {
    const key = `${normName(x.law)}|${x.c.article ?? ''}`;
    if ((!x.c.article && withArticle.has(normName(x.law))) || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).map((x) => x.c);

  // 받지 못한 까닭에 맞는 안내: 점검 넘김 → 법제처 오류 안내 → 웹 페이지(보안 장비·점검) → 서버 오류 → 연결(이름부터 못 받음·조문만 못 받음)
  const netNote = kinds.has('maint') ? NOTE_MAINT : notice ? noteNotice(notice) : kinds.has('page') ? NOTE_PAGE : kinds.has('server') ? noteServer(server)
    : reasons.has('net') ? NOTE_NET : NOTE_ARTICLE_NET;
  const notes = [
    ...(reasons.has('net') || artFailed ? [netNote] : []),
    ...(reasons.has('local') ? [NOTE_LOCAL] : []),
    ...(reasons.has('limit') ? [NOTE_LIMIT] : []),
    ...(reasons.has('slow') ? [NOTE_SLOW] : []),
  ];

  const checks = { done: [] as string[], skipped: [] as string[] };
  if (checked) {
    checks.done.push('법령 이름');
    // 조문을 하나도 받지 못했으면 조·항·호·목은 확인한 것이 아니다
    if (artChecked || !artFailed) checks.done.push('조·항·호·목이 현행 법령에 있는지');
    if (artFailed) checks.skipped.push(`조·항·호·목: 법제처에서 조문을 받지 못한 인용 ${artFailed}건은 법령 이름만 확인했습니다`);
    const compared = citations.some((c) => c.match);
    if (compared) checks.done.push(aiDone ? `인용 문장과 조문 내용(AI 판단 ${aiDone}건, 나머지는 낱말 비교)` : '인용 문장과 조문 내용(낱말 비교)');
    if (thinSentences) checks.skipped.push(`인용 문장과 조문 내용: ${thinSentences}건은 인용한 문장에 내용이 거의 없어 비교하지 않았습니다`);
    if (compared && p.ai !== false && !useAi) checks.skipped.push('AI 판단: AI가 연결되어 있지 않아 낱말 비교만 했습니다');
    if (aiTargets.length > MAX_AI) checks.skipped.push(`AI 판단: 앞의 ${MAX_AI}건만 AI가 봤고 나머지는 낱말 비교입니다`);
    if (aiTargets.length && aiDone < Math.min(MAX_AI, aiTargets.length)) checks.skipped.push('AI 판단: AI가 답하지 못한 인용은 낱말 비교로 두었습니다');
    if (!asOf) checks.skipped.push('그 당시 조문: 문서에서 시행일이나 날짜를 찾지 못해 현행 법령과만 대조했습니다');
    else {
      if (citations.some((c) => c.as_of)) checks.done.push(`${asOfLabel} 당시 조문과 현행 비교`);
      if (histFails.has('net')) checks.skipped.push(`${asOfLabel} 당시 조문: 법제처에서 그 당시 판을 받지 못해 일부는 비교하지 못했습니다`);
      if (histFails.has('none')) checks.skipped.push(`${asOfLabel} 당시 조문: 그 당시 시행 중이던 판을 찾지 못해 일부는 비교하지 못했습니다`);
      if (histFails.has('slow')) checks.skipped.push(`${asOfLabel} 당시 조문: 법제처 응답이 느려 일부는 비교하지 못했습니다`);
      if (histFails.has('limit')) checks.skipped.push(`${asOfLabel} 당시 조문: 법령이 많아 앞의 ${MAX_HISTORY}개 법령만 비교했습니다`);
    }
  }
  if (reasons.has('net')) checks.skipped.push(notice && !kinds.has('maint') ? '법제처가 오류 안내로 답한 인용은 법령 이름부터 확인하지 못했습니다' : '법제처에서 답을 받지 못한 인용은 법령 이름부터 확인하지 못했습니다');
  if (reasons.has('slow')) checks.skipped.push('법제처 응답이 느려 시간 안에 묻지 못한 인용은 법령 이름부터 확인하지 못했습니다');
  if (reasons.has('local')) checks.skipped.push('조례 같은 자치법규는 법제처 현행 법령 목록에 없어 대조하지 않았습니다');

  return {
    citations, checked, ...(notes.length ? { note: notes.join(' ') } : {}),
    // 대조하지 못한 인용 수 (묻지 못함·조문 못 받음·자치법규·상한): 고칠 것이 0 이어도 다 확인한 것은 아니다
    unchecked: citations.filter((c) => c.status === 'unchecked').length,
    ...(asOf ? { as_of: asOf.date, as_of_source: asOf.source } : {}),
    checks,
  };
}

/** 연결 확인 — 설정의 OC 로 "민법"을 검색해 본다 */
export async function lawTest(signal?: AbortSignal, opts: Options = {}): Promise<{ ok: boolean; error?: string }> {
  const s = getSettings();
  if (s.privacy.offline) return { ok: false, error: '폐쇄망 모드라 법제처에 연결하지 않았습니다. 인터넷 PC에서 설정 › 보안의 폐쇄망 모드를 끄고 시험하세요.' };
  const oc = s.law.oc.trim();
  if (!oc) return { ok: false, error: lockedOcNote() ?? '법제처 Open API 아이디(OC)를 넣고 저장한 뒤 시험하세요.' };
  try {
    const rows = await searchLaws('law', '민법', { ...opts, base: opts.base ?? testBase(), oc, signal, fresh: true });
    return exactRow(rows, '민법') ? { ok: true } : { ok: false, error: '법제처 응답에서 민법을 찾지 못했습니다. 잠시 뒤 다시 시험하세요.' };
  } catch (err) {
    if (err instanceof LawAuthError) return { ok: false, error: ERR_AUTH };
    if (err instanceof LawNetError) {
      const error = err instanceof LawNoticeError ? errNotice(err.reason) : err.kind === 'maint' ? ERR_MAINT : err.kind === 'page' ? ERR_PAGE : err.kind === 'server' ? errServer(err.message) : ERR_NET;
      return { ok: false, error };
    }
    if (err instanceof OfflineBlockedError) return { ok: false, error: err.message };
    throw err;
  } finally {
    await cacheSave();
  }
}
