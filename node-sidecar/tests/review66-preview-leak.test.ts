/** 66차: 다른 문서를 보는 동안 큰 문서 X 를 짜다 끊고(A1, 짜는 중) 곧 다시 열었다가(A2, A1 뒤에 줄 섬) 또 끊으면,
 *  A1 이 끝나 작업자에 넣은 X 조판을 놓으라고 보내는 곳이 없어 엔진 표에 없는 조판이 작업자에 남았다(4개·64MB 상한에도 안 셈) */
import v8 from 'node:v8';
import vm from 'node:vm';
import { randomBytes } from 'node:crypto';
import { expect, it, vi } from 'vitest';

v8.setFlagsFromString('--expose_gc');
const gc = vm.runInNewContext('gc') as () => void;

const k = vi.hoisted(() => ({ pending: [] as Array<() => void>, refs: new Map<string, WeakRef<object>>(), started: 0 }));
vi.mock('kordoc', async (orig) => ({
  ...(await orig<typeof import('kordoc')>()),
  layoutDocument: async (buf: Buffer) => {
    k.started++;
    const laid = { scene: { pages: [{ page: 1, width: 595, height: 842 }] }, pageSvg: () => '<svg/>' };
    k.refs.set(buf.subarray(0, 8).toString('hex'), new WeakRef(laid));
    await new Promise<void>((r) => k.pending.push(r));
    return laid;
  },
}));

const { previewClose, previewOpen, previewStats } = await import('../src/core/render/kordoc-preview.js');
const tick = () => new Promise((r) => setTimeout(r, 20));
const releaseNext = async () => { while (!k.pending.length) await tick(); k.pending.shift()!(); await tick(); };

it('짜는 중 끊은 문서를 다시 열고 줄에 선 채 또 끊어도, 끝난 조판을 작업자에서 놓는다', async () => {
  const Y = randomBytes(64);
  const X = randomBytes(64);
  const yOpen = previewOpen({ data_b64: Y.toString('base64') });
  await releaseNext();
  const y = await yOpen;
  // X 를 열다가(A1, 짜는 중) 끊는다
  const ac1 = new AbortController();
  const a1 = previewOpen({ data_b64: X.toString('base64') }, ac1.signal).catch((e: Error) => e.name);
  const before = k.started;
  while (k.started < before + 1) await tick();
  ac1.abort();
  expect(await a1).toBe('AbortError');
  // 곧 다시 열어(A2, A1 뒤에 줄 섬) 또 끊는다
  const ac2 = new AbortController();
  const a2 = previewOpen({ data_b64: X.toString('base64') }, ac2.signal).catch((e: Error) => e.name);
  await tick();
  ac2.abort();
  expect(await a2).toBe('AbortError');
  // A1 조판이 끝난다
  await releaseNext();
  await tick();
  expect(previewStats()).toEqual({ docs: 1, worker: true });
  for (let i = 0; i < 5; i++) { gc(); await tick(); }
  expect(k.refs.get(X.subarray(0, 8).toString('hex'))?.deref()).toBeUndefined();
  previewClose({ id: y.id });
}, 20_000);
