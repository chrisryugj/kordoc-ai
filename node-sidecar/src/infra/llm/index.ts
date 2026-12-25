/** AI 진입점 — 설정에 맞는 공급자를 고르고, 클라우드로 나가기 전 마스킹·토큰 스트림을 붙인다 */

// 외부 AI 로 보내기 전 가림: kordoc 규칙 + kordoc 이 놓치는 도로명·동·호 주소까지 (문서 가리기와 같은 규칙)
import { DEFAULT_REDACT_RULES } from 'kordoc';
import { redactForCloud } from '../../core/redact/rules.js';

/** 외부 AI 로 나가는 글: kordoc 기본 규칙(주민·전화·전자우편·카드·계좌·외국인·여권·운전면허)에 주소까지. 이름은 문서 뜻을 망가뜨려 두지 않는다 */
const CLOUD_RULES = [...DEFAULT_REDACT_RULES, 'address' as const];
import { getSettings } from '../config.js';
import { sendToken } from '../progress.js';
import { createAnthropicProvider } from './anthropic.js';
import { createClaudeCodeProvider } from './claude-code.js';
import { createCodexProvider } from './codex.js';
import { createEmbeddedProvider } from './embedded.js';
import { createGeminiProvider } from './gemini.js';
import { createGeminiCliProvider } from './gemini-cli.js';
import { normalizeLocalBase } from './local-servers.js';
import { nearOf, pickNear, type Beside, type Near, type Place } from './mask-near.js';
import { createOpenAiProvider, resolveOpenAiHost } from './openai.js';
import type { ChatMessage, ChatRequest, JsonSchema, LlmProvider } from './types.js';

export type { ChatImage, ChatMessage, JsonSchema, LlmProvider } from './types.js';

/** 기관 배포 설정을 고쳐야 할 때의 할 일 */
const ASK_ADMIN = '정보화 담당자에게 알려 기관 배포 설정(정책 파일)을 고치게 하세요.';
/** "설정 › AI 연결에서 다른 AI를 고르세요" 자리: 기관 배포 설정이 AI 연결 칸을 고정했으면 이 PC 에서 고를 수 없다 */
const chooseOther = () => (getSettings().policy?.locked.includes('ai.provider')
  ? ` 기관 배포 설정이 AI 연결을 고정해 이 PC에서는 다른 AI를 고를 수 없습니다. ${ASK_ADMIN}`
  : ' 설정 › AI 연결에서 다른 AI를 고르세요.');

/** 구독 계정 연결이 꺼져 있을 때: 기관이 막았는지(정책 값이 틀려 막은 것 포함), 사용자가 아직 켜지 않았는지 */
function subscriptionOff(): Error {
  const policy = getSettings().policy;
  if (policy?.failsafe?.includes('ai.allow_subscription')) {
    return new Error(`기관 배포 설정이 정한 구독 계정 연결 값이 잘못되어 구독 계정(Claude Code·Codex·Antigravity CLI) 연결을 막았습니다.${chooseOther()}`);
  }
  return new Error(policy?.locked.includes('ai.allow_subscription')
    ? `기관에서 구독 계정(Claude Code·Codex·Antigravity CLI) 연결을 막았습니다.${chooseOther()}`
    : '구독 계정으로 문서 보내기가 꺼져 있습니다. 설정 › AI 연결의 구독 계정에서 문서 보내기를 허용하거나 다른 AI를 고르세요.');
}

/** AI 연결이 없을 때: 기관 배포 설정의 값이 틀려 AI 를 끈 것인지(policy FAILSAFE), 기관이 꺼 둔 것인지, 아직 고르지 않은 것인지 */
function notConnected(): Error {
  const policy = getSettings().policy;
  if (policy?.failsafe?.includes('ai.provider')) return new Error(`기관 배포 설정이 정한 AI 연결 값이 잘못되어 AI를 끈 상태로 두었습니다. ${ASK_ADMIN}`);
  if (policy?.locked.includes('ai.provider')) return new Error('기관 배포 설정이 AI 연결을 꺼 두었습니다. AI가 필요하면 정보화 담당자에게 문의하세요.');
  return new Error('AI가 아직 연결되지 않았습니다. 설정 › AI 연결에서 내장 모델이나 AI 서버를 고르세요.');
}

export function getProvider(): LlmProvider {
  const { ai, privacy } = getSettings();
  let p: LlmProvider;
  switch (ai.provider) {
    case 'embedded': p = createEmbeddedProvider(ai.embedded); break;
    case 'openai': p = createOpenAiProvider(ai.openai, ai.timeout_ms); break;
    // 같은 OpenAI 호환 공급자를 이 PC 서버 칸으로 (127.0.0.1 이면 클라우드 아님 → 폐쇄망에서도 됨)
    case 'local': p = { ...createOpenAiProvider({ ...ai.local, base_url: normalizeLocalBase(ai.local.base_url), vision_model: '' }, ai.timeout_ms), id: 'local' }; break;
    case 'gemini': p = createGeminiProvider(ai.gemini, ai.timeout_ms); break;
    case 'anthropic': p = createAnthropicProvider(ai.anthropic, ai.timeout_ms); break;
    case 'claude-code':
      if (!ai.allow_subscription) throw subscriptionOff();
      p = createClaudeCodeProvider(ai.claude_code, ai.timeout_ms);
      break;
    case 'codex':
      if (!ai.allow_subscription) throw subscriptionOff();
      p = createCodexProvider(ai.codex, ai.timeout_ms);
      break;
    case 'gemini-cli':
      if (!ai.allow_subscription) throw subscriptionOff();
      p = createGeminiCliProvider(ai.gemini_cli, ai.timeout_ms);
      break;
    default:
      throw notConnected();
  }
  if (privacy.offline && p.isCloud) {
    // 기관이 AI 연결을 외부 AI 로 고정하고 폐쇄망 모드도 켰으면(값이 틀려 켠 것 포함) 이 PC 에서 고를 수 없다
    throw new Error(getSettings().policy?.locked.includes('ai.provider')
      ? `폐쇄망 모드에서는 외부 AI를 쓸 수 없는데 기관 배포 설정이 AI 연결을 외부 AI로 고정했습니다. ${ASK_ADMIN}`
      : '폐쇄망 모드에서는 외부 AI를 쓸 수 없습니다. 내장 모델이나 기관 내부 AI 서버를 고르세요.');
  }
  return p;
}

/** OpenAI 호환 주소가 이름이면 실제 주소를 풀어 둔다 (내부 DNS 이름을 클라우드로 오판하지 않게) */
/** 공급자 주소를 풀어 둔다. 이름을 끝내 못 풀었으면 false (내부로 짐작한 판정을 믿을 수 없다) */
export async function primeHost(): Promise<boolean> {
  const { ai } = getSettings();
  if (ai.provider === 'openai') return resolveOpenAiHost(ai.openai.base_url);
  if (ai.provider === 'local') return resolveOpenAiHost(ai.local.base_url);
  return true;
}

export function aiConfigured(): boolean {
  try { getProvider(); return true; } catch { return false; }
}

/** 한국어는 토큰당 1.2자 정도로 잡는다 (Qwen 계열 실측이 더 촘촘해 보수적으로) */
const CHARS_PER_TOKEN = 1.2;
/** 컨텍스트를 알아낼 수 없는 내부 서버 — 넘치면 서버가 앞부분을 조용히 잘라 버리니 작게 잡는다 */
const UNKNOWN_LOCAL_CONTEXT = 8192;

/** 한 번에 넣을 수 있는 대략의 글자 수 — 답변 몫(reserveTokens)을 뺀 나머지.
 *  내장은 실제로 올린 컨텍스트, Ollama·vLLM·LM Studio·llama-server 는 서버에 물어본 값, 클라우드는 넉넉히. */
export async function contextCharBudget(opts: { reserveTokens?: number; signal?: AbortSignal; provider?: LlmProvider } = {}): Promise<number> {
  if (!opts.provider) await primeHost();
  const p = opts.provider ?? getProvider();
  const known = await p.contextTokens?.(opts.signal).catch(() => undefined);
  // 인터넷 API 는 넉넉히. 구독 프로그램(Claude Code·Codex)처럼 창 크기를 밝히는 클라우드는 그 값으로.
  // 창을 모르면 15만 자: 40만 자는 한국어 토큰 비율로 128K~200K 창을 넘어 큰 문서가 "prompt too long" 으로 실패했다(골라 읽기로 넘어가지 못하고)
  if (p.isCloud && !known) return 150_000;
  const tokens = known ?? (p.id === 'embedded' ? getSettings().ai.embedded.context_size : UNKNOWN_LOCAL_CONTEXT);
  return Math.max(1500, Math.floor((tokens - (opts.reserveTokens ?? 2048)) * CHARS_PER_TOKEN));
}

/** 글이 contextCharBudget 단위(한국어 글자)로 얼마인지 — 영문·숫자·기호는 토큰당 약 3자라 한국어 한 자의 0.4 로 센다.
 *  도구 목록(JSON)이 절반 넘게 영문인 지시문을 글자 수 그대로 재면 8K 모델에도 안 들어간다고 보고 편집기 AI 를 거절했다 */
export const budgetCost = (text: string): number => {
  const hangul = text.match(/[ᄀ-ᇿ㄰-㆏가-힣]/g)?.length ?? 0;
  return Math.ceil(hangul + (text.length - hangul) * 0.4);
};

/** 외부 AI 로 나가는 글과 같은 기준으로 가린 글 (MCP 도구 결과를 기관 정책대로 가릴 때) */
export const maskForCloud = (text: string): string => redactForCloud(text, { rules: CLOUD_RULES }).text;

/** 가린 모양 → 원래 값 대응표 — 외부 AI 로 보낼 때 가린 값("02-●●●-7114")이 답에 그대로 실려 오면 원래 값으로 되돌리는 데 쓴다.
 *  source 는 보낸 글(가리기 전). 고쳐 쓴 글·칸 값은 문서에 그대로 들어가므로, 되돌리지 않으면 전화·전자우편·주소가 ● 로 바뀐 문서가 만들어진다.
 *  같은 가림 모양이 서로 다른 값에서 나왔거나(끝자리가 같은 전화 둘) literal 에 그 모양이 글자 그대로 있었으면(사용자가 이미 가려 둔 자리)
 *  어느 값인지 알 수 없어 뺀다. 긴 모양부터 (짧은 모양이 긴 모양 안을 먼저 바꾸지 않게) */
/** 줄이 바뀐 자리(칸 안 <br>, JSON 글의 \n, 실제 줄바꿈)와 그 앞뒤 빈칸 */
const LINE_BREAK = /<br\s*\/?>|\\n|\n/i;
const LINE_BREAKS = /[ \t]*(?:<br\s*\/?>|\\n|\r?\n)[ \t]*/gi;
/** 모두 ● 인 가림 꼴 (띄어 쓰지 않은 주소 "시청로1" → "●●●●") */
const allDots = (s: string) => /^●+$/.test(s);
/** 글 끝의 낱말 (빈칸 앞, 글자·숫자만): 모두 ● 인 꼴을 되돌릴 때 보낸 글과 답에서 그 꼴 바로 앞 낱말을 견준다.
 *  표 칸 경계(HTML 태그·마크다운 |)와 칸 사이 줄표·점은 건너뛴다: 칸에 나눠 적은 번호의 가린 칸("<td>010</td><td>●●●●</td>")은
 *  앞 칸 글이 열쇠다(칸 단위 대응표). 건너뛰지 않으면 앞 낱말이 없어 되돌리지 못했고, 답이 마크다운 표로 바꿔 써도 같은 열쇠다 */
const wordBefore = (s: string) => /([가-힣A-Za-z0-9]+)(?:\s|<\/?t[dhr]\b[^<>]*>|\||[-.·])*$/i.exec(s.slice(-64))?.[1] ?? '';
/** 글 앞의 낱말 (같은 건너뛰기): 같은 모양·같은 앞 낱말의 값이 여럿일 때 다음 칸 글로 가른다 */
const wordAfter = (s: string) => /^(?:\s|<\/?t[dhr]\b[^<>]*>|\||[-.·])*([가-힣A-Za-z0-9]+)/i.exec(s.slice(0, 64))?.[1] ?? '';

/** 지역번호 없이 적은 전화의 가린 꼴("●●●●-7240"): 앞자리가 붙은 번호의 가린 꼴("010-●●●●-7240")의 뒷부분과 같다 */
const LOCAL_MASK = /^●+[-‐‑–−－][\d０-９]{4}$/;
const digitsOf = (s: string) => s.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/\D/g, '');
/** 지역번호 없는 전화의 가린 꼴이 답에서 더 긴 번호의 뒷부분인가: 뒤에 숫자가 이어지거나(계좌 "●●●-●●●-010199"), 앞이 다른 가린 묶음이거나,
 *  끝자리가 같은 다른 번호의 앞자리(leads: "010"·"02")가 앞에 있다. 앞자리와는 부호·괄호·칸 경계만 사이에 둔 것까지 보고("(02)"·"010 "·"| 010 | "·"+82-10-"),
 *  수 한 덩이가 꼭 같을 때만이다: 호실 "102"·연도 "2010" 의 뒷부분은 앞자리가 아니다 */
function insideLonger(answer: string, start: number, end: number, leads: readonly string[]): boolean {
  if (/\d/.test(answer[end] ?? '') || /●[-‐‑–−－]$/.test(answer.slice(Math.max(0, start - 2), start))) return true;
  if (!leads.length) return false;
  const near = /[^가-힣A-Za-z●]*$/.exec(answer.slice(Math.max(0, start - 60), start).replace(/<[^<>]*>/g, ' '))![0].match(/\d{1,3}(?:,\d{3})+(?!\d)|[\d０-９]+/g) ?? [];
  return [1, 2, 3].some((n) => leads.includes(digitsOf(near.slice(-n).join(''))));
}

/** 가린 모양마다 원래 값들: 보낸 글과 같은 가리기로 (칸에 나눠 적은 번호·끊긴 번호까지), 자리는 끊긴 곳을 붙인 글(r.source) 기준.
 *  모두 ● 인 꼴은 보낸 글에서 그 꼴 바로 앞에 있던 낱말(시·구 이름, 표의 앞 칸 글)과 함께 묶는다: 앞 낱말이 다르면 다른 값이다
 *  (명부의 칸에 나눠 적은 전화 가운데 칸 "●●●●" 는 사람마다 같은 모양이라 모양만 보면 되돌릴 수 없었다. 칸 단위 대응표) */
/** 구·군 이름 앞의 시·도 이름 */
const CITY = /^[가-힣]+(?:시|도)[ \t]+(?=[가-힣]+(?:시|군|구)[ \t])/;
type Entry = { masked: string; originals: Set<string>; before: Set<string>; after?: string; flat?: true; leads?: string[] };
function masksOf(source: string): { entries: Entry[]; sent: { text: string; source: string } } {
  const r = redactForCloud(source, { rules: CLOUD_RULES });
  const byMask = new Map<string, Entry>();
  const add = (key: string, masked: string, original: string, w: string, after?: string) => {
    if (!byMask.has(key)) byMask.set(key, { masked, originals: new Set(), before: new Set(), ...(after === undefined ? {} : { after }) });
    const e = byMask.get(key)!;
    e.originals.add(original);
    if (w) e.before.add(w);
  };
  const dots: Array<{ masked: string; original: string; w: string; after: string }> = [];
  const flat: Array<[string, string]> = [];
  for (const h of r.hits) {
    if (!h.masked.includes('●')) continue;
    const original = r.source.slice(h.index, h.index + h.length);
    if (!allDots(h.masked)) {
      add(h.masked, h.masked, original, '');
      // 시·구 이름으로 시작하는 꼴만: 앱 규칙만 잡는 주소의 가린 꼴("●●● ●●●, ●●●● ●●●●●")은 이름이 없어 답의 어느 ● 덩이에나 맞는다
      if (h.rule === 'address' && LINE_BREAK.test(h.masked) && !h.masked.startsWith('●')) flat.push([h.masked.replace(LINE_BREAKS, ' '), original.replace(LINE_BREAKS, ' ')]);
      continue;
    }
    dots.push({ masked: h.masked, original, w: wordBefore(r.source.slice(Math.max(0, h.index - 64), h.index)), after: wordAfter(r.source.slice(h.index + h.length, h.index + h.length + 64)) });
  }
  // 모양·앞 낱말이 같은데 값이 다르면(명부마다 앞 칸이 "010") 뒤 낱말(다음 칸 글)까지 본다
  const values = new Map<string, Set<string>>();
  for (const d of dots) values.set(`${d.masked}\u0001${d.w}`, (values.get(`${d.masked}\u0001${d.w}`) ?? new Set()).add(d.original));
  for (const d of dots) {
    const key = `${d.masked}\u0001${d.w}`;
    if (values.get(key)!.size > 1) add(`${key}\u0001${d.after}`, d.masked, d.original, d.w, d.after);
    else add(key, d.masked, d.original, d.w);
  }
  // 줄바꿈(칸 안 <br>·JSON \n·실제 줄바꿈)을 넘어 한 걸림이 된 주소는 답이 한 줄로 옮겨 적기도 한다("●●● ●●●<br>●●●● ●●●●●" → "●●● ●●● ●●●● ●●●●●"):
  // 줄바꿈을 빈칸으로 바꾼 꼴도 같은 값(한 줄로 적은 주소)으로 되돌린다. 그 꼴이 다른 값에서도 나오는지는 나온 자리로 본다(nearByMask)
  for (const [masked, original] of flat) {
    if (!byMask.has(masked)) add(masked, masked, original, '');
    byMask.get(masked)!.originals.add(original);
    byMask.get(masked)!.flat = true;
  }
  // 시·도 이름을 빼고 옮긴 주소("광진구 ●●● ●●●")도 되돌린다
  for (const e of [...byMask.values()]) {
    const city = CITY.exec(e.masked)?.[0].length;
    if (!city) continue;
    for (const o of e.originals) add(e.masked.slice(city), e.masked.slice(city), o.slice(city), '');
    if (e.flat) byMask.get(e.masked.slice(city))!.flat = true;
  }
  // 앞자리가 붙은 다른 번호와 끝 네 자리가 같은 지역번호 없는 전화는 그 앞자리(leads)를 적어 두고, 답에서 그 앞자리 바로 뒤에는 되돌리지 않는다: 끝자리가 같은
  // 휴대전화 둘("010-●●●●-5678", 어느 것인지 몰라 되돌리지 않는 꼴)의 뒷부분에 사무실 번호가 들어가 "010-2345-5678" 이 되고 알림도 없었다
  const tails = new Map<string, Array<{ lead: string; full: string }>>();
  const dashed = (x: string) => x.replace(/[\s.‐‑–−－]/g, '-');
  for (const e of byMask.values()) {
    const i = e.masked.indexOf('●');
    if (i <= 0) continue;
    const key = dashed(e.masked.slice(i));
    if (!tails.has(key)) tails.set(key, []);
    for (const o of e.originals) tails.get(key)!.push({ lead: digitsOf(e.masked.slice(0, i)), full: digitsOf(o) });
  }
  for (const e of byMask.values()) {
    if (!LOCAL_MASK.test(e.masked)) continue;
    const others = (tails.get(dashed(e.masked)) ?? []).filter((t) => t.lead && ![...e.originals].every((o) => t.full.endsWith(digitsOf(o))));
    // 국제 표기("+82-10-")와 국내 표기("010")를 서로 바꿔 적은 답도 본다
    if (others.length) e.leads = [...new Set(others.flatMap((t) => [t.lead, t.lead.startsWith('82') ? `0${t.lead.slice(2)}` : t.lead.replace(/^0/, '82')]))];
  }
  return { entries: [...byMask.values()], sent: { text: r.text, source: r.source } };
}

/** 줄이 바뀐 주소의 가린 꼴("광진구 ●●● ●●●<br>●●●● ●●●●●", 사용자가 가려 둔 것 포함) */
const BROKEN_ADDRESS = /[가-힣](?:시|군|구)[ \t]+●(?:[ \t,()●]|<br\s*\/?>|\\n|\r?\n)*●/gi;
/** 그런 주소를 한 줄로 편 보낸 글 (가린 글과 원래 글을 같은 자리에서 똑같이 고친다). 고칠 곳이 없으면 undefined */
function flattened({ text, source }: { text: string; source: string }): { text: string; source: string } | undefined {
  let out = { text: '', source: '' };
  let at = 0;
  for (const m of text.matchAll(BROKEN_ADDRESS)) for (const b of m[0].matchAll(LINE_BREAKS)) {
    const p = m.index + b.index;
    out = { text: `${out.text}${text.slice(at, p)} `, source: `${out.source}${source.slice(at, p)} ` };
    at = p + b[0].length;
  }
  return at ? { text: out.text + text.slice(at), source: out.source + source.slice(at) } : undefined;
}

/** 꼴만 보고는 되돌릴 수 없는 가린 꼴과 그 자리들. 보낸 글에서 그 꼴이 나온 자리마다 원래 글을 본다: 더 긴 가린 꼴의 뒷부분으로 나온 자리
 *  ("서울특별시 광진구 ●●● ●●●" 안의 "●●● ●●●")와 사용자가 가려 둔 자리도 든다. 자리마다 원래 글이 모두 같으면 꼴만 보고 되돌린다.
 *  꼴이 같은 광진구 주소 둘과 "능동로 209" 가 든 명부에서, 가린 글을 그대로 옮긴 답의 앞 두 사람 자리에 세 번째 사람의 주소가 들어가고 알림도 없었다 */
function nearByMask(entries: Entry[], sent: { text: string; source: string }, mine: (masked: string, flat?: boolean) => boolean): Map<string, Near> {
  const shapes = shapesOf(entries.filter((e) => !allDots(e.masked)).map((e) => (e.leads ? [e.masked, '', e.leads] : [e.masked, ''])));
  const places = new Map<string, Place[]>();
  for (const [flat, one] of [[false, sent], [true, flattened(sent)]] as const) {
    if (!one) continue;
    const fits = fitter(one.text);
    for (const run of one.text.matchAll(RUN)) for (const s of shapes) {
      const start = run.index - s.off;
      if (start < 0 || !fits(start, s)) continue;
      const masked = one.text.slice(start, start + s.len);
      const value = one.source.slice(start, start + s.len);
      // 앞 답(모델이 쓴 가린 꼴)에서 나온 자리는 아니다
      if (value === masked && !mine(masked, flat && !masked.startsWith('●'))) continue;
      places.set(masked, places.get(masked) ?? []);
      places.get(masked)!.push({ text: one.text, start, value });
    }
  }
  return nearOf(new Map([...places].filter(([, list]) => list.some((p) => p.value !== list[0].value))));
}

/** 사용자 글에 그 가림 꼴이 이미 있는가 (사용자가 가려 둔 자리). 모두 ● 인 꼴은 같은 길이의 ● 덩이로만 본다:
 *  글자열로 찾으면 미리 가린 "900101-1●●●●●●" 안의 "●●●●" 도 있다고 보아, 문서에 하나뿐인 주소 "시청로1" 을 되돌리지 않고 ● 로 썼다 */
function userMasked(literal: string): (masked: string, flat?: boolean) => boolean {
  if (!literal.includes('●')) return () => false;
  const runs = new Set(dotRuns(literal));
  // 줄바꿈을 넘어 걸린 주소의 한 줄 꼴(flat)은 가려 둔 자리도 한 줄로 편 글에서 찾는다: 글자 그대로만 보았더니 줄이 바뀐 채 가려 둔
  // 다른 사람의 주소("광진구 ●●● ●●●<br>●●●● ●●●●●")를 답이 한 줄로 옮겨 적으면 그 자리에 꼴이 같은 이 주소가 들어갔다.
  // 한 줄 꼴만이다: 모든 꼴을 편 글과 견주면 줄마다 가려 둔 이름("●●●⏎●●●")이 주소의 가린 꼴 "●●● ●●●" 과 같아져 되돌리던 주소가 ● 로 남는다
  let flatLiteral: string | undefined;
  return (masked, flat) => (allDots(masked) ? runs.has(masked) : literal.includes(masked) || (!!flat && (flatLiteral ??= literal.replace(LINE_BREAKS, ' ')).includes(masked)));
}

/** 서로 다른 값이 같은 모양으로 가려져 되돌릴 수 없는 가림 모양 (같은 구·같은 길이 주소 둘, 끝 4자리가 같은 전화 둘) */
export function ambiguousMasks(source: string, literal = source): string[] {
  const mine = userMasked(literal);
  const { entries, sent } = masksOf(source);
  const near = nearByMask(entries, sent, mine);
  return [...new Set(entries.filter((e) => (e.originals.size > 1 || near.has(e.masked)) && !mine(e.masked, e.flat)).map((e) => e.masked))];
}

/** 가린 모양 → 원래 값 (모두 ● 인 꼴은 셋째 칸에 보낸 글에서 그 꼴 앞에 있던 낱말, 넷째 칸에 가를 때만 뒤 낱말.
 *  같은 모양이 앞·뒤 낱말마다 따로 있을 수 있다. 지역번호 없는 전화의 셋째 칸은 답에서 바로 앞에 있으면 다른 번호인 앞자리.
 *  다섯째 칸은 그 꼴이 여러 값에서 나왔을 때 줄의 낱말로 값을 정하는 열쇠: 값마다 한 줄이고, 사용자가 가려 둔 자리의 값은 가린 꼴 그대로) */
export type MaskTable = Array<[string, string, string[]?, string?, Near?]>;

export function maskTable(source: string, literal = source): MaskTable {
  const { entries, sent } = masksOf(source);
  // 가린 모양에는 늘 ● 가 든다: 글에 ● 가 없으면 모양마다 글 전체를 훑지 않는다 (명부 1만 줄에서 2초 넘게 걸렸다)
  const mine = userMasked(literal);
  const near = nearByMask(entries, sent, mine);
  return entries
    .flatMap((e): MaskTable => {
      const n = near.get(e.masked);
      if (n) return [...n.values].map((value) => [e.masked, value, e.leads, undefined, n]);
      if (e.originals.size !== 1 || mine(e.masked, e.flat)) return [];
      const original = [...e.originals][0];
      if (allDots(e.masked)) return [e.after === undefined ? [e.masked, original, [...e.before]] : [e.masked, original, [...e.before], e.after]];
      return [e.leads ? [e.masked, original, e.leads] : [e.masked, original]];
    })
    .sort((a, b) => b[0].length - a[0].length);
}

/** m: 모양 → [원래 값, 앞 낱말들, 뒤 낱말(가를 때만), 줄의 낱말로 정하는 열쇠] 목록 (모두 ● 인 꼴과 여러 값에서 나온 꼴만 여럿이다) */
type Known = [string, string[], string?, Near?];
type Shape = { off: number; len: number; m: Map<string, Known[]> };
const shapeCache = new WeakMap<MaskTable, Shape[]>();
/** 대응표를 (첫 ● 앞 글자 수, 모양 길이) 묶음으로 (표마다 한 번: 편집기 AI 는 칸마다 되돌린다) */
function shapesOf(table: MaskTable): Shape[] {
  const hit = shapeCache.get(table);
  if (hit) return hit;
  const byShape = new Map<string, Shape>();
  for (const [masked, original, before, after, near] of table) {
    const off = masked.indexOf('●');
    const k = `${off}:${masked.length}`;
    if (!byShape.has(k)) byShape.set(k, { off, len: masked.length, m: new Map() });
    const m = byShape.get(k)!.m;
    if (!m.has(masked)) m.set(masked, []);
    m.get(masked)!.push([original, before ?? [], after, near]);
  }
  const shapes = [...byShape.values()].sort((a, b) => b.len - a.len);
  shapeCache.set(table, shapes);
  return shapes;
}

/** ● 덩이 (빈칸·쉼표·괄호를 사이에 둔 것까지) */
const RUN = /●+(?:[\s,()]*●+)*/g;
/** 글의 그 자리에 묶음 s 의 가린 모양이 맞으면 그 모양의 줄들 */
function fitter(answer: string): (start: number, s: Shape) => Known[] | undefined {
  // 더 긴 가림 모양의 일부로 든 것은 바꾸지 않는다("●●● ●●●" 안의 "●●● ●●"): 앞뒤가 가림 글자가 아닌 자리만.
  // 빈칸·쉼표·괄호를 사이에 둔 ● 도 같은 덩이다: 주소 "●●● ●● ●●●● ●●●●●" 의 앞부분을 다른 사람 주소 "●●● ●●" 로 되돌렸다.
  // 모양마다 답 전체를 정규식으로 훑으면 명부 1만 줄에서 3초 넘게 엔진이 멈췄다 → 답의 ● 덩이가 시작하는 자리마다
  // (첫 ● 앞 글자 수, 모양 길이) 묶음으로 그 자리 글을 잘라 표에서 바로 찾는다 (긴 모양부터)
  const joined = /[\s,()]/;
  const dotBefore = (i: number) => { for (let j = i - 1; j >= 0; j--) { if (answer[j] === '●') return true; if (!joined.test(answer[j])) return false; } return false; };
  // 다음 줄 첫머리의 ● 글머리표는 같은 덩이가 아니다: "● 장소: 종로구 ●●●● ●●●⏎● 문의 …" 의 주소·주민등록번호(끝이 ●)를 되돌리지 않아 문서 만들기를 거절했다
  const bullets = new Set([...answer.matchAll(DOT_BULLET)].map((m) => m.index + m[1].length));
  const dotAfter = (i: number) => { for (let j = i; j < answer.length; j++) { if (answer[j] === '●') return !bullets.has(j); if (!joined.test(answer[j])) return false; } return false; };
  // 모두 ● 인 꼴(띄어 쓰지 않은 주소 "시청로1" → "●●●●")은 앞뒤가 숫자·줄표·숫자 옆 점이면 번호의 가린 자리다:
  // 되돌리지 못한 전화 "010-●●●●-5678" 의 가운데를 같은 길이 주소로 바꿔 "010-시청로1-5678" 이 되었다
  const numberSide = (a: string | undefined, b: string | undefined) => /[\d-]/.test(a ?? '') || (a === '.' && /\d/.test(b ?? ''));
  return (start, s) => {
    const cand = answer.slice(start, start + s.len);
    const list = s.m.get(cand);
    // 앞뒤 ● 는 후보가 ● 로 시작·끝날 때만 본다: 후보가 "010-" 처럼 글자로 시작하면 앞의 ● 는 다른 가린 값이다
    // (모양 전체 앞뒤를 보았더니 "900101-●●●●●●●, 010-●●●●-5678"·"(주소, 전화)"·"● 글머리표 뒤 전화"의 전화를 되돌리지 않았다)
    if (list === undefined || (cand.startsWith('●') && dotBefore(start)) || (cand.endsWith('●') && dotAfter(start + s.len))) return undefined;
    if (allDots(cand) && (numberSide(answer[start - 1], answer[start - 2]) || numberSide(answer[start + s.len], answer[start + s.len + 1]))) return undefined;
    if (LOCAL_MASK.test(cand) && insideLonger(answer, start, start + s.len, list[0][1])) return undefined;
    return list;
  };
}

/** 대응표로 답의 가린 값을 되돌린다. beside: 답의 값 하나만 떼어 되돌릴 때 함께 볼 앞뒤 글 (돌려주는 글에는 들지 않는다) */
export function restoreWith(table: MaskTable, answer: string, beside?: Beside): string {
  if (!answer.includes('●') || !table.length) return answer;
  const shapes = shapesOf(table);
  const text = beside ? beside.before + answer + beside.after : answer;
  const fits = fitter(text);
  let out = '';
  let at = beside?.before.length ?? 0;
  const end = at + answer.length;
  /** 여러 값에서 나온 꼴 가운데 값을 정하지 못한 마지막 자리의 끝 */
  let lost = -1;
  for (const run of text.matchAll(RUN)) {
    if (run.index >= end) break;
    for (const s of shapes) {
      const start = run.index - s.off;
      if (start < at || start + s.len > end) continue;
      const list = fits(start, s);
      if (!list) continue;
      const cand = text.slice(start, start + s.len);
      const near = list[0][3];
      if (near) {
        const value = pickNear(near, text, start, cand, lost, beside?.labels);
        // 부른 쪽이 표에서 뺀 값은 쓰지 않는다
        const known = value !== undefined && (list.length === near.values.size || list.some(([v]) => v === value));
        out += text.slice(at, start) + (known ? value : cand);
        at = start + s.len;
        // 정하지 못한 자리에 이 꼴의 뒷부분과 같은 더 짧은 꼴의 값을 넣지 않는다
        if (!known) lost = at;
        break;
      }
      // 모두 ● 인 꼴은 보낸 글에서 그 꼴 바로 앞에 있던 낱말(시·구 이름, 표의 앞 칸 글)이 답에서도 바로 앞에 있을 때만, 그 낱말의 값으로:
      // 모델이 스스로 쓴 자리표시 "참석 인원 ●●●●명"·"행사 장소: ●●●●" 가 같은 길이 주소로 바뀌어 "참석 인원 시청로1명" 이 되었다
      const word = allDots(cand) ? wordBefore(text.slice(Math.max(0, start - 64), start)) : '';
      const next = allDots(cand) ? wordAfter(text.slice(start + s.len, start + s.len + 64)) : '';
      const original = allDots(cand) ? list.find(([, before, after]) => before.includes(word) && (after === undefined || after === next))?.[0] : list[0][0];
      if (original === undefined) continue;
      out += text.slice(at, start) + original;
      at = start + s.len;
      break;
    }
  }
  return out + text.slice(at, end);
}

export function restoreMasked(source: string, answer: string): string {
  return answer.includes('●') ? restoreWith(maskTable(source), answer) : answer;
}

/** 줄 첫머리의 ● 하나 + 빈칸은 글머리표다("● 추진 배경" · "- ● 문의"). 뒤가 또 ● 면 띄어 쓴 주소의 가린 꼴("● ●●")일 수 있어 빼지 않는다 */
const DOT_BULLET = /^([ \t>#*-]*)●[ \t]+(?!●)(?=\S)/gm;
/** 글에 든 가린 덩이(● 이어진 것). 글머리표까지 세면 전화를 다 되돌린 글도 "되돌릴 수 없다"며 문서 만들기를 거절했다 */
export const dotRuns = (text: string): string[] => text.replace(DOT_BULLET, '$1').match(/●+/g) ?? [];

export interface AskOptions {
  system?: string;
  messages: ChatMessage[];
  maxTokens?: number;
  json?: boolean;
  /** 이 모양의 JSON 만 (json 을 함께 켬) */
  schema?: JsonSchema;
  signal: AbortSignal;
  /** 토큰을 프론트로 흘려보낼지 (기본 켬) */
  stream?: boolean;
  /** 받는 글자 수 상한만 따로 (공급자에 보내는 maxTokens 는 그대로). 편집기 AI 의 큰 칸 채우기 답이 기본 상한에 걸려
   *  "같은 말을 되풀이" 오류로 끝났다 */
  answerChars?: number;
}

/** 공급자 호출 — 클라우드면 설정에 따라 개인정보를 가린 뒤 보낸다.
 *  system 은 가리지 않으니 고정 지시문만 넣고, 문서·기관 정보 같은 내용은 messages 로 보낼 것.
 *  구독 프로그램(Claude Code·Codex)은 system 도 대화와 같은 글로 넘어가므로 system 까지 가린다. */
export async function ask(opts: AskOptions): Promise<{ text: string; redacted: number; truncated?: boolean; restore: (answer: string, beside?: Beside) => string; unresolved: (restored: string) => boolean }> {
  // 이름을 못 풀면 점 없는 이름·내부 도메인을 내부로 짐작한 판정(isCloud=false)을 믿지 않고 가린다: DNS 가 3초를 넘긴 요청에서
  // 가리기가 꺼진 채 나갔다(같은 이름을 관문은 공인 주소로 풀어 외부로 기록하고 통과시켰다)
  const resolved = await primeHost();
  const p = getProvider();
  const { ai } = getSettings();
  let redacted = 0;
  let messages = opts.messages;
  let system = opts.system;
  if ((p.isCloud || !resolved) && ai.redact_before_cloud) {
    messages = messages.map((m) => {
      const r = redactForCloud(m.content, { rules: CLOUD_RULES });
      redacted += r.hits.length;
      return { ...m, content: r.text };
    });
    if (system && (p.id === 'claude-code' || p.id === 'codex' || p.id === 'gemini-cli')) {
      const r = redactForCloud(system, { rules: CLOUD_RULES });
      redacted += r.hits.length;
      system = r.text;
    }
  }
  // 답 길이 상한: 서버가 max_tokens 를 무시하거나 모델이 같은 말을 끝없이 되풀이하면 수십만 자가 온다.
  // 그 글이 미리보기·검사로 넘어가면 엔진이 몇 분씩 멈춰 다른 일(문서 열기·편집기)까지 못 한다 → 넘으면 그 자리에서 끊는다
  const cap = Math.max(answerCharCap(opts.maxTokens), opts.answerChars ?? 0);
  const guard = new AbortController();
  let got = 0;
  let over = false;
  /** 답이 길이 한도에서 끊겼다 (부른 쪽이 본다: 고쳐 쓰기는 끊긴 글을 문서에 넣으면 안 된다) */
  let truncated = false;
  const count = (chars: number) => {
    got += chars;
    if (got > cap && !over) { over = true; guard.abort(); }
  };
  const req: ChatRequest = {
    system,
    messages,
    maxTokens: opts.maxTokens,
    json: opts.json || Boolean(opts.schema),
    schema: opts.schema,
    signal: AbortSignal.any([opts.signal, guard.signal]),
    // 화면으로 흘려보내지 않는 호출(stream: false)도 받는 글자는 센다: 끝난 뒤에만 보면 되풀이하는 답을 끝까지 기다리게 된다
    onToken: (t) => { count(t.length); if (!over && opts.stream !== false) sendToken(t); },
    // 숨긴 사고 글도 센다: 닫지 않은 <think> 뒤 30만 자를 상한 없이 받았다
    onHidden: (chars) => count(chars),
    onTruncated: () => { truncated = true; },
  };
  let text: string;
  try {
    text = await p.chat(req);
  } catch (err) {
    if (over) throw new Error(ANSWER_TOO_LONG);
    throw err;
  }
  if (over || text.length > cap) throw new Error(ANSWER_TOO_LONG);
  // 가린 값("02-●●●-7114")을 답에서 되돌리는 함수 — 답을 문서·표에 넣는 쪽이 쓴다(가린 채 넣으면 연락처가 ● 로 바뀐 문서가 나온다)
  const source = [opts.system ?? '', ...opts.messages.map((m) => m.content)].join('\n');
  // 사용자가 이미 가려 둔 자리 판정은 시스템·사용자 글에서만 — 다시 받기에 실은 앞 답(모델이 쓴 가린 꼴)까지 보면 되돌리기가 통째로 꺼졌다.
  // 대응표는 한 번만 만든다(도구 인자마다 대화 전체를 다시 가리면 30만 자 기록에서 50번에 5초, 그동안 엔진이 멈췄다)
  const literal = [opts.system ?? '', ...opts.messages.filter((m) => m.role !== 'assistant').map((m) => m.content)].join('\n');
  let table: MaskTable | undefined;
  let unsure: string[] | undefined;
  const restore = (answer: string, beside?: Beside) => (redacted && answer.includes('●') ? restoreWith((table ??= maskTable(source, literal)), answer, beside) : answer);
  /** 되돌린 글에 원래 값으로 바꾸지 못한 가림 꼴이 남았다. 그 글을 문서에 쓰면 개인정보 자리가 ● 로 바뀐다(부르는 쪽이 거절·알림).
   *  같은 모양이 둘인 것뿐 아니라, 모델이 꼴을 조금 바꿔 옮긴 것("０１０－●●●●"·"●●●●-6789")도: 사용자 글에 없던 ● 덩이가 남으면 */
  // 사용자 글에 있던 ● 덩이는 같은 길이 덩이로만 견준다(글자열로 보면 미리 가린 주민등록번호 안의 "●●●●" 를 사용자 것으로 보아 알리지 않았다)
  let litRuns: Set<string> | undefined;
  const unresolved = (restored: string) => redacted > 0 && restored.includes('●')
    && ((unsure ??= ambiguousMasks(source, literal)).some((m) => restored.includes(m)) || dotRuns(restored).some((run) => !(litRuns ??= new Set(dotRuns(literal))).has(run)));
  return { text, redacted, restore, unresolved, ...(truncated ? { truncated: true } : {}) };
}

/** 되돌리지 못한 가림 꼴이 남았을 때 알림 (고쳐 쓰기·칸 채우기·대화·초안) */
export const UNRESOLVED_NOTE = '외부 AI 로 보낼 때 가린 개인정보(주소·전화 등) 가운데 일부를 원래 값으로 되돌리지 못했습니다. ● 로 남은 자리를 원문을 보고 직접 고치세요.';

export const ANSWER_TOO_LONG = 'AI 답이 끝없이 길어져 멈췄습니다. 같은 말을 되풀이했을 수 있습니다. 다시 시도하거나 다른 모델로 바꿔 보세요.';

/** AI 답 글자 수 상한 — 답 토큰 한도의 여섯 배(토큰 하나가 길어야 네댓 자), 적어도 4만 자 */
export function answerCharCap(maxTokens?: number): number {
  return Math.max(40_000, (maxTokens ?? 8192) * 6);
}

/** JSON 응답 파싱 — 코드펜스·앞뒤 잡문·끝 쉼표가 섞여도 첫 객체를 꺼낸다.
 *  통째로 먼저 읽는다: say 글 안에 코드 블록(```)이 든 멀쩡한 답을 그 블록만 꺼내 읽어 "형식이 깨졌다"로 실패했다.
 *  앞에 "[확인] …" 같은 대괄호 글이 붙으면 첫 { 부터도 읽어 본다 */
export function parseJsonLoose<T>(text: string): T {
  const tryParse = (body: string, open: '{' | '[' | null): T | undefined => {
    const start = open ? body.indexOf(open) : body.search(/[[{]/);
    if (start < 0) return undefined;
    const close = body[start] === '{' ? '}' : ']';
    const slice = body.slice(start, body.lastIndexOf(close) + 1);
    for (const t of [slice, slice.replace(/,\s*([}\]])/g, '$1')]) { try { return JSON.parse(t) as T; } catch { /* 다음 */ } }
    return undefined;
  };
  try { return JSON.parse(text.trim()) as T; } catch { /* 아래 */ }
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const found = (fenced ? tryParse(fenced[1], null) : undefined) ?? tryParse(text, null) ?? tryParse(text, '{');
  if (found !== undefined) return found;
  if (!/[[{]/.test(text)) throw new Error('AI 응답에서 JSON을 찾지 못했습니다');
  // 깨진 JSON: 종전처럼 SyntaxError 로 (부른 쪽이 다시 받기·안내를 정한다)
  const start = text.search(/[[{]/);
  return JSON.parse(text.slice(start, text.lastIndexOf(text[start] === '{' ? '}' : ']') + 1)) as T;
}
