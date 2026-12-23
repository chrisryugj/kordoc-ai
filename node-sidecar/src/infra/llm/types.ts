/** AI 공급자 공통 인터페이스 */

import { DEFAULT_SETTINGS } from '../config.js';
import { checkValue } from '../policy.js';
import { headOf } from '../../../studio-plugin/whole-cut.mjs';

export interface ChatImage {
  mime: string;
  base64: string;
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  images?: ChatImage[];
}

/** JSON 스키마 (object·array·string·enum 정도의 단순한 모양만 쓴다) */
export type JsonSchema = Record<string, unknown>;

export interface ChatRequest {
  system?: string;
  messages: ChatMessage[];
  maxTokens?: number;
  /** JSON 객체 하나만 내도록 강제 (지원하는 공급자에서) */
  json?: boolean;
  /** 이 모양의 JSON 만 내도록 강제 — 내장 엔진은 문법(grammar), OpenAI 호환은 json_schema. json 을 함께 켠다 */
  schema?: JsonSchema;
  signal: AbortSignal;
  onToken?: (text: string) => void;
  /** 받았지만 보이지 않게 거른 글자 수 (사고 글 <think>). 답 글자 상한에 함께 센다 */
  onHidden?: (chars: number) => void;
  /** 답이 길이 한도(max_tokens)에 걸려 중간에서 끊겼을 때 공급자가 부른다 */
  onTruncated?: () => void;
}

export interface LlmProvider {
  id: string;
  /** 문서가 PC 밖(인터넷)으로 나가는 공급자인지 — 자동 마스킹·폐쇄망 차단 기준 */
  isCloud: boolean;
  supportsVision: boolean;
  chat(req: ChatRequest): Promise<string>;
  listModels?(signal?: AbortSignal): Promise<string[]>;
  /** 실제로 쓰는 컨텍스트 크기(토큰). 모르면 undefined */
  contextTokens?(signal?: AbortSignal): Promise<number | undefined>;
}

/** 응답 한 줄(SSE)·JSON 답 한 덩이의 글자 상한. 편집기 AI 답 상한(24만 자)을 \u 꼴로 늘려 써도 들어가는 크기.
 *  줄바꿈 없는 20MB 한 줄을 끝없이 모아 엔진이 1GB 넘게 썼다 */
export const LINE_CHARS = 4_000_000;
const LINE_TOO_LONG = 'AI 서버가 줄바꿈 없이 너무 긴 응답을 보내 받기를 멈췄습니다. 설정 › AI 연결의 주소가 OpenAI 호환 API 인지 확인하거나 다른 모델로 다시 시도하세요.';

/** fetch 응답 본문을 SSE `data:` 줄 단위로 */
export async function* sseData(res: Response, signal: AbortSignal): AsyncGenerator<string> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  /** buf 에서 줄바꿈을 이미 찾아 본 자리 (새로 온 글만 훑는다) */
  let seen = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf('\n', seen)) >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, '');
        buf = buf.slice(nl + 1);
        seen = 0;
        if (line.startsWith('data:')) yield line.slice(5).trim();
      }
      seen = buf.length;
      if (buf.length > LINE_CHARS) throw new Error(LINE_TOO_LONG);
    }
    if (buf.startsWith('data:')) yield buf.slice(5).trim();
  } finally {
    // 다 읽지 않고 멈추면 남은 본문을 버린다 (연결을 쥔 채 두지 않게)
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** 응답 본문 전체를 글로 (LINE_CHARS 까지) */
export async function readCapped(res: Response, signal: AbortSignal): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let out = '';
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      out += decoder.decode(value, { stream: true });
      if (out.length > LINE_CHARS) throw new Error(LINE_TOO_LONG);
    }
    return out + decoder.decode();
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** 하루 단위 한도에 걸린 거절인가 (기다려도 오늘은 안 풀린다) — 서버가 본문에 적는 한도 이름으로 가린다 */
const dailyQuota = (body: string) => /per[\s_-]?day|daily|free[\s_-]?tier.*(day|limit: 0)|limit: 0\b/i.test(body);
/** 결제·크레딧이 다 된 거절인가 (기다려도 안 풀린다: OpenAI insufficient_quota, Anthropic credit balance) */
export const billingQuota = (body: string) => /insufficient_quota|credit balance is too low|exceeded your current quota|billing/i.test(body);
const BILLING_HINT = '사용 크레딧·결제 한도가 다 됐습니다. 기다려도 풀리지 않습니다. 그 AI 회사 누리집에서 결제·크레딧을 확인하거나, 설정 › AI 연결에서 다른 AI를 고르세요.';

/** HTTP 오류를 사람이 읽을 문장으로 */
export async function httpError(res: Response, who: string): Promise<Error> {
  const full = await res.text().catch(() => '');
  const body = headOf(full, 300);
  if (billingQuota(full)) return new Error(`${who}: ${BILLING_HINT}`);
  // Gemini 는 틀린 키를 400 으로 돌려준다
  if (res.status === 400 && /API key not valid|API_KEY_INVALID/i.test(full)) return new Error(`${who}: API 키가 맞지 않습니다. 설정 › AI 연결에서 API 키를 확인하세요.`);
  if (res.status === 401 || res.status === 403) return new Error(`${who}: 인증에 실패했습니다 (${res.status}). 설정 › AI 연결에서 API 키를 확인하세요.`);
  if (res.status === 404) return new Error(`${who}: 모델이나 주소를 찾을 수 없습니다 (404). 설정 › AI 연결에서 주소와 모델 이름을 확인하세요. ${body}`);
  if (res.status === 429 && dailyQuota(full)) return new Error(`${who}: 오늘 쓸 수 있는 사용량을 다 썼습니다. 내일 다시 쓰거나, 설정 › AI 연결에서 다른 모델이나 다른 AI를 고르세요.`);
  if (res.status === 429) return new Error(`${who}: 요청 한도를 넘었습니다 (429). 잠시 후 다시 시도하세요.`);
  // 맥락(한 번에 넣을 수 있는 글) 초과 — 영어 JSON 을 그대로 보이면 무엇을 할지 몰랐다
  if ((res.status === 400 || res.status === 413) && /context[_\s-]?length|maximum context|too many tokens|prompt (?:is )?too long|context window|exceeds? (?:the )?(?:model'?s? )?(?:maximum|context)/i.test(full)) {
    return new Error(`${who}: 문서가 이 모델이 한 번에 읽을 수 있는 양보다 깁니다. 문서를 나눠 넣거나 쪽 범위를 줄이고, 아니면 설정 › AI 연결에서 더 긴 글을 읽는 모델을 고르세요.`);
  }
  return new Error(`${who}: 오류 ${res.status} ${body}`);
}

/** AI 시간 상한(ms)을 부르는 쪽에서도 거른다: 설정 쪽과 같은 범위(policy checkValue 'ai.timeout_ms', 0.1초~60분 정수)가 아니면 기본값(180초).
 *  설정을 거치지 않고 넘어온 0·음수·NaN 이면 응답 멈춤 타이머가 바로 울리고, 1e10 같은 큰 값은 setTimeout 상한(약 24.8일)을 넘어 1ms 로
 *  울려 모든 AI 가 곧바로 "응답하지 않습니다"로 실패했다 */
export function aiTimeoutMs(v: unknown): number {
  return typeof v === 'number' && !('why' in checkValue('ai.timeout_ms', v)) ? v : DEFAULT_SETTINGS.ai.timeout_ms;
}

/** 잠깐 붐벼서 온 거절을 다시 보낼 때 기다리는 시간(ms). 시험은 짧게 바꿔 쓴다 */
export const retryPolicy = { waits: [2000, 5000] };
/** 다시 보내 볼 만한 거절: 서버가 붐빔·잠깐 못 받음 (게이트웨이 502·504, 503, 529) 과 분당 한도(429) */
const RETRY_STATUS = new Set([429, 502, 503, 504, 529]);

/** 요청을 보내고, 잠깐 붐벼서 온 거절이면 조금 기다렸다 다시 보낸다 (두 번까지). 아직 답을 한 글자도 받지 않은 때라
 *  두 번 보내도 결과가 겹치지 않는다. 하루 한도 거절·그 밖의 오류는 그대로 돌려줘 부른 쪽이 알린다 */
export async function sendRetrying(send: () => Promise<Response>, signal: AbortSignal): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const res = await send();
    if (res.ok || !RETRY_STATUS.has(res.status) || attempt >= retryPolicy.waits.length) return res;
    if (res.status === 429) { const b = await res.clone().text().catch(() => ''); if (dailyQuota(b) || billingQuota(b)) return res; }
    // 서버가 기다릴 시간을 알려 주면 그만큼 (너무 길면 기다리지 않고 알린다)
    const after = Number(res.headers.get('retry-after'));
    if (Number.isFinite(after) && after > 15) return res;
    await res.body?.cancel().catch(() => undefined);
    const ms = Math.max(retryPolicy.waits[attempt], Number.isFinite(after) && after > 0 ? after * 1000 : 0);
    await new Promise<void>((resolve, reject) => {
      const stop = () => { clearTimeout(timer); reject(signal.reason ?? new DOMException('취소했습니다.', 'AbortError')); };
      const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, ms);
      if (signal.aborted) stop(); else signal.addEventListener('abort', stop, { once: true });
    });
  }
}

/** 사고 과정 태그(<think>…</think>)를 걷어 내는 스트림 거름망 — 본문에 사고를 섞어 보내는 서버(llama-server·LM Studio 일부) 대비
 *
 * push(조각) 은 새로 보여 줄 글만 돌려준다. 태그가 조각 경계에 걸려도 깨지지 않게 끝의 `<…` 는 잠시 붙잡아 둔다.
 * 상태(사고 안인지·붙잡은 끝)만 들고 새 조각만 본다: 조각마다 받은 글 전체를 다시 훑어 30만 자 사고 글에 10.5초(주 스레드 4초 멈춤)였다.
 * 닫히지 않은 <think> 뒤는 끝까지 보이지 않는다. 숨긴 글자 수는 hidden 으로 센다(답 글자 상한에 넣는다).
 */
export function createThinkFilter(): { push(chunk: string): string; flush(): string; readonly hidden: number } {
  const OPEN = '<think>';
  const CLOSE = '</think>';
  let thinking = false;
  /** 닫는 태그 뒤 빈칸은 버린다 (다음 조각으로 이어져도) */
  let skipSpace = false;
  /** 조각 끝에 걸린 태그 앞부분 (다음 조각과 붙여 본다) */
  let held = '';
  let hidden = 0;
  /** s 끝이 tag 의 앞부분이면 그 자리 (아니면 -1) */
  const partialAt = (s: string, tag: string) => {
    for (let k = Math.max(0, s.length - tag.length + 1); k < s.length; k++) if (tag.startsWith(s.slice(k))) return k;
    return -1;
  };
  return {
    push(chunk) {
      let s = held + chunk;
      held = '';
      let out = '';
      while (s) {
        if (thinking) {
          const end = s.indexOf(CLOSE);
          if (end < 0) {
            const k = partialAt(s, CLOSE);
            const keep = k < 0 ? '' : s.slice(k);
            hidden += s.length - keep.length;
            held = keep;
            break;
          }
          hidden += end + CLOSE.length;
          s = s.slice(end + CLOSE.length);
          thinking = false;
          skipSpace = true;
          continue;
        }
        if (skipSpace) {
          const t = s.replace(/^\s+/, '');
          hidden += s.length - t.length;
          s = t;
          if (!s) break;
          skipSpace = false;
        }
        const open = s.indexOf(OPEN);
        if (open >= 0) {
          out += s.slice(0, open);
          hidden += OPEN.length;
          s = s.slice(open + OPEN.length);
          thinking = true;
          continue;
        }
        const k = partialAt(s, OPEN);
        out += k < 0 ? s : s.slice(0, k);
        held = k < 0 ? '' : s.slice(k);
        break;
      }
      return out;
    },
    flush() {
      // 닫히지 않은 사고 안이면 붙잡은 것도 사고 글이다
      const out = thinking ? '' : held;
      if (thinking) hidden += held.length;
      held = '';
      return out;
    },
    get hidden() { return hidden; },
  };
}
