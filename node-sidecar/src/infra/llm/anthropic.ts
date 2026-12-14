/** Anthropic Claude 공급자 (공식 SDK, 스트리밍)
 *
 * Opus 5.5 계열은 temperature·thinking 끄기가 400 이라 보내지 않는다.
 * 정책 거절(stop_reason "refusal") 시 서버 측 대체 모델로 이어 받도록 fallbacks:"default" 를 켠다.
 */

import Anthropic from '@anthropic-ai/sdk';
import { assertAllowed } from '../net-guard.js';
import { patientFetch } from './http.js';
import { aiTimeoutMs, httpError, type ChatRequest, type LlmProvider } from './types.js';

const FALLBACK_MODELS = new Set(['claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5']);
type ImageMime = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

export function createAnthropicProvider(cfg: { api_key: string; model: string }, timeoutMs: number): LlmProvider {
  timeoutMs = aiTimeoutMs(timeoutMs);
  const model = cfg.model || 'claude-opus-5-5';
  return {
    id: 'anthropic',
    isCloud: true,
    supportsVision: true,
    async chat(req: ChatRequest) {
      if (!cfg.api_key) throw new Error('Claude API 키가 없습니다. 설정 › AI 연결에서 넣으세요.');
      await assertAllowed('https://api.anthropic.com/v1/messages');
      // SDK 는 주소·토큰·헤더를 환경 변수(Claude Code·사내 게이트웨이용 ANTHROPIC_BASE_URL·AUTH_TOKEN·CUSTOM_HEADERS)에서도 읽는다 —
      // 그러면 관문이 확인하고 기록한 곳(api.anthropic.com)과 다른 곳으로 문서가 갔다. 주소·토큰은 박고, 헤더 변수는 지우고, 넘겨주기는 따르지 않는다
      delete process.env.ANTHROPIC_CUSTOM_HEADERS;
      // SDK 의 timeout 은 응답 머리까지만 잰다: 답 도중에 멈춘 흐름은 시간 상한이 걸리지 않았다(상한 2초로 시험, 20초 뒤에도 기다림).
      // 온 조각마다 시계를 다시 맞춘다. 생각하는 동안 오는 ping 도 조각이라 살아 있는 답은 끊지 않는다
      // SDK 가 붐빔 거절 뒤 다시 보낼 때는 시계를 끈다(머리까지는 SDK 가 잰다): 앞 거절이 온 때부터 재면 쉰 시간만큼 일찍 끊었다
      const idle = new AbortController();
      let timer: NodeJS.Timeout | undefined;
      const touch = () => {
        clearTimeout(timer);
        timer = setTimeout(() => idle.abort(new Error('idle')), timeoutMs);
      };
      const client = new Anthropic({ apiKey: cfg.api_key, authToken: null, baseURL: 'https://api.anthropic.com', timeout: timeoutMs, maxRetries: 2, fetchOptions: { redirect: 'error' }, fetch: (u, init) => { clearTimeout(timer); return patientFetch(String(u), init as RequestInit, touch); } });

      const messages: Anthropic.Beta.BetaMessageParam[] = req.messages.map((m) => ({
        role: m.role,
        content: [
          ...(m.images ?? []).map((img) => ({
            type: 'image' as const,
            source: { type: 'base64' as const, media_type: img.mime as ImageMime, data: img.base64 },
          })),
          { type: 'text' as const, text: req.json && m === req.messages.at(-1) ? `${m.content}\n\nJSON 객체 하나만 출력하세요.` : m.content },
        ],
      }));

      const useFallback = FALLBACK_MODELS.has(model);
      const stream = client.beta.messages.stream(
        {
          model,
          max_tokens: req.maxTokens ?? 16_000,
          ...(req.system ? { system: req.system } : {}),
          messages,
          ...(useFallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } : {}),
        } as Anthropic.Beta.MessageCreateParamsStreaming,
        { signal: AbortSignal.any([req.signal, idle.signal]) },
      );

      try {
        let out = '';
        for await (const event of stream) {
          if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
            out += event.delta.text;
            req.onToken?.(event.delta.text);
          }
        }
        const final = await stream.finalMessage();
        if (final.stop_reason === 'refusal') throw new Error('Claude가 이 요청을 거절했습니다. 내용을 바꿔 다시 시도하세요.');
        if (final.stop_reason === 'max_tokens' || (final.stop_reason as string) === 'model_context_window_exceeded') req.onTruncated?.();
        return out;
      } catch (err) {
        if (idle.signal.aborted && !req.signal.aborted) {
          throw new Error(`Claude가 ${Math.round(timeoutMs / 1000)}초 동안 응답하지 않습니다. 잠시 뒤 다시 시도하고, 계속되면 문서를 나눠 보내세요.`);
        }
        throw err;
      } finally {
        clearTimeout(timer);
      }
    },
    /** 이 키로 쓸 수 있는 모델 (공식 Models API, 새것부터) */
    async listModels(signal) {
      if (!cfg.api_key) throw new Error('Claude API 키를 넣은 뒤 모델을 불러오세요.');
      const url = 'https://api.anthropic.com/v1/models?limit=1000';
      await assertAllowed(url);
      const res = await fetch(url, { headers: { 'x-api-key': cfg.api_key, 'anthropic-version': '2023-06-01' }, signal: signal ?? AbortSignal.timeout(15_000), redirect: 'manual' });
      if (!res.ok) throw await httpError(res, 'Anthropic');
      const body = (await res.json()) as { data?: Array<{ id?: string }> };
      return (body.data ?? []).map((m) => m.id ?? '').filter(Boolean);
    },
  };
}
