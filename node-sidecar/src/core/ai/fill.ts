/** 서식 칸 값 제안 — 지시(무슨 문서인지)·참고 문서·칸 안내문을 읽고 칸마다 그대로 들어갈 글을 JSON 으로
 *
 * 기관명·부서·담당자·날짜 같은 정해진 값은 org_autofill 이 채우니 AI 는 제목·본문·내용 칸에 힘을 쓴다.
 * 글은 지어도 되지만 숫자는 지어내면 안 된다: 출처(참고 문서·지시·메모·기관 정보·오늘 날짜)에 없는 숫자가 들어간 짧은 칸은 비우고,
 * 긴 칸은 그 숫자만 "○○" 로 바꾼다.
 */

import { ask, contextCharBudget, maskTable, parseJsonLoose, restoreWith, UNRESOLVED_NOTE, type JsonSchema } from '../../infra/llm/index.js';
import { besideCells } from '../../infra/llm/mask-near.js';
import { sendProgress } from '../../infra/progress.js';
import { asksToMaskText } from './agent-step.js';
import { loadDocs, selectPassages, unescapeAnswer, unseenIn } from './docs.js';
import { GREETING_RULE } from './draft-guides.js';
import { DOC_NO, dropGreeting, FIDELITY_RULES, fixRelatedLine, orgContext, receivedDocRef, todayText } from './prompts.js';

export interface FillParams {
  fields: string[];
  references: string[];
  note?: string;
  instruction?: string;
  guides?: Record<string, string>;
}

const SYSTEM = [
  '당신은 한국 공문서·업무 서식의 빈칸을 채우는 도우미입니다.',
  FIDELITY_RULES,
  '- 칸마다 그 칸에 그대로 들어갈 글만 씁니다. 설명·따옴표·"(예시)" 같은 말을 붙이지 않습니다.',
  '- 제목·본문·내용·목적·개요 같은 칸은 지시와 참고 문서를 바탕으로 공문서 문체로 씁니다. 여러 줄이 필요하면 줄을 나눕니다.',
  '- 공문 본문은 "1." "2." 항목으로 씁니다. [받은 공문 번호]가 있으면 첫 항목을 "1. 관련: [받은 공문 번호]"로 쓰고 다음 항목부터 용건을 씁니다. 참고 문서 본문의 "관련" 항목은 그 문서가 근거로 든 이전 문서라서 옮기지 않습니다.',
  GREETING_RULE,
  '- 기관명·부서·담당자·전화·날짜 같은 칸은 [내 기관 정보]·[오늘 날짜]·참고 문서에 있는 값만 그대로 쓰고, 없으면 빈 문자열("")로 둡니다.',
  '- 알 수 없는 칸은 빈 문자열("")로 둡니다. 숫자·날짜·금액·이름을 지어내지 않습니다.',
].join('\n');

/** 값 속 숫자가 출처에 있는지 — 없는 숫자는 지어낸 것으로 본다 */
function groundNumbers(value: string, known: Set<number>): string {
  // 항목 번호("1." "2)")·회차·부수("제1회" "1부")는 지시문이 시킨 글의 뼈대이지 지어낸 값이 아니다. 이것까지 대조하면
  // 참고 문서 없이 지시만 준 본문이 "○○. …"가 되고 짧은 제목·붙임 칸이 통째로 비워진다. 날짜·금액·전화 같은 값 숫자만 본다
  const spans = [...value.matchAll(FRAME_NUMBER)].map((m) => [m.index, m.index + m[0].length]);
  const frame = (at: number) => spans.some(([a, b]) => at >= a && at < b);
  const unknown = [...value.matchAll(/\d+/g)].filter((m) => !frame(m.index) && !known.has(Number(m[0])));
  if (!unknown.length) return value;
  if (value.length <= 30) return '';
  return value.replace(/\d+/g, (r, at: number) => (frame(at) || known.has(Number(r)) ? r : '○○'));
}

// 줄 머리 번호 뒤에 날짜가 이어지면("3. 14.(토)") 그 번호는 월이다 → 값 숫자로 본다. 회차는 "제1회"만 뼈대로 본다("제15회"는 값)
const FRAME_NUMBER = /^[ \t]*(?:\d{1,2}[.)]|\(\d{1,2}\))(?=\s)(?!\s*\d{1,2}\s*(?:\.|\(|일))|(?:붙임|별첨|별지)\s*\d{1,2}(?=[.\s]|$)|제\s?1\s?(?:회|차|기)|\d{1,2}\s?(?:부|매)(?=[\s.,)]|$)/gm;

/** 칸 이름 견주기: 괄호 덧말("(필수)")·빈칸·쌍점·별표를 뺀 글 (다 빼면 빈 글이 되는 이름은 그대로) */
const keyOf = (name: string) => name.replace(/\([^)]*\)|\[[^\]]*\]/g, '').replace(/[\s:：*※]/g, '') || name.replace(/\s/g, '');

/** 칸 이름의 괄호 덧말 (빈칸 빼고). 덧말이 서로 다른 이름은 다른 칸이다: "금액(천원)" 칸에 "금액(원)" 의 값이,
 *  "주소(자택)" 칸에 "주소(직장)" 의 값이 들어갔다. 한쪽에만 있으면("생년월일" · "생년월일(필수)") 같은 칸 */
const tagsOf = (name: string) => (name.match(/\([^)]*\)|\[[^\]]*\]/g) ?? []).map((t) => t.slice(1, -1).replace(/\s/g, '')).filter(Boolean).join('|');
const sameTags = (a: string, b: string) => !tagsOf(a) || !tagsOf(b) || tagsOf(a) === tagsOf(b);

const plain = (x: unknown) => typeof x === 'string' || typeof x === 'number';
/** AI 가 준 값 → 칸에 넣을 글 (빠진 값·null 은 빈 글). 글·숫자와 그 배열이 아니면(객체·참거짓) undefined: 글로 바꾸면 "[object Object]" 가 된다.
 *  칸 채우기·항목 뽑기·작업 도구 서식 채우기가 같이 쓴다 */
/** 값이 아니라 모른다는 말: 모르는 칸은 "" 로 두라고 해도 모델은 "null"·"N/A"·"(알 수 없음)" 을 적고 네모 칸에는 "true" 를 적는다.
 *  서식에 쓰는 값("없음"·"해당 없음"·"미정")은 아니다. "NA" 는 빗금이 있을 때만: 영문 성 칸의 "NA"(나 씨)가 비워졌다 */
const NOT_A_VALUE = /^[\s("'“‘[<]*(?:null|undefined|none|n\/a|nan|true|false|알\s?수\s?없(?:음|습니다)|모름|정보\s?없음|확인\s?불가|빈\s?문자열)?[\s)"'”’\]>.]*$/i;

export function cellText(v: unknown, sep = '\n'): string | undefined {
  if (v == null) return '';
  if (plain(v)) return String(v);
  return Array.isArray(v) && v.every(plain) ? v.join(sep) : undefined;
}

export async function suggestFill(params: FillParams, signal: AbortSignal): Promise<{ values: Record<string, string>; redacted: number; note?: string }> {
  const fields = [...new Set((params.fields ?? []).map((f) => String(f).trim()).filter(Boolean))];
  if (!fields.length) throw new Error('채울 칸 이름이 없습니다.');
  const instruction = params.instruction?.trim() ?? '';
  const note = params.note?.trim() ?? '';
  if (!params.references?.length && !instruction && !note) throw new Error('참고 문서를 넣거나 무슨 문서를 쓰는지 적으세요.');

  const guides = params.guides ?? {};
  const fieldList = fields.map((f) => (guides[f]?.trim() ? `- ${f}: ${guides[f].trim()}` : `- ${f}`)).join('\n');
  const org = orgContext();
  const today = todayText();
  const maxTokens = Math.min(3000, 300 + fields.length * 120);

  const docs = params.references?.length ? await loadDocs(params.references, signal) : [];
  const budget = await contextCharBudget({ reserveTokens: maxTokens, signal });
  // 지시·메모는 줄여 읽지 않고 그대로 보낸다: 창에 들지 않으면 보내기 전에 알린다(초안과 같은 문장). 보내면 서버가 맥락 초과로 거절하고
  // 화면에는 "문서가 … 깁니다. 쪽 범위를 줄이고" 가 떴다(문서 탓이 아니다). 참고 문서 자리 800자와 틀 500자를 남긴다
  // (칸이 많거나 창이 아주 짧아 남는 자리가 없을 때 짧은 지시까지 막지 않게 500자 아래는 그대로 보낸다)
  const fits = Math.max(500, budget - SYSTEM.length - fieldList.length - org.length - 1300);
  const typed = instruction.length + note.length;
  if (typed > fits) throw new Error(`지시·메모가 너무 깁니다(${typed.toLocaleString('ko-KR')}자). 지금 AI에는 ${fits.toLocaleString('ko-KR')}자까지 넣을 수 있습니다. 줄여 쓰거나, 긴 메모는 파일로 저장해 참고 문서로 넣으세요.`);
  const room = Math.max(800, budget - SYSTEM.length - fieldList.length - instruction.length - note.length - org.length - 500);
  const { selected, whole } = selectPassages(docs.flatMap((d) => d.passages), [instruction, note, fieldList].join('\n'), room);
  const refs = selected.map((p) => `(${p.name}${p.page ? ` ${p.page}쪽` : ''})\n${p.text}`).join('\n\n');
  const received = docs.map((d) => receivedDocRef(d.text)).find(Boolean);

  const content = [
    instruction ? `[쓰려는 문서]\n${instruction}` : '',
    `[칸 목록] (칸 이름: 안내)\n${fieldList}`,
    `[오늘 날짜]\n${today}`,
    org ? `[내 기관 정보]\n${org}` : '',
    received ? `[받은 공문 번호]\n${received.ref}` : '',
    received?.recipient ? `[받은 공문을 보낸 곳]\n${received.recipient}` : '',
    refs ? `[참고 문서]\n${refs}` : '',
    note ? `[메모]\n${note}` : '',
    '칸 이름을 키로 하는 JSON 객체 하나로 답하세요. 모든 칸을 넣고, 모르는 칸은 ""로 두세요.',
  ].filter(Boolean).join('\n\n');

  const schema: JsonSchema = {
    type: 'object',
    properties: Object.fromEntries(fields.map((f) => [f, { type: 'string' }])),
    required: fields,
    additionalProperties: false,
  };
  sendProgress({ current: 1, total: 2, message: '칸에 넣을 값을 찾는 중' });
  const r = await ask({ system: SYSTEM, messages: [{ role: 'user', content }], schema, maxTokens, signal, stream: false });

  let raw: Record<string, unknown> = {};
  try {
    raw = parseJsonLoose<Record<string, unknown>>(r.text);
  } catch {
    throw new Error('AI 응답을 칸 값으로 읽지 못했습니다. 다시 시도하거나 더 큰 모델을 고르세요.');
  }
  // 칸 이름을 키로 한 객체가 아닌 답(null·배열·글)은 모든 칸을 비우고 알린다: null 이면 영어 TypeError 로 실패했다
  let shapeOff = !raw || typeof raw !== 'object' || Array.isArray(raw);
  if (shapeOff) raw = {};
  const has = (o: Record<string, unknown>) => fields.some((f) => f in o);
  // 한 겹 감싼 답({"values": {...}}): 칸 이름이 하나도 없고 열쇠 하나의 값이 객체면 그 안을 본다
  const inner = Object.values(raw);
  if (!has(raw) && inner.length === 1 && inner[0] && typeof inner[0] === 'object' && !Array.isArray(inner[0])) raw = inner[0] as Record<string, unknown>;
  // 칸 이름이 조금 다른 답(빈칸·쌍점·"(필수)" 를 빼거나 붙임)은 같은 칸으로 본다. 스키마를 강제하지 못하는 연결에서
  // 값이 말없이 버려져 모든 칸이 빈 채 알림도 없었다. 줄인 이름이 같은 칸·열쇠가 둘이면 어느 것인지 몰라 넣지 않는다
  const loose = (keys: string[]) => {
    const by = new Map<string, string[]>();
    for (const k of keys) by.set(keyOf(k), [...(by.get(keyOf(k)) ?? []), k]);
    return by;
  };
  const [mine, theirs] = [loose(fields), loose(Object.keys(raw).filter((k) => !fields.includes(k)))];
  for (const f of fields) {
    const same = theirs.get(keyOf(f));
    if (!(f in raw) && mine.get(keyOf(f))!.length === 1 && same?.length === 1 && sameTags(f, same[0])) raw[f] = raw[same[0]];
  }
  // 맞는 칸 이름이 하나도 없으면 꼴이 다른 답이다 (모든 칸이 비었는데 "채울 것이 없었다" 로 읽혔다)
  if (!has(raw) && Object.keys(raw).length) shapeOff = true;
  /** 글자·숫자(와 그 배열)가 아닌 칸 값: 객체는 "[object Object]" 로 칸에 들어갔다 → 빈칸 */
  const odd: string[] = [];
  const sources = [instruction, note, org, today, refs, received?.ref ?? '', ...Object.values(guides)].join('\n');
  const known = new Set((sources.match(/\d+/g) ?? []).map(Number));
  const asked = `${instruction}\n${note}`;
  const fixRelated = received && !DOC_NO.test(asked);
  const keepGreeting = /인사|기원/.test(asked);
  const values: Record<string, string> = {};
  // 가려서 채우라는 지시·메모면 모델이 쓴 ● 를 둔다 (고쳐 쓰기·초안과 같다. 되돌리면 공개용 대장에 원래 주민등록번호가 들어갔다).
  // 줄마다 본다: 메모 한 줄의 "제외하고" 와 다른 줄의 연락처를 묶어 가리라는 말로 보지 않게
  const keepMasks = asked.split('\n').some(asksToMaskText);
  // 내 기관 정보의 연락처는 가릴 개인정보가 아니다: 가리라는 차례에도 되돌린다("공개용 공고문" 의 문의처가 02-●●●-1234 로 들어갔다)
  const table = r.redacted ? maskTable(content).filter(([, value]) => !keepMasks || org.includes(value)) : [];
  let unsure = false;
  const cells = fields.map((f): [string, string] => [f, cellText(raw[f]) ?? '']);
  for (const [i, f] of fields.entries()) {
    const s = cellText(raw[f]);
    if (s === undefined) { odd.push(f); values[f] = ''; continue; }
    // 보내기 전에 가린 값(기관 전화·전자우편)은 답에서 원래 값으로 되돌린 뒤 본다. 가린 꼴이 같은 두 사람의 값은 다른 칸(성명)까지 보아야 안다
    const got = s.includes('●') ? restoreWith(table, s, besideCells(cells, i)) : s;
    if (r.redacted && !keepMasks && r.unresolved?.(got)) unsure = true;
    // 모른다는 말만 든 값은 빈칸: "null"·"(알 수 없음)" 이 서식 칸에 그대로 들어갔다
    let value = NOT_A_VALUE.test(got) ? '' : groundNumbers(unescapeAnswer(got.replace(/\r\n/g, '\n')).trim(), known);
    if (!keepGreeting) value = dropGreeting(value);
    values[f] = fixRelated ? fixRelatedLine(value, received) : value;
  }
  sendProgress({ current: 2, total: 2, message: '완료' });
  // 참고 문서가 길어 일부만 읽었으면 알린다 (빈 칸이 "문서에 없음"이 아니라 "보지 못함"일 수 있다)
  const notes = [
    docs.length && !whole ? '참고 문서가 길어 칸과 가까운 대목 일부만 읽고 채웠습니다. 빈 칸과 채운 값을 원문과 견주세요.' : '',
    unsure ? UNRESOLVED_NOTE : '',
    shapeOff ? 'AI 답이 칸 이름별 값의 꼴이 아니라 모든 칸을 비워 두었습니다. 다시 시도하거나 더 큰 모델을 고르세요.' : '',
    odd.length ? `AI가 글자가 아닌 값을 준 칸은 비워 두었습니다: ${odd.join(', ')}. 다시 시도하거나 직접 채우세요.` : '',
    unseenIn(docs),
  ].filter(Boolean);
  return { values, redacted: r.redacted, ...(notes.length ? { note: notes.join(' ') } : {}) };
}
