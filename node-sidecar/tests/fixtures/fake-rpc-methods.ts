/** 실제 엔진(src/main.ts)에 시험용 가짜 메서드를 끼운다: `node --import tsx --import <이 파일> src/main.ts`.
 *  엔진 코드(요청 읽기·라우터·응답 쓰기)는 그대로 돌고, 처리기만 가짜다 */

import { RpcRouter } from '../../src/rpc/router.js';
import { sendProgress } from '../../src/infra/progress.js';
import type { RpcHandler } from '../../src/rpc/protocol.js';

const FAKES: Record<string, RpcHandler> = {
  // JSON 으로 못 바꾸는 결과: 큰 정수, 자기를 품은 객체, V8 글 길이 한도(약 512MB)를 넘는 결과가 내는 오류
  __bigint: () => ({ size: 12n }),
  __circular: () => { const doc: Record<string, unknown> = { name: '보고' }; doc.self = doc; return doc; },
  __too_long: () => ({ toJSON() { throw new RangeError('Invalid string length'); } }),
  // 문서 글(칸 이름)이 열쇠인 답: 문서에 든 반쪽 글자(짝 없는 서로게이트)가 열쇠와 값에 그대로 실린다
  __half_key: () => ({ values: { ['성명 \u{20000}'.slice(0, 4)]: '홍길동', '직위 😀': '주무관 \u{20000}'.slice(0, 5) }, rows: [{ ['\u{20000}'.slice(1)]: 1 }] }),
  // 진행 알림에 JSON 으로 못 바꾸는 값이 들었다. 일은 끝까지 한다
  __progress_bigint: () => { sendProgress({ current: 1n as unknown as number, total: 2, message: '1/2' }); return { done: true }; },
  // 의존 패키지가 console 로 쓰는 글 (내장 AI 의 info·debug 로그가 console.info·console.debug 다)
  __console: () => { console.log('[lib] loaded'); console.info('{"jsonrpc":"2.0","id":1,"result":"남의 답"}'); console.debug('[lib] debug'); return { ok: true }; },
};

const dispatch = RpcRouter.prototype.dispatch;
RpcRouter.prototype.dispatch = function (this: RpcRouter, ...args: Parameters<typeof dispatch>) {
  for (const [name, fn] of Object.entries(FAKES)) this.register(name, fn);
  return dispatch.apply(this, args);
};
