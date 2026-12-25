import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** 걸린 시간을 정한 값과 견주는 줄은 budget() 을 거친다: CI 실행기는 때마다 빠르기가 달라, 적은 값 그대로 보면 고친 것 없이 실패한다 */
const TIMED = /expect\((?:await )?(?:(?:Date|performance)\.now\(\) - |cpuMs\(|elapsed\(|(?:ms|took)\b)/;

it('걸린 시간의 상한은 모두 budget() 으로 적는다', () => {
  const bare: string[] = [];
  for (const name of readdirSync(import.meta.dirname)) {
    if (!name.endsWith('.test.ts') || name === 'time-limits.test.ts') continue;
    readFileSync(join(import.meta.dirname, name), 'utf8').split('\n').forEach((line, i) => {
      const limit = /\.toBeLessThan(?:OrEqual)?\((.*)$/.exec(line);
      if (limit && TIMED.test(line.slice(0, limit.index)) && !limit[1].includes('budget(')) bare.push(`${name}:${i + 1} ${line.trim()}`);
    });
  }
  expect(bare).toEqual([]);
});
