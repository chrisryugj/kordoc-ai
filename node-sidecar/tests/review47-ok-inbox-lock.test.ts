import { it, vi, expect } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { r47Env, SRC } from './review47-env';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<any>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

it('R47-OK1 두 엔진(모듈 둘)이 같은 inbox.json 을 동시에 고쳐도 메모·상태가 하나도 사라지지 않는다 (통과해야 정상)', async () => {
  const env = r47Env('lock');
  const A = await import(`${SRC}/core/inbox/index.ts`);
  const paths: string[] = [];
  for (let i = 0; i < 20; i++) {
    const p = join(env.work, `공문${i}.txt`);
    writeFileSync(p, ['가온도', '수신 가온시장', '제목 시험 공문 ' + i, `1. 자료를 11. ${i + 1}.까지 제출하여 주시기 바랍니다.`, '가온도지사', `시행 총무과-${100 + i} (2026. 10. 2.)`].join('\n\n'));
    paths.push(p);
  }
  await A.inboxAdd(paths);
  vi.resetModules();
  const B = await import(`${SRC}/core/inbox/index.ts?b=1`);
  expect(B).not.toBe(A);
  const ids = paths.map((p) => A.inboxId(p));
  await Promise.all(ids.flatMap((id: string, i: number) => [
    (i % 2 ? A : B).inboxUpdate({ id, note: `메모 ${i}` }),
    (i % 2 ? B : A).inboxUpdate({ id, status: 'done' }),
  ]));
  const { items } = await A.inboxList();
  const bad = items.filter((x: any) => x.note !== `메모 ${ids.indexOf(x.id)}` || x.status !== 'done');
  process.stderr.write(`bad ${bad.length}\n`);
  expect(bad).toEqual([]);
}, 120_000);
