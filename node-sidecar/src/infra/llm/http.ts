/** AI 에 글을 보내고 답을 기다리는 요청 (node:http(s)).
 *
 * 내장 fetch 는 응답 머리와 본문 조각 사이를 300초까지만 기다린다(undici headersTimeout·bodyTimeout, 공개된 방법으로는 못 바꾼다).
 * 첫 글자까지 720초를 기다린다는 공급자가 302초에 "fetch failed" 로 끊겼고, 기관이 ai.timeout_ms 를 60분으로 늘려도 같았다(Node 26 실측).
 * 여기서는 연결만 10초(내장 fetch 와 같은 값)로 재고, 답을 기다리는 시간은 부르는 쪽의 신호(멈춘 시간 타이머)만 잰다.
 * - 관문(assertAllowed)은 부르는 쪽이 요청 전에 지난다. 넘겨주기(3xx)는 어떤 때도 따라가지 않는다: 'error' 면 실패, 아니면 그 응답을 그대로 돌려준다.
 * - 실패는 fetch 와 같은 꼴(TypeError 'fetch failed' + cause, 멈추면 신호의 까닭)이라 부르는 쪽·Anthropic SDK·오류 문장 표가 그대로 쓴다. 다른 공급자도 긴 답은 이것으로.
 */

import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';

const CONNECT_MS = 10_000;
/** 본문을 가질 수 없는 상태 (Response 가 본문을 주면 던진다) */
const NO_BODY = new Set([204, 205, 304]);

const failed = (cause: unknown) => new TypeError('fetch failed', { cause });

/** 본문 조각. 끊기면 멈추기·시간 초과의 까닭(DOMException 등)이나 연결 실패로 */
async function* bodyOf(res: IncomingMessage, signal: AbortSignal | undefined, onData?: () => void): AsyncGenerator<Uint8Array> {
  try {
    for await (const c of res) { onData?.(); yield c as Uint8Array; }
  } catch (err) {
    signal?.throwIfAborted();
    throw failed(err);
  }
}

/** 본문 흐름. 읽지 않고 버려도 연결을 끊는다: 한 번도 읽지 않은 제너레이터는 return 해도 안의 정리가 돌지 않아,
 *  붐빔(503)·꼴 거절(400) 뒤 다시 보낼 때마다 앞 연결이 서버가 끊을 때까지 남았다 */
function streamOf(res: IncomingMessage, signal: AbortSignal | undefined, onData?: () => void): ReadableStream<Uint8Array> {
  const chunks = bodyOf(res, signal, onData);
  return new ReadableStream<Uint8Array>({
    async pull(c) {
      const { done, value } = await chunks.next();
      if (done) c.close(); else c.enqueue(value);
    },
    cancel() { res.destroy(); },
  }, { highWaterMark: 0 });
}

/** onData: 응답 머리와 본문 조각이 올 때마다 (조각을 직접 읽지 않는 SDK 의 멈춘 시간을 재는 데 쓴다) */
export function patientFetch(input: string, init: RequestInit = {}, onData?: () => void): Promise<Response> {
  const signal = init.signal ?? undefined;
  return new Promise<Response>((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    const url = new URL(input);
    // accept-encoding: 압축을 풀지 않으니 압축하지 않은 답만 받는다. connection: 쉬던 연결을 서버가 끊는 순간에 다시 쓰지 않게 요청마다 새로
    const headers = { accept: '*/*', 'user-agent': 'node', ...Object.fromEntries(new Headers(init.headers)), 'accept-encoding': 'identity', connection: 'close' };
    const req = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, { method: init.method ?? 'GET', headers, signal });
    const connect = setTimeout(() => req.destroy(Object.assign(new Error('연결 시간 초과'), { code: 'ETIMEDOUT' })), CONNECT_MS);
    req.on('socket', (s) => {
      // 몇 분을 글자 없이 기다리는 동안 중간 장비(방화벽·NAT)가 조용한 연결을 끊지 않게
      s.setKeepAlive(true, 30_000);
      if (!s.connecting) clearTimeout(connect);
      else s.once(url.protocol === 'https:' ? 'secureConnect' : 'connect', () => clearTimeout(connect));
    });
    req.on('error', (err) => { clearTimeout(connect); reject(signal?.aborted ? signal.reason : failed(err)); });
    req.on('response', (res) => {
      clearTimeout(connect);
      // 본문을 읽기 전에 끊겨도 듣는 쪽 없는 error 로 엔진이 죽지 않게 (읽는 쪽에는 bodyOf 가 알린다)
      res.on('error', () => undefined);
      onData?.();
      const status = res.statusCode ?? 0;
      try {
        if (init.redirect === 'error' && status >= 300 && status < 400 && res.headers.location) throw new Error('넘겨주기(redirect) 거절');
        const out = new Headers();
        for (let i = 0; i + 1 < res.rawHeaders.length; i += 2) out.append(res.rawHeaders[i], res.rawHeaders[i + 1]);
        if (NO_BODY.has(status)) res.resume();
        resolve(new Response(NO_BODY.has(status) ? null : streamOf(res, signal, onData), { status, headers: out }));
      } catch (err) {
        req.destroy();
        reject(failed(err));
      }
    });
    req.end(init.body as string | undefined);
  });
}
