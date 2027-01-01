/** 공문서 초안 — 지시 + 참고 문서 → generate_hwpx 에 바로 넣는 마크다운
 *
 * 받은 뒤 kordoc 표기법 검사(+개조식 프리셋은 문체 검사)에서 error 가 나오면 지적된 줄만 한 번 고쳐 쓴다.
 * 토큰 알림은 첫 초안만 흘린다 — 고쳐 쓴 최종본은 결과 markdown 으로 온다.
 */

import { lintGongmunText, lintMuncheText, normalizeGongmunPreset, usesGaejosikMunche, type GongmunPreset } from 'kordoc';
import { ask, contextCharBudget, parseJsonLoose, type JsonSchema, UNRESOLVED_NOTE } from '../../infra/llm/index.js';
import { sendProgress, sendReplace } from '../../infra/progress.js';
import { orgCorpusReference } from '../org-corpus/index.js';
import { outOfNumber } from '../redact/cut.js';
import { overlapRatio } from './bm25.js';
import { condense, hasLeftMasks } from './condense.js';
import { asksToMaskText } from './agent-step.js';
import { loadDocs, selectPassages, unseenIn, type LoadedDoc } from './docs.js';
import { headOf } from '../../../studio-plugin/whole-cut.mjs';
import {
  APPEAL_RIGHTS, type DraftKind, formGuide, KIND_GUIDE, KIND_PRESET, LENGTH_GUIDE, LENGTH_TOKENS, MAIN_DOC, MARKDOWN_RULES, pagesGuide, PRESET_LABEL,
} from './draft-guides.js';
import { splitLine } from './fit-lines.js';
import { numbersNote } from './verify.js';
import {
  cleanOutput, DOC_NO, dropGreeting, escapeLineDates, FIDELITY_RULES, fixRecipientLine, fixRelatedLine, orgContext, receivedDocRef, todayText, unwrapDraft,
} from './prompts.js';

export interface DraftParams {
  instruction: string;
  preset?: string;
  kind?: DraftKind;
  references?: string[];
  length?: 'short' | 'medium' | 'long';
  /** 이 쪽 수 안에 들어가게 (정하면 length 대신). 한 장 보고는 분량을 정하지 않으면 1쪽 */
  pages?: number;
  /** 우리 기관 서식 묶음의 그 갈래 구성·표현을 따른다 (문서가 있을 때) */
  org?: boolean;
}

const ROLE = '당신은 한국 행정기관·공공기관·기업의 문서 작성을 돕는 공문서 작성 전문가입니다. 지시와 참고 문서를 바탕으로 바로 결재에 올릴 수 있는 초안을 씁니다.';

/** 지시·메모 상한(글자). 지시·메모는 참고 문서와 달리 줄여 읽지 않고 그대로 보내서, 모델 창이 넉넉해도 이보다 긴 글은 참고 문서로 넣게 한다 */
const INSTRUCTION_MAX = 20_000;
const tooLong = (n: number, max: number) => `지시·메모가 너무 깁니다(${n.toLocaleString('ko-KR')}자). 지금 AI에는 ${max.toLocaleString('ko-KR')}자까지 넣을 수 있습니다. 줄여 쓰거나, 긴 메모는 파일로 저장해 참고 문서로 넣으세요.`;

/** "# 제목" 으로 시작하게 + kordoc 이 모르는 글머리(•·● 등)는 "- " 로 (들여쓰기 그대로) */
function ensureTitle(md: string, instruction: string): string {
  const t = md.trim().replace(/^(\s*)[•●◦▪∙]\s+/gm, '$1- ');
  if (/^#\s+\S/.test(t)) return t;
  const [first, ...rest] = t.split('\n');
  // 굵게만 쓴 첫 줄("**제목**")은 제목이다: 별표 때문에 항목 줄로 보아 지시문을 제목으로 달았다
  const bold = /^\*\*([^*\n]{1,60})\*\*$/.exec(first.trim());
  if (bold) return `# ${bold[1].trim()}\n${rest.join('\n')}`;
  if (first && first.length <= 60 && !/^\s*([-*>|□ㅇ○※]|\d+[.)]|[가-하][.)])/.test(first)) return `# ${first.replace(/^#+\s*/, '').trim()}\n${rest.join('\n')}`;
  return `# ${headOf(instruction.split('\n')[0], 40).trim() || '제목'}\n\n${t}`;
}

/** 불복 안내가 빠진 이의신청 결과 통지에 그 항목을 넣는다: 결과를 알릴 때 꼭 함께 적어야 하는데 모델이 빠뜨린다 */
export function withAppealRights(md: string): string {
  if (/행정심판|행정소송/.test(md)) return md;
  const lines = md.trimEnd().split('\n');
  const attach = lines.findIndex((l) => /^붙\s*임/.test(l));
  let at = attach < 0 ? lines.length : attach;
  while (at > 0 && !lines[at - 1].trim()) at--;
  const no = lines.slice(0, at).reduce((n, l) => Number(/^(\d{1,2})\.\s/.exec(l)?.[1] ?? n), 0);
  // 본문 끝의 "끝." 은 새 항목 뒤로 옮긴다
  const end = /\s*끝\.\s*$/.test(lines[at - 1]) ? '  끝.' : '';
  lines[at - 1] = lines[at - 1].replace(/\s*끝\.\s*$/, '');
  lines.splice(at, 0, `${no + 1}. ${APPEAL_RIGHTS}`, `  가. 대상이 되는 처분: ○○${end}`);
  return lines.join('\n');
}

/** 답변서 끝의 날짜·낸 기관·받는 위원회. 모델이 빠뜨리면 빈칸으로 넣고, 그 뒤에 붙인 "끝." 은 뗀다 */
export function withSubmissionTail(md: string): string {
  const t = md.trimEnd().replace(/\s*끝\.$/, '');
  return /귀중$/.test(t) ? t : `${t}\n\n${new Date().getFullYear()}. ○. ○.\n\n피청구인 ○○\n\n○○행정심판위원회 귀중`;
}

/** 고쳐 쓸 error 목록 (표기법 + 개조식 문체) */
function lintErrors(md: string, preset: GongmunPreset): Array<{ line: number; text: string }> {
  const out: Array<{ line: number; text: string }> = [];
  for (const f of lintGongmunText(md, { document: true })) {
    if (f.severity === 'error') out.push({ line: f.line, text: `"${f.match}": ${f.message}${f.suggest ? ` (${f.suggest})` : ''}` });
  }
  if (usesGaejosikMunche(preset)) {
    for (const f of lintMuncheText(md)) {
      if (f.severity === 'error') out.push({ line: f.line, text: `"${f.match.slice(0, outOfNumber(f.match, 40, 1))}": ${f.message}${f.suggest ? ` (${f.suggest})` : ''}` });
    }
  }
  return out.slice(0, 15);
}

const FIX_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    lines: {
      type: 'array',
      maxItems: 15,
      items: {
        type: 'object',
        properties: { line: { type: 'integer' }, text: { type: 'string' } },
        required: ['line', 'text'],
        additionalProperties: false,
      },
    },
  },
  required: ['lines'],
  additionalProperties: false,
};

const UNIT: Record<string, number> = { 천: 1e3, 만: 1e4, 십만: 1e5, 백만: 1e6, 천만: 1e7, 억: 1e8, 십억: 1e9, 백억: 1e10, 천억: 1e11, 조: 1e12 };
/** 시각 표기: "오후 2시 30분"·"14시"·"14:30"·"14 : 30" ("3시간"·"24시각제" 는 아니다) */
const CLOCK = /(?:(오전|오후)\s*)?(?<!\d)(\d{1,2})(?:\s*시(?![간각])(?:\s*(\d{1,2})\s*분)?|\s?:\s?(\d{2})(?!\d))/g;
/** 수 하나: 자릿수 쉼표·소수(단위 앞에서만)·만·억·천 단위. 앞의 ' 는 두 자리 연도 */
const AMOUNT = /(['’‘`]\s?)?(\d{1,3}(?:,\d{3})+|\d+)(?:(\.\d+)(?=\s?[천만억조]))?(?:(\s?)(천만|백만|십만|천억|백억|십억|조|억|만|천))?/g;

/** 글 속 수의 값 (표기가 달라도 값이 같으면 같다): 앞 0·자릿수 쉼표·만·억·천 단위·오전과 오후·두 자리 연도.
 *  숫자 글자만 견주었더니 표기법 고쳐 쓰기의 본래 일("오후 2시" → "14:00", "5천원" → "5,000원", "'26. 10. 5." → "2026. 10. 5.")이 모두 거절됐다 */
function numberSet(s: string): string {
  const out = new Set<string>();
  const rest = s.replace(CLOCK, (_m, half: string | undefined, h: string, min: string | undefined, min2: string | undefined) => {
    const hour = half === '오후' && Number(h) < 12 ? Number(h) + 12 : half === '오전' && Number(h) === 12 ? 0 : Number(h);
    out.add(`${hour}:${Number(min ?? min2 ?? 0)}`);
    return ' ';
  });
  // "1억 5천만"·"2만 5천" 처럼 큰 단위에서 작은 단위로 이어 적은 수는 한 값이다
  let last: { value: number; unit: number; end: number } | undefined;
  const values: number[] = [];
  for (const m of rest.matchAll(AMOUNT)) {
    const n = Number(m[2].replace(/,/g, '') + (m[3] ?? ''));
    const unit = m[5] ? UNIT[m[5]] : 1;
    const joined = last && last.unit > unit && unit > 1 && !rest.slice(last.end, m.index).trim();
    if (joined) values[values.length - 1] = last!.value + n * unit;
    // 두 자리 연도('26)는 네 자리로: 올해보다 뒤면 1900년대
    else values.push(m[1] && m[2].length === 2 && !m[5] ? (n > (new Date().getFullYear() % 100) + 10 ? 1900 + n : 2000 + n) : Math.round(n * unit));
    last = { value: values[values.length - 1], unit, end: m.index + m[0].length };
  }
  return [...out, ...[...new Set(values)].sort((a, b) => a - b)].join('|');
}
/** 수·시각 표기를 뺀 글: 줄의 글이 남았는지는 이것으로 본다 ("가. 일시: 오후 2시" → "가. 일시: 14:00" 은 글자로 보면 절반이 바뀐 줄이다) */
const wordsOf = (s: string) => s.replace(/오전|오후/g, ' ').replace(/['’‘`]?\d[\d,.:]*\s?(?:천만|백만|십만|천억|백억|십억|[년월일시분조억만천])?/g, ' ');

/** 고쳐 받은 글 → 그 줄에 넣을 글. 그 줄을 고친 글이 아니면 undefined (첫 초안의 줄 그대로).
 *  줄 번호만 보고 넣었더니 줄이 뒤바뀐 답은 항목 순서를 바꾸고, 고친 까닭을 적은 답은 그 줄의 내용을 지우고,
 *  숫자를 바꾼 답(총무과-1243)은 다른 값을 넣었다. 지적 건수는 그래도 줄어서 그대로 받아들였다 */
function fixedLine(orig: string, answer: string): string | undefined {
  // 보여 준 줄 머리("3줄: ")를 따라 적은 답
  const text = /^\s*\d+줄\s*[:：]/.test(orig) ? answer : answer.replace(/^\s*\d+줄\s*[:：]\s?/, '');
  const [head, body] = splitLine(orig);
  const gotBody = splitLine(text)[1];
  // 글머리 기호·들여쓰기는 첫 초안의 것 (빼고 답하면 번호 없는 문단이 됐다). 기호가 없던 줄은 답 그대로
  const fixed = head.trim() ? head + gotBody.trimEnd() : text.trimEnd();
  const now = head.trim() ? gotBody : text;
  // 첫 초안 글의 대부분이 남고 새 글이 대부분이 아니어야 그 줄을 고친 글이다. 수는 표기만 다르고 값이 같아야 한다
  // 수뿐인 줄("2026.10.5.")은 견줄 글이 없다: 고친 줄도 수뿐이어야 한다
  const [was, got] = [wordsOf(body), wordsOf(now)];
  const kept = /[가-힣A-Za-z]/.test(was) ? overlapRatio(was, got) >= 0.6 && overlapRatio(got, was) >= 0.4 : !/[가-힣A-Za-z]/.test(got);
  if (!kept) return undefined;
  if (numberSet(body) !== numberSet(now)) return undefined;
  return fixed;
}

/** 지적된 줄만 고쳐 받아 그 줄에 바꿔 넣는다. 초안 전체를 다시 쓰게 하면 초안만큼 한 번 더 생성해서 CPU 에서 몇 분이 더 걸린다 */
export async function fixLines(md: string, errors: Array<{ line: number; text: string }>, system: string, signal: AbortSignal, keepMasks = false): Promise<{ markdown: string; redacted: number }> {
  const lines = md.split('\n');
  const nums = [...new Set(errors.map((e) => e.line))].filter((n) => n >= 1 && n <= lines.length);
  if (!nums.length) return { markdown: md, redacted: 0 };
  const listing = nums.map((n) => `${n}줄: ${lines[n - 1]}\n${errors.filter((e) => e.line === n).map((e) => `  - ${e.text}`).join('\n')}`).join('\n\n');
  const r = await ask({
    system,
    messages: [{ role: 'user', content: `다음은 초안에서 표기법 오류가 지적된 줄입니다. 줄마다 지적된 오류만 고친 한 줄을 line(줄 번호)·text 로 답하세요. 내용·글머리 기호는 바꾸지 마세요.\n\n${listing}` }],
    schema: FIX_SCHEMA,
    maxTokens: 150 + nums.length * 150,
    signal,
    stream: false,
  });
  let parsed: { lines?: unknown } | null;
  try { parsed = parseJsonLoose(r.text); } catch { return { markdown: md, redacted: r.redacted }; }
  // 꼴이 다른 답(null·lines 가 객체나 숫자)은 고치지 않은 줄 그대로: 영어 TypeError 로 다 쓴 초안까지 실패했다
  const fixes = Array.isArray(parsed?.lines) ? (parsed.lines as Array<{ line?: unknown; text?: unknown } | null>) : [];
  const out = [...lines];
  for (const it of fixes) {
    // 줄 번호를 "3줄" 로 적은 답도 받는다
    const n = typeof it?.line === 'string' ? Number(/\d+/.exec(it.line)?.[0]) : Number(it?.line);
    if (!it || !nums.includes(n) || typeof it.text !== 'string' || !it.text.trim() || it.text.includes('\n')) continue;
    const fixed = fixedLine(lines[n - 1], keepMasks ? it.text : r.restore(it.text));
    if (fixed !== undefined) out[n - 1] = fixed;
  }
  return { markdown: out.join('\n'), redacted: r.redacted };
}

/** 참고 문서를 예산 안의 글로 — 전체를 봐야 하는 종류(한 장 보고·회의록·회신의 받은 공문)는 줄이고, 나머지는 지시와 가까운 부분만 */
export async function referenceText(docs: LoadedDoc[], kind: DraftKind | undefined, instruction: string, room: number, signal: AbortSignal): Promise<{ text: string; redacted: number; partial?: { read: number; total: number }; picked?: boolean; late?: boolean; unresolved?: string[] }> {
  if (!docs.length) return { text: '', redacted: 0 };
  const whole = (d: LoadedDoc, label: string) => `=== ${label}: ${d.name} ===\n${d.text.trim()}`;
  if (kind === 'onepage' || kind === 'minutes' || kind === 'memo') {
    const focus = kind === 'minutes' ? '안건·발언 요지·결정 사항·할 일(담당·기한)' : kind === 'memo' ? '사실·숫자·날짜·이름·할 일(담당·기한)·결론' : '결론·현황 숫자·주요 내용·향후 계획';
    return condense(docs.map((d) => whole(d, '참고 문서')).join('\n\n'), room, signal, focus);
  }
  let redacted = 0;
  let head = '';
  let partial: { read: number; total: number } | undefined;
  let late: boolean | undefined;
  let unresolved: string[] | undefined;
  let rest = docs;
  const main = kind && MAIN_DOC[kind];
  if (main) {
    const share = docs.length > 1 ? Math.floor(room * 0.7) : room;
    const c = await condense(whole(docs[0], main.label), share, signal, main.focus);
    head = c.text;
    partial = c.partial;
    late = c.late;
    unresolved = c.unresolved;
    redacted += c.redacted;
    rest = docs.slice(1);
  }
  if (!rest.length) return { text: head, redacted, ...(partial ? { partial } : {}), ...(late ? { late } : {}), ...(unresolved ? { unresolved } : {}) };
  const { selected, whole: all } = selectPassages(rest.flatMap((d) => d.passages), instruction, Math.max(800, room - head.length));
  let body = '';
  let lastName = '';
  for (const p of selected) {
    if (p.name !== lastName) { body += `\n\n=== 참고 문서: ${p.name} ===`; lastName = p.name; }
    body += `\n${p.text}`;
  }
  // picked = 길어서 지시와 가까운 조각만 골라 실었다 (부른 쪽이 알린다)
  return { text: `${head}${body}`.trim(), redacted, ...(partial ? { partial } : {}), ...(late ? { late } : {}), ...(all ? {} : { picked: true }), ...(unresolved ? { unresolved } : {}) };
}

export async function draftDocument(params: DraftParams, signal: AbortSignal): Promise<{ markdown: string; redacted: number; org?: { kind: string; label: string; title: string; count: number } }> {
  const instruction = (params.instruction ?? '').trim();
  const kind = params.kind && params.kind in KIND_GUIDE ? params.kind : undefined;
  if (kind === 'memo' && !instruction && !params.references?.length) throw new Error('정리할 메모를 붙여 넣거나 메모 파일을 붙이세요.');
  if (!instruction && !params.references?.length) throw new Error('무엇을 쓸지 지시를 입력하거나 참고 문서를 고르세요.');
  const main = kind && MAIN_DOC[kind];
  if (main && !params.references?.length) throw new Error(main.missing);
  if (instruction.length > INSTRUCTION_MAX) throw new Error(tooLong(instruction.length, INSTRUCTION_MAX));

  const preset = normalizeGongmunPreset(params.preset || (kind ? KIND_PRESET[kind] : undefined));
  const pages = Number.isInteger(params.pages) && params.pages! > 0 ? Math.min(params.pages!, 10) : kind === 'onepage' && !params.length ? 1 : 0;
  const length = pages ? (pages > 1 ? 'long' : 'medium') : params.length ?? 'medium';
  const maxTokens = LENGTH_TOKENS[length] ?? LENGTH_TOKENS.medium;
  const system = [ROLE, FIDELITY_RULES, MARKDOWN_RULES, formGuide(preset, kind), kind ? KIND_GUIDE[kind] : '', pages ? pagesGuide(preset, pages) : LENGTH_GUIDE[length]].filter(Boolean).join('\n\n');

  const docs = params.references?.length ? await loadDocs(params.references, signal) : [];
  // 처분서·점검표를 먼저 붙였어도 이의신청서·심판청구서를 첫 문서로 읽는다
  const at = main?.find ? docs.findIndex((d) => main.find!.test(`${d.name}\n${d.text.slice(0, 2000)}`)) : 0;
  if (at > 0) docs.unshift(...docs.splice(at, 1));
  const org = orgContext();
  // 답변서는 통지문 서식을 빌려 쓸 뿐이라 우리 기관 통지문의 구성을 따르지 않는다
  const orgRef = params.org && kind !== 'appeal' ? await orgCorpusReference(preset, signal) : null;
  const orgForm = orgRef?.text ?? '';
  const budget = await contextCharBudget({ reserveTokens: maxTokens, signal });
  // 모델 창에 들지 않는 지시는 보내기 전에 알린다: 보내면 공급자가 영어 오류("context size is too small")를 냈다.
  // 참고 문서 자리 1,000자와 지시문 틀 400자를 남긴다(아래 room 과 같은 셈)
  const fits = Math.max(0, budget - system.length - org.length - orgForm.length - 1400);
  if (instruction.length > fits) throw new Error(tooLong(instruction.length, fits));
  const room = Math.max(1000, budget - system.length - instruction.length - org.length - orgForm.length - 400);
  const refs = await referenceText(docs, kind, instruction, room, signal);
  let redacted = refs.redacted;
  // 회신의 관련 번호·수신은 받은 공문에서 정해진다 — 요약 전 원문에서 뽑아 따로 주고, 초안이 다르게 쓰면 바로잡는다.
  // 지시에 없는 안부 인사는 소형 모델이 규칙을 어기고 넣어서 걷는다
  const received = kind === 'reply' && docs[0] ? receivedDocRef(docs[0].text) : undefined;
  const finish = (text: string) => {
    let md = ensureTitle(unwrapDraft(cleanOutput(text)), instruction);
    if (!/인사|기원/.test(instruction)) md = dropGreeting(md);
    if (received && !DOC_NO.test(instruction)) md = fixRelatedLine(md, received);
    if (received && !/수신/.test(instruction)) md = fixRecipientLine(md, received);
    if (kind === 'objection') md = withAppealRights(md);
    if (kind === 'appeal') md = withSubmissionTail(md);
    return md;
  };

  const label = kind === 'appeal' ? '행정심판 답변서' : PRESET_LABEL[preset];
  const parts = [
    kind === 'memo'
      ? `[작성 지시]\n아래 메모를 개조식 보고서로 정리하세요.${instruction ? `\n\n[메모]\n${instruction}` : ''}`
      : `[작성 지시]\n${instruction || '참고 문서를 바탕으로 초안을 쓰세요.'}`,
    `[오늘 날짜]\n${todayText()}`,
    org ? `[내 기관 정보]\n${org}` : '',
    orgForm ? `[우리 기관 문서 구성]\n${orgForm}` : '',
    received ? `[받은 공문 번호]\n${received.ref}` : '',
    received?.recipient ? `[회신 받을 곳]\n${received.recipient}` : '',
    refs.text ? `[참고 문서]\n${refs.text}` : '',
    `위 지시${refs.text ? '와 참고 문서' : ''}로 ${label} 초안을 마크다운으로 쓰세요. 문서 본문만 출력하세요.`,
  ].filter(Boolean);

  sendProgress({ current: 1, total: 3, message: `${label} 초안 쓰는 중` });
  const first = await ask({ system, messages: [{ role: 'user', content: parts.join('\n\n') }], maxTokens, signal });
  redacted += first.redacted;
  // 가려서 쓰라는 지시면 모델이 쓴 ● 는 일부러 가린 것이라 되돌리지 않는다 (rewrite.ts 와 같다. 되돌리면 가리라던 연락처가 초안에 들어갔다)
  const keepMasks = asksToMaskText(instruction);
  let markdown = finish(keepMasks ? first.text : first.restore(first.text));
  if (!markdown.replace(/^#.*$/m, '').trim()) throw new Error('AI가 초안을 쓰지 못했습니다. 지시를 조금 더 구체적으로 적어 다시 시도하세요.');

  const errors = lintErrors(markdown, preset);
  /** 2단계(표기법 고쳐 쓰기)가 실패했다: 첫 초안 그대로 돌려주고 알린다 */
  let fixFailed = false;
  if (errors.length) {
    // 화면이 받은 토큰 글을 다듬은 첫 초안으로 바꿔 두게 한다: 고쳐 쓰는 동안 멈추면 결과가 오지 않는다
    sendReplace(escapeLineDates(markdown));
    sendProgress({ current: 2, total: 3, message: `표기법 오류 ${errors.length}건 고쳐 쓰는 중` });
    try {
      const fix = await fixLines(markdown, errors, system, signal, keepMasks);
      redacted += fix.redacted;
      const fixed = finish(fix.markdown);
      // 오류가 줄지 않으면 첫 초안 유지
      if (lintErrors(fixed, preset).length < errors.length) markdown = fixed;
    } catch (err) {
      // 멈춤은 그대로 멈춤. 그 밖의 오류(공급자·연결)는 다 쓴 첫 초안을 버리지 않는다
      if (signal.aborted) throw err;
      fixFailed = true;
    }
  }
  sendProgress({ current: 3, total: 3, message: '초안 완료' });
  const notes = [
    // 답이 길이 한도에서 끊겼으면 알린다 (끝이 빠진 초안이 완성본처럼 보이지 않게)
    first.truncated ? 'AI 답이 길이 한도에서 끊겨 초안의 끝부분이 빠졌습니다. 분량을 줄이거나 다시 만들어 보세요.' : '',
    fixFailed ? '표기법 오류를 AI로 고쳐 쓰지 못해 첫 초안 그대로 두었습니다. 표기법 검사 결과를 보고 직접 고치세요.' : '',
    // 참고 문서가 길어 일부만 읽었으면 알린다 (전체를 읽고 쓴 초안처럼 보이면 빠진 내용을 모른 채 쓴다)
    // 줄여 읽은 요점에 남은 가림 꼴은 이번 질문에선 사용자 글로 보여 first.unresolved 가 못 본다 → 줄여 읽기가 돌려준 덩이로도 본다
    !keepMasks && (first.unresolved?.(markdown) || hasLeftMasks(markdown, refs.unresolved)) ? UNRESOLVED_NOTE : '',
    refs.partial && refs.late ? `AI 답이 느려 ${refs.partial.total}부분으로 나눈 참고 문서를 앞에서부터 ${refs.partial.read}부분만 읽고 썼습니다. 빠진 내용이 없는지 원문과 견주세요.`
      : refs.partial ? `참고 문서가 길어 ${refs.partial.total}부분으로 나눈 뒤 처음부터 끝까지 고르게 ${refs.partial.read}부분만 읽고 썼습니다. 빠진 내용이 없는지 원문과 견주세요.` : '',
    // 골라 읽은 초안도 알린다 (칸 채우기와 같다): 알림이 없어 문서 전체를 읽고 쓴 초안처럼 보였다
    refs.picked ? '참고 문서가 길어 지시와 가까운 부분만 읽고 썼습니다. 빠진 내용이 없는지 원문과 견주세요.' : '',
    // 지어낸 숫자를 사람이 바로 찾게 한다. 우리 기관 문서에서 가져온 구성 글은 견주는 자료에 넣지 않는다: 지난 문서의 숫자가 들어와도 알린다
    numbersNote(markdown, [instruction, todayText(), org, kind === 'objection' ? APPEAL_RIGHTS : '', received?.ref ?? '', received?.recipient ?? '', ...docs.map((d) => d.text)]),
    unseenIn(docs),
    kind === 'objection' ? '행정심판·행정소송 기간(90일)은 행정기본법 제36조에 따라 적었습니다. 그 처분의 법령에 다른 기간이 있으면 고치세요.' : '',
  ].filter(Boolean);
  return {
    markdown: escapeLineDates(markdown), redacted,
    ...(notes.length ? { note: notes.join(' ') } : {}),
    ...(orgRef ? { org: { kind: orgRef.kind, label: orgRef.label, title: orgRef.exemplar.title, count: orgRef.count } } : {}),
  };
}
