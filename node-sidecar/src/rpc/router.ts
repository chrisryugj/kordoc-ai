/** RPC 메서드 라우팅 + 화이트리���트 + cancel 관리 + 동시성 제한 */

import { RPC_ERRORS, type RpcHandler } from './protocol.js';
import { logger } from '../infra/logger.js';
import { requestContext } from '../infra/progress.js';
import { recordUsage } from '../infra/usage.js';

/** 무거운 메서드 — 등록할 때 { heavy: true } 로 표시한다 (파싱·AI 를 동반해 동시 실행 상한을 거침) */
const HEAVY_METHODS = new Set<string>();

/** 차선별 동시 실행 상한 — AI 답변이 길게 돌아도 문서 처리가 막히지 않게 차선을 나눈다 */
const LANES = { doc: 2, ai: 2 } as const;
type Lane = keyof typeof LANES;
const laneOf = (method: string): Lane => (method.startsWith('ai_') || method === 'llm_download' ? 'ai' : 'doc');
/** 차선마다 대기 상한 — 넘으면 즉시 오류 */
const MAX_QUEUE_SIZE = 10;

export class RpcRouter {
  private methods = new Map<string, RpcHandler>();
  /** 활성 요청의 AbortController (cancel용) */
  private active = new Map<number | string, AbortController>();
  /** 돌고 있는 요청을 밖에서 오류로 끝내는 길 (failRequest) */
  private failers = new Map<number | string, (err: Error) => void>();
  /** 프론트 호출 표지(__stream) → AbortController — 프론트는 Rust 가 매긴 id 를 모르므로 이걸로 취소 */
  private streams = new Map<string, AbortController>();
  /** 돌고 있는 호출이 없을 때 온 취소의 표지 → 받은 시각 */
  private cancelledEarly = new Map<string, number>();
  /** id 없는 요청에 고유 키 부�� */
  private nextAnonymousId = 0;
  /** 차선별 동시 실행 세마포어 */
  private running: Record<Lane, number> = { doc: 0, ai: 0 };
  private queues: Record<Lane, Array<() => void>> = { doc: [], ai: [] };

  /** 메서드 등록 — heavy: 파싱·AI 를 동반해 동시 실행 상한(세마포어)을 거칠 메서드 */
  register(name: string, handler: RpcHandler, opts?: { heavy?: boolean }): void {
    this.methods.set(name, handler);
    if (opts?.heavy) HEAVY_METHODS.add(name);
  }

  /** 등록된 메서드 목록 */
  listMethods(): string[] {
    return [...this.methods.keys()];
  }

  /** 세마포어 acquire: 차선별 동시 실행 수 제한 + 큐 크기 제한 + abort 연동 */
  private acquireSlot(lane: Lane, signal?: AbortSignal): Promise<void> {
    if (this.running[lane] < LANES[lane]) {
      this.running[lane]++;
      return Promise.resolve();
    }
    const queue = this.queues[lane];
    if (queue.length >= MAX_QUEUE_SIZE) {
      return Promise.reject(new Error(`처리 대기열이 가득 찼습니다 (최대 ${MAX_QUEUE_SIZE}). 잠시 후 다시 시도하세요.`));
    }
    return new Promise<void>((resolve, reject) => {
      const entry = () => resolve();
      queue.push(entry);
      if (signal) {
        const onAbort = () => {
          const idx = queue.indexOf(entry);
          if (idx !== -1) queue.splice(idx, 1);
          reject(new DOMException('Request cancelled while queued', 'AbortError'));
        };
        if (signal.aborted) { onAbort(); return; }
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }

  /** 세마포어 release — 기다리는 요청에 자리를 그대로 넘긴다 */
  private releaseSlot(lane: Lane): void {
    const next = this.queues[lane].shift();
    if (next) next();
    else this.running[lane]--;
  }

  /** 메서드 디스패치 */
  async dispatch(
    method: string,
    params: Record<string, unknown>,
    id?: number | string | null,
    /** 엔진 안에서 부른 호출(작업 에이전트 도구)이 부른 쪽과 함께 멈추게 */
    parent?: AbortSignal,
  ): Promise<{ result?: unknown; error?: { code: number; message: string } }> {
    // cancel은 특수 처리
    if (method === 'cancel') {
      return this.handleCancel(params);
    }

    const handler = this.methods.get(method);
    if (!handler) {
      return { error: { code: RPC_ERRORS.METHOD_NOT_FOUND, message: `Method not found: ${method}` } };
    }

    // 취소가 호출보다 먼저 왔다 (Rust 는 호출을 로그 기록 뒤에 쓰고 취소는 바로 쓴다): 돌리지 않는다.
    // 돌리면 아무도 기다리지 않는 작업이 끝까지 돌며 파일을 쓴다
    const early = typeof params.__stream === 'string' ? params.__stream : undefined;
    if (early && this.cancelledEarly.delete(early)) {
      return { error: { code: RPC_ERRORS.INTERNAL_ERROR, message: 'Request cancelled' } };
    }

    const ac = new AbortController();
    if (parent) {
      if (parent.aborted) ac.abort();
      else parent.addEventListener('abort', () => ac.abort(), { once: true });
    }
    const reqId = id ?? `__anon_${this.nextAnonymousId++}__`;
    this.active.set(reqId, ac);
    const stream = typeof params.__stream === 'string' ? params.__stream : undefined;
    if (stream) this.streams.set(stream, ac);
    delete params.__stream;

    // 작성실 실시간 미리보기는 대기열을 건너뛴다 (입력할 때마다 부른다)
    const isHeavy = HEAVY_METHODS.has(method) && !(method === 'generate_hwpx' && params.preview_only === true);
    const lane = laneOf(method);
    let acquired = false;

    try {
      // 대기열이 찼거나 기다리다 취소돼도 응답은 나가야 한다 (try 밖이면 응답 없이 끝나 앱이 시간 초과까지 기다렸다)
      if (isHeavy) { await this.acquireSlot(lane, ac.signal); acquired = true; }
      // 처리기와 "밖에서 끝냄"을 겨룬다: 처리 안 된 Promise 거절에 기대던 처리기는 끝나지 않아 응답이 나가지 않았다
      const lost = new Promise<never>((_, reject) => { this.failers.set(reqId, reject); });
      lost.catch(() => undefined);
      const result = await Promise.race([requestContext.run({ id: id ?? null, stream, key: reqId }, () => handler(params, ac.signal)), lost]);
      try { recordUsage(method, params, result); } catch { /* 집계 실패가 작업 결과를 막지 않는다 */ }
      return { result };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return { error: { code: RPC_ERRORS.INTERNAL_ERROR, message: 'Request cancelled' } };
      }
      const message = err instanceof Error ? err.message : String(err);
      logger.error(`[rpc] ${method} error: ${message}`);
      return { error: { code: RPC_ERRORS.INTERNAL_ERROR, message } };
    } finally {
      this.active.delete(reqId);
      this.failers.delete(reqId);
      if (stream) this.streams.delete(stream);
      if (acquired) this.releaseSlot(lane);
    }
  }

  /** 돌고 있는 요청을 오류로 끝내고 그 일을 멈춘다 (key: requestContext 의 key). 이미 끝난 요청이면 false */
  failRequest(key: number | string, err: Error): boolean {
    const fail = this.failers.get(key);
    if (!fail) return false;
    fail(err);
    this.active.get(key)?.abort();
    return true;
  }

  /** 엔진을 끌 때: 돌고 있는(대기 중 포함) 요청을 모두 멈춘다 */
  abortAll(): number {
    for (const ac of this.active.values()) ac.abort();
    return this.active.size;
  }

  /** 돌고 있는 요청이 모두 끝날 때까지 (ms 를 넘기면 그만 기다린다). 멈춘 요청이 반쯤 만든 결과·작업 사본을 치울 틈 */
  async settled(ms: number): Promise<void> {
    const end = Date.now() + ms;
    while (this.active.size && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
  }

  /** 활성 요청 취소 */
  private handleCancel(params: Record<string, unknown>): { result: unknown } {
    if (typeof params.stream === 'string') {
      const ac = this.streams.get(params.stream);
      ac?.abort();
      if (!ac) {
        // 아직 안 온 호출의 취소일 수 있다: 잠깐 기억해 그 호출이 오면 돌리지 않는다 (1분 지난 것은 버린다)
        const now = Date.now();
        for (const [s, at] of this.cancelledEarly) if (now - at > 60_000) this.cancelledEarly.delete(s);
        this.cancelledEarly.set(params.stream, now);
      }
      return { result: { cancelled: ac ? params.stream : null } };
    }
    const targetId = params.id;
    if (targetId != null) {
      const ac = this.active.get(targetId as string | number);
      if (ac) {
        ac.abort();
        logger.info(`[rpc] cancelled request ${targetId}`);
        return { result: { cancelled: targetId } };
      }
      return { result: { cancelled: null, message: 'No active request with that id' } };
    }
    // id 없으면 전체 취소
    let count = 0;
    for (const [, ac] of this.active) {
      ac.abort();
      count++;
    }
    logger.info(`[rpc] cancelled all ${count} active requests`);
    return { result: { cancelled_all: count } };
  }
}
