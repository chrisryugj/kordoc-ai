import { it, expect, vi } from 'vitest';
import { progressScope, sendProgress } from '../src/infra/progress.js';

it('일괄 작업의 파일 단계 안에서 나온 쪽 진행은 파일 수를 그대로 두고 글만 덧붙인다 (진행 막대가 왔다 갔다 하던 것)', () => {
  const out: Array<{ current: number; total: number; message: string }> = [];
  const spy = vi.spyOn(process.stdout, 'write').mockImplementation((s: string | Uint8Array) => {
    const n = JSON.parse(String(s));
    if (n.method === 'progress') out.push(n.params);
    return true;
  });
  try {
    const step = { current: 1, total: 2, message: '1/2 가리는 중' };
    progressScope.run(step, () => {
      sendProgress(step);
      sendProgress({ current: 2, total: 3, message: '2/3쪽 가리는 중' });
    });
    sendProgress({ ...step, item: { path: 'a.pdf', ok: true } });
    sendProgress({ current: 5, total: 9, message: '범위 밖' });
  } finally {
    spy.mockRestore();
  }
  expect(out.map((p) => [p.current, p.total, p.message])).toEqual([
    [1, 2, '1/2 가리는 중'],
    [1, 2, '1/2 가리는 중 · 2/3쪽 가리는 중'],
    [1, 2, '1/2 가리는 중'],
    [5, 9, '범위 밖'],
  ]);
});
