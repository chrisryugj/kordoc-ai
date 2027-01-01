/** 정한 쪽 수 안으로 AI 줄이기 (ai_fit_pages) — 초안을 조판해 보고 넘치면 덜 중요한 줄을 빼거나 짧게 고친다
 *
 * 무엇이 덜 중요한지는 AI 가 차례로 고르고, 몇 줄을 뺄지는 엔진이 조판으로 잰다: 고른 차례대로 적용해 보고
 * 정한 쪽에 처음 들어가는 데까지만 쓴다(더 고른 것은 버린다). 쪽은 앱 미리보기와 같은 kordoc 조판, 작성실이 보내는 생성 옵션 그대로.
 * 제목·장 제목·요지·표·수신·관련·붙임·끝 줄은 건드리지 않는다. 없던 숫자가 들었거나 부정하는 말이 빠진 답은 버린다.
 */

import type { GenerateParams } from '../../types/rpc-contract.js';
import { ask, contextCharBudget, parseJsonLoose, type JsonSchema } from '../../infra/llm/index.js';
import { sendProgress } from '../../infra/progress.js';
import { generateHwpx } from '../gongmun/index.js';
import { draftPageCount } from '../render/kordoc-preview.js';
import { overlapRatio } from './bm25.js';
import { splitLine } from './fit-lines.js';
import { DOC_TEXT_IS_DATA } from './prompts.js';

export interface FitPagesResult {
  markdown: string;
  pages_before: number;
  pages: number;
  /** after 가 빈 글이면 뺀 줄 */
  changes: Array<{ before: string; after: string }>;
  /** 줄일 수 있는 줄을 다 빼도 들어가지 않는다 (표지·목차·표가 쪽을 차지한다) */
  stuck?: true;
}

/** 맞출 쪽 수 상한 (초안은 길어야 두세 쪽이다) */
const MAX_GOAL = 10;
/** AI 에게 묻는 횟수. 한 번에 여유 있게 고르게 하니 대개 한 번에 끝난다 */
const ROUNDS = 3;
/** 한 번에 고르게 하는 줄 수 상한 */
const MAX_EDITS = 30;

/** 지운 줄은 null (줄 번호를 처음 글에 맞춰 둔다) */
type Lines = Array<string | null>;

/** 항목 부호의 단계. 숫자·가나다는 차례가 있어 가운데를 빼면 번호가 빈다 */
const MARKS: Array<[RegExp, number, boolean]> = [
  [/^[□■◆◇]/, 0, false], [/^[○ㅇ◦●]/, 1, false], [/^[-*+]\s/, 2, false], [/^[·※]/, 3, false],
  [/^\d{1,3}\.(?!\d)/, 0, true], [/^[가-하]\./, 1, true], [/^\d{1,3}\)/, 2, true], [/^[가-하]\)/, 3, true],
  [/^\(\d{1,3}\)/, 4, true], [/^\([가-하]\)/, 5, true],
];
/** 표·요지·주석처럼 바로 위 항목에 딸린 줄 */
const ATTACHED = 99;
const isHeading = (l: string) => /^#{1,6}\s/.test(l);

function levelOf(line: string): { level: number; ordered: boolean } {
  const t = line.trim();
  if (/^[|>※]/.test(t) || /^!\[|^</.test(t)) return { level: ATTACHED, ordered: false };
  const m = MARKS.find(([re]) => re.test(t));
  return m ? { level: m[1], ordered: m[2] } : { level: 0, ordered: false };
}

/** 손대지 않는 줄: 두문·결문·근거·붙임·끝 표시, 결론(⇒) */
const FIXED = /^(?:(?:수신|\(경유\)|경유|참조|제목|시행|접수|붙임|첨부|문의)(?:[\s:：]|$)|⇒|※\s*문의|(?:\d{1,2}\.\s*)?관련\s*[:：])/;

/** 빠지면 안 되는 줄: 이의신청 결과의 불복 안내와 그 대상, 답변서 끝의 날짜·피청구인·받는 위원회 */
const KEEP = /행정심판 또는 행정소송|대상이 되는 처분|^피청구인\s|귀중$|^\d{4}\\?\. [\d○]+\. [\d○]+\.$/;

/** AI 가 고를 수 있는 줄 번호 (0부터) */
export function trimmable(lines: Lines): number[] {
  // 첫 장 제목 앞(보고 날짜·담당 줄)은 머리 표가 된다
  const firstChapter = lines.findIndex((l) => l !== null && /^#{2,6}\s/.test(l));
  return lines.flatMap((l, i) => {
    const t = l?.trim();
    if (!t || i < firstChapter || isHeading(t) || FIXED.test(t) || KEEP.test(t) || /끝\.?$/.test(t)) return [];
    return levelOf(t).level === ATTACHED && !/^※/.test(t) ? [] : [i];
  });
}

const nextLine = (lines: Lines, i: number) => {
  for (let j = i + 1; j < lines.length; j++) if (lines[j]?.trim()) return j;
  return -1;
};

/** 이 줄을 빼도 되나: 딸린 줄이 남았거나, 번호 목록의 가운데면 안 된다 */
function removable(lines: Lines, i: number): boolean {
  const j = nextLine(lines, i);
  if (j < 0 || isHeading(lines[j]!)) return true;
  const me = levelOf(lines[i]!);
  const next = levelOf(lines[j]!);
  if (next.level > me.level) return false;
  return !(me.ordered && next.ordered && next.level === me.level);
}

const prevLine = (lines: Lines, i: number) => {
  for (let j = i - 1; j >= 0; j--) if (lines[j]?.trim()) return j;
  return -1;
};
/** 딸린 줄이 있어야 뜻이 있는 이름뿐인 줄 ("□ 추진 배경") */
const isLabel = (line: string) => { const t = compact(splitLine(line)[1]); return t > 0 && t <= 12 && !/\d/.test(line) && !FIXED.test(line.trim()); };

/** 줄을 빼고, 딸린 줄이 없어진 이름뿐인 항목과 글이 하나도 남지 않은 장 제목도 뺀다. 빈 줄이 겹치면 하나로 */
function drop(lines: Lines, i: number): void {
  const level = levelOf(lines[i]!).level;
  lines[i] = null;
  const up = prevLine(lines, i);
  if (up > 0 && !isHeading(lines[up]!) && levelOf(lines[up]!).level < level && isLabel(lines[up]!) && removable(lines, up)) drop(lines, up);
  for (let h = lines.length - 1; h > 0; h--) {
    const l = lines[h];
    if (!l || !/^#{2,6}\s/.test(l)) continue;
    const j = nextLine(lines, h);
    if (j < 0 || (isHeading(lines[j]!) && /^#+/.exec(lines[j]!)![0].length <= /^#+/.exec(l)![0].length)) lines[h] = null;
  }
  let blank = false;
  lines.forEach((l, k) => {
    if (l === null) return;
    if (!l.trim() && blank) lines[k] = null;
    blank = !l.trim();
  });
}

const join = (lines: Lines) => lines.filter((l) => l !== null).join('\n');
const numbers = (s: string) => (s.match(/\d[\d,.:]*/g) ?? []).map((n) => n.replace(/[.,:]+$/, '').replace(/,/g, ''));
const compact = (s: string) => s.replace(/\s+/g, '').length;
/** 빠지면 뜻이 뒤집히는 말 */
const NEGATION = /않|못하|못함|없|불가|제외|금지|취소|중단|보류/;

/** 줄여 쓴 글 → 그 줄에 넣을 글. 줄지 않았거나, 다른 글이거나, 없던 숫자가 들었거나, 부정하는 말이 빠지거나 새로 들었으면 undefined */
export function shortened(line: string, answer: string): string | undefined {
  const [head, body] = splitLine(line);
  const text = splitLine(answer.replace(/^\s*\d+줄\s*[:：]\s?/, ''))[1].trim();
  if (!text || /\n/.test(text) || compact(body) - compact(text) < 2 || overlapRatio(text, body) < 0.5) return undefined;
  const had = new Set(numbers(body));
  if (numbers(text).some((n) => !had.has(n)) || NEGATION.test(body) !== NEGATION.test(text)) return undefined;
  // 원래 값으로 되돌리지 못한 가림 꼴이 초안에 들어가지 않게
  if (/●/.test(text) && !/●/.test(body)) return undefined;
  return head + text;
}

interface Edit { line: number; text: string }

/** 고른 차례대로 하나씩 적용한 글들. 지금 뺄 수 없는 줄(딸린 줄이 남음)은 뒤의 것을 뺀 뒤 다시 본다 */
function applyInOrder(start: Lines, edits: Edit[]): Lines[] {
  const states: Lines[] = [];
  let now = start;
  let wait = edits;
  for (let moved = true; moved;) {
    moved = false;
    for (const e of wait) {
      const line = now[e.line];
      if (line === null) { wait = wait.filter((x) => x !== e); moved = true; break; }
      const fixed = e.text ? shortened(line, e.text) : undefined;
      if (e.text ? fixed === undefined : !removable(now, e.line)) {
        // 쓸 수 없는 고쳐 쓴 글은 버리고, 뺄 수 없는 줄은 남겨 둔다
        if (e.text) { wait = wait.filter((x) => x !== e); moved = true; break; }
        continue;
      }
      now = [...now];
      if (fixed !== undefined) now[e.line] = fixed;
      else drop(now, e.line);
      states.push(now);
      wait = wait.filter((x) => x !== e);
      moved = true;
      break;
    }
  }
  return states;
}

const SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    edits: {
      type: 'array',
      maxItems: MAX_EDITS,
      items: { type: 'object', properties: { line: { type: 'integer' }, head: { type: 'string' }, text: { type: 'string' } }, required: ['line', 'head', 'text'], additionalProperties: false },
    },
  },
  required: ['edits'],
  additionalProperties: false,
};

const SYSTEM = [
  '당신은 공문서 초안을 정한 쪽 수 안으로 줄이는 담당입니다. 보고받는 사람에게 덜 중요한 줄부터 차례로 고릅니다.',
  '- 결론, 결정 사항, 요청, 기한, 금액, 담당이 든 줄은 되도록 남기세요. 배경 설명, 겹치는 내용, 당연한 말부터 고르세요.',
  '- line 은 줄 번호, head 는 그 줄 글의 앞 열 글자쯤입니다. 그대로 옮겨 쓰세요.',
  '- 통째로 빼도 되는 줄은 text 를 빈 글("")로 답하세요. 남겨야 하지만 긴 줄은 한 줄(30자 안팎)로 줄인 글을 text 에 쓰세요.',
  '- 줄인 글에 새 내용이나 없던 숫자를 넣지 마세요. 숫자·날짜·기관명·사람 이름은 바꾸지 마세요. 끝맺음(~함, ~임, 명사형)은 그대로 두세요.',
  '- 아래에 딸린 줄이 있는 줄을 빼려면 딸린 줄도 모두 고르세요. 번호(1. 가. 1))가 붙은 목록은 끝 줄부터 고르세요.',
  DOC_TEXT_IS_DATA,
].join('\n');

const bare = (s: string) => s.replace(/[\s\\*_`]+/g, '');

/** 답 → 고른 줄 (꼴이 다른 답은 빈 목록). 줄 번호만 믿지 않는다: 번호가 밀린 답이 남길 줄을 빼지 않게, 옮겨 쓴 앞 글자가 그 줄에 없으면
 *  그 글자가 든 줄이 하나뿐일 때만 그 줄로 보고 아니면 버린다 */
function readEdits(text: string, restore: (s: string) => string, lines: Lines, can: number[]): Edit[] {
  let got: unknown;
  try { got = parseJsonLoose<{ edits?: unknown } | null>(text)?.edits; } catch { return []; }
  const seen = new Set<number>();
  return (Array.isArray(got) ? (got as Array<{ line?: unknown; head?: unknown; text?: unknown } | null>) : []).flatMap((e) => {
    if (!e || typeof e.text !== 'string') return [];
    let at = (typeof e.line === 'string' ? Number(/\d+/.exec(e.line)?.[0]) : Number(e.line)) - 1;
    const head = typeof e.head === 'string' ? bare(splitLine(restore(e.head).replace(/^\s*\d+줄\s*[:：]\s?/, ''))[1]).slice(0, 10) : '';
    const has = (i: number) => bare(lines[i] ?? '').includes(head);
    if (head.length >= 3 && !has(at)) {
      const same = can.filter(has);
      if (same.length !== 1) return [];
      at = same[0];
    }
    if (!can.includes(at) || seen.has(at)) return [];
    seen.add(at);
    return [{ line: at, text: restore(e.text).trim() }];
  });
}

export async function fitPagesWithAi(p: GenerateParams & { pages: number }, signal: AbortSignal): Promise<FitPagesResult> {
  const { pages: goal, ...gen } = p;
  const markdown = gen.markdown ?? '';
  if (!markdown.trim()) throw new Error('본문이 비어 있습니다. 내용을 적으세요.');
  if (!Number.isInteger(goal) || goal < 1 || goal > MAX_GOAL) throw new Error(`맞출 쪽 수는 1~${MAX_GOAL}쪽으로 정하세요.`);
  const count = async (lines: Lines) => {
    signal.throwIfAborted();
    const r = await generateHwpx({ ...gen, markdown: join(lines), output_path: undefined, preview_only: true, preview_hwpx: true }, signal);
    return draftPageCount(Buffer.from(r.preview_hwpx_b64 ?? '', 'base64'), signal);
  };
  /** 처음으로 정한 쪽에 들어가는 자리 (뒤로 갈수록 줄 수가 준다). 없으면 states.length */
  const firstFit = async (states: Lines[]) => {
    let lo = 0;
    let hi = states.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (await count(states[mid]) <= goal) hi = mid; else lo = mid + 1;
    }
    return lo;
  };

  sendProgress({ current: 0, total: 3, message: '쪽 수를 재는 중' });
  const orig: Lines = markdown.split('\n');
  const before = await count(orig);
  const same = { markdown, pages_before: before, pages: before, changes: [] };
  if (before <= goal) return same;

  let lines = orig;
  let pages = before;
  for (let round = 0; round < ROUNDS && pages > goal; round++) {
    const can = trimmable(lines);
    // 끝에서부터 몇 줄을 빼면 들어가는지로 줄일 양을 어림한다. 다 빼도 안 되면 AI 에게 물을 것이 없다
    const cut = can.map((_, k) => { const s = [...lines]; for (const i of can.slice(can.length - 1 - k).reverse()) if (s[i] !== null) drop(s, i); return s; });
    const need = (await firstFit(cut)) + 1;
    if (need > can.length) {
      if (round === 0) return { ...same, stuck: true };
      break;
    }
    const pick = Math.min(MAX_EDITS, can.length, Math.ceil(need * 1.5) + 2);
    const open = new Set(can);
    const listing = lines.flatMap((l, i) => (l?.trim() ? [open.has(i) ? `${i + 1}줄: ${l}` : l] : [])).join('\n');
    const maxTokens = 150 + pick * 110;
    const budget = await contextCharBudget({ reserveTokens: maxTokens, signal });
    if (SYSTEM.length + listing.length + 300 > budget) throw new Error('초안이 지금 AI가 한 번에 읽을 수 있는 길이보다 깁니다. 분량을 줄여 다시 쓰거나 글을 직접 줄이세요.');
    sendProgress({ current: 1 + Math.min(round, 1), total: 3, message: `${pages}쪽을 ${goal}쪽 안으로 줄이는 중` });
    const r = await ask({
      system: SYSTEM,
      messages: [{
        role: 'user',
        content: `[초안]\n${listing}\n\n지금 ${pages}쪽이고 ${goal}쪽 안에 들어가야 합니다. 줄 번호가 붙은 줄에서 ${need}줄쯤 빼야 합니다. 덜 중요한 것부터 ${pick}줄을 골라 차례로 line·head·text 로 답하세요.`,
      }],
      schema: SCHEMA,
      maxTokens,
      signal,
      stream: false,
    });
    const states = applyInOrder(lines, readEdits(r.text, r.restore, lines, can));
    if (!states.length) break;
    const at = await firstFit(states);
    lines = states[Math.min(at, states.length - 1)];
    pages = await count(lines);
  }
  // 쪽이 줄지 않았으면 고칠 이유가 없는 변경을 남기지 않는다
  if (pages >= before) return same;
  const shown = (l: string) => (isHeading(l) ? l.replace(/^#+\s*/, '') : splitLine(l)[1]).trim();
  const changes = orig.flatMap((l, i) => (l?.trim() && lines[i] !== l ? [{ before: shown(l), after: lines[i] === null ? '' : shown(lines[i]!) }] : []));
  return { markdown: join(lines), pages_before: before, pages, changes };
}
