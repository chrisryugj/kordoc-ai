/** JSON-RPC notification 발송 (progress·AI 토큰 스트림)
 *
 * 요청 id 는 라우터가 AsyncLocalStorage 에 실어 두므로 핸들러가 넘기지 않아도 된다.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import type { JsonRpcNotification } from '../rpc/protocol.js';
import type { ProgressData } from '../types/index.js';
import { logger } from './logger.js';

/** id = JSON-RPC id(Rust 가 매김), stream = 프론트가 params.__stream 으로 붙인 호출 표지, key = 라우터가 그 요청을 찾는 열쇠(id 없는 요청은 따로 매긴다) */
export const requestContext = new AsyncLocalStorage<{ id: number | string | null; stream?: string; key?: number | string }>();

/** MCP 로 뜬 엔진은 stdout 이 MCP 통신 전용이라 앱 알림(진행률·AI 토큰)을 내지 않는다 */
let muted = false;
export function muteNotifications(): void { muted = true; }

export function sendNotification(method: string, params: Record<string, unknown>): void {
  if (muted) return;
  const notification: JsonRpcNotification = { jsonrpc: '2.0', method, params };
  // 짝 없는 서로게이트는 U+FFFD 로 (main.ts writeResponse 와 같은 이유)
  let line: string;
  try {
    line = JSON.stringify(notification, (_k, v: unknown) => (typeof v === 'string' ? (v as string & { toWellFormed(): string }).toWellFormed() : v));
  } catch (err) {
    // JSON 으로 못 바꾸는 알림은 그것만 버린다: 던지면 알림을 낸 일(파일을 다 만든 일괄 작업)이 영어 오류로 실패했다
    logger.warn(`[notify] ${method} 알림을 JSON 으로 바꾸지 못해 보내지 않음: ${err}`);
    return;
  }
  process.stdout.write(line + '\n');
}

function currentId(explicit?: number | string): number | string | null | undefined {
  return explicit ?? requestContext.getStore()?.id;
}

/** 일괄 작업 안의 바깥 단계(파일 i/N). 이 범위 안에서 나오는 안쪽 진행(쪽 1/3)은 바깥 수를 그대로 두고 글만 덧붙인다:
 *  둘이 같은 요청으로 섞여 진행 막대가 1/2 → 1/3쪽 → 2/2 로 왔다 갔다 했다 */
export const progressScope = new AsyncLocalStorage<ProgressData>();

/** 진행을 받아 갈 곳: MCP 엔진은 앱 알림을 끈 채, 바깥 AI 가 진행 알림(progressToken)을 달라고 한 도구 호출의 진행을
 *  그 호출의 notifications/progress 로 보낸다 (라우터가 요청마다 requestContext 를 새로 걸어도 이것은 그대로 따라간다) */
export const progressSink = new AsyncLocalStorage<(data: ProgressData) => void>();

/** progress notification: request_id 로 동시 요청 구분 */
export function sendProgress(data: ProgressData, requestId?: number | string): void {
  const outer = data.item ? undefined : progressScope.getStore();
  if (outer && outer !== data) data = { ...outer, message: `${outer.message} · ${data.message}` };
  progressSink.getStore()?.(data);
  const id = currentId(requestId);
  const stream = requestContext.getStore()?.stream;
  sendNotification('progress', {
    current: data.current,
    total: data.total,
    message: data.message,
    ...(data.item && { item: data.item }),
    ...(id != null && { request_id: id }),
    ...(stream && { stream }),
  });
}

/** AI 응답 토큰 조각 — 프론트가 실시간으로 이어 붙임 */
export function sendToken(text: string): void {
  const id = currentId();
  const stream = requestContext.getStore()?.stream;
  sendNotification('ai_token', { text, ...(id != null && { request_id: id }), ...(stream && { stream }) });
}

/** 지금까지 받은 토큰 글을 통째로 이 글로 바꿔 두게 한다: AI 초안이 다듬은 첫 초안을 2단계(고쳐 쓰기) 전에 보낸다.
 *  2단계에서 멈추면 결과가 오지 않아 화면에 다듬기 전 글(가림 ● 그대로·인사말·깨지는 날짜 줄)이 남았다 */
export function sendReplace(text: string): void {
  const id = currentId();
  const stream = requestContext.getStore()?.stream;
  sendNotification('ai_replace', { text, ...(id != null && { request_id: id }), ...(stream && { stream }) });
}
