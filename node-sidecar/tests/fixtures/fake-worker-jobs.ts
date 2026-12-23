/** 실제 엔진(src/main.ts)에 시험용 작업자 잡을 끼운다: `node --import tsx --import <이 파일> src/main.ts`.
 *  작업자 스레드도 같은 --import 를 물려받아 잡이 양쪽에 등록된다. 엔진의 runJob·작업자 입구는 그대로 돈다 */

import { threadId } from 'node:worker_threads';
import { RpcRouter } from '../../src/rpc/router.js';
import { registerJob, runJob } from '../../src/infra/worker.js';
import type { RpcHandler } from '../../src/rpc/protocol.js';

// 정상으로 끝나는 일: 어느 스레드에서 돌았는지 돌려준다
registerJob('__ok', async (d: { n: number }) => ({ n: d.n, thread: threadId }));
// 처리 안 된 예외: 라이브러리의 타이머·이벤트 콜백에서 던진 오류는 잡의 Promise 가 잡지 못한다
registerJob('__late_throw', () => new Promise(() => { setTimeout(() => { (undefined as unknown as { pages: number }).pages.toFixed(); }, 20); }));
// 처리 안 된 Promise 거절: 안쪽 일이 실패했는데 잡의 Promise 는 끝나지 않는다
registerJob('__late_reject', () => new Promise(() => { setTimeout(() => { void Promise.reject(new Error('inner step failed: boom')); }, 20); }));
// 늦게 처리하는 거절은 실패가 아니다
registerJob('__late_handled', async () => {
  const p = Promise.reject(new Error('handled later'));
  await new Promise((r) => setTimeout(r, 300));
  await p.catch(() => undefined);
  await new Promise((r) => setTimeout(r, 3500));
  return { ok: true };
});
// 강제 종료: 네이티브 모듈이 작업자를 끝냈다
registerJob('__exit', () => new Promise(() => { setTimeout(() => process.exit(3), 20); }));
// 끝나지 않는 일 (멈춤 신호로 끝낸다)
registerJob('__hang', () => new Promise(() => { setInterval(() => {}, 1000); }));

const FAKES: Record<string, RpcHandler> = {
  __job: (p, signal) => runJob(String((p as { kind: string }).kind), p, { signal }).result,
};

const dispatch = RpcRouter.prototype.dispatch;
RpcRouter.prototype.dispatch = function (this: RpcRouter, ...args: Parameters<typeof dispatch>) {
  for (const [name, fn] of Object.entries(FAKES)) this.register(name, fn);
  return dispatch.apply(this, args);
};
