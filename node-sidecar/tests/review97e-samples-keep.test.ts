/** 97차 5회: 예제 판(samples/index.json version)이 바뀌면 앱 데이터의 예제 폴더를 통째로 다시 복사해, 사용자가 고쳐 저장한 예제가
 *  백업 없이 새 예제로 덮였다. 앱이 복사해 둔 판이 아닌 예제는 백업한 뒤 바꾼다 */

import { describe, it, expect, beforeAll } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { call, sample, setupEnv } from './doc-helpers.js';

let env: ReturnType<typeof setupEnv>;
let dst: string;
beforeAll(async () => {
  env = setupEnv();
  dst = (await call<{ dir: string }>('samples_list')).dir;
});
const NAME = '2-결재전점검_연습.hwpx';
const OTHER = '3-민원서류_정보공개 청구서.hwpx';
/** 앱이 복사해 둔 예제가 옛 판인 것처럼 */
const older = () => writeFileSync(join(dst, 'index.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(dst, 'index.json'), 'utf-8')), version: 0 }));
const marks = () => join(env.data, 'samples-written.json');

describe('예제 판이 바뀔 때', () => {
  it('사용자가 고친 예제는 .bak 으로 남기고 새 예제로 바꾼다. 손대지 않은 예제에는 백업이 없다', async () => {
    writeFileSync(join(dst, NAME), '사용자가 고쳐 저장한 예제');
    older();
    const r = await call<{ scenarios: Array<{ files: string[] }> }>('samples_list');
    expect(readFileSync(join(dst, NAME)).equals(readFileSync(sample(NAME)))).toBe(true);
    expect(readFileSync(join(dst, `${NAME}.bak`), 'utf-8')).toBe('사용자가 고쳐 저장한 예제');
    expect(readdirSync(dst).filter((n) => n.endsWith('.bak'))).toEqual([`${NAME}.bak`]);
    expect(r.scenarios.flatMap((s) => s.files)).toContain(join(dst, NAME));
    expect(JSON.parse(readFileSync(join(dst, 'index.json'), 'utf-8')).version).toBe(JSON.parse(readFileSync(sample('index.json'), 'utf-8')).version);
  });

  it('앱이 복사해 둔 그대로인 옛 예제는 백업 없이 새 예제로 바꾼다', async () => {
    writeFileSync(join(dst, OTHER), '옛 판 예제 그대로');
    const m = JSON.parse(readFileSync(marks(), 'utf-8')) as Record<string, string>;
    m[OTHER] = createHash('sha256').update('옛 판 예제 그대로').digest('hex');
    writeFileSync(marks(), JSON.stringify(m));
    older();
    await call('samples_list');
    expect(readFileSync(join(dst, OTHER)).equals(readFileSync(sample(OTHER)))).toBe(true);
    expect(existsSync(join(dst, `${OTHER}.bak`))).toBe(false);
  });

  it('복사 기록이 없는 옛 판의 예제 폴더는 새 예제와 다른 파일을 모르는 판으로 보아 백업한다', async () => {
    rmSync(marks(), { force: true });
    writeFileSync(join(dst, OTHER), '기록 없는 판');
    older();
    // 홈과 대화 화면이 함께 불러도 백업은 하나
    await Promise.all([call('samples_list'), call('samples_list')]);
    expect(readdirSync(dst).filter((n) => n.startsWith(OTHER) && n.endsWith('.bak'))).toEqual([`${OTHER}.bak`]);
    expect(readFileSync(join(dst, `${OTHER}.bak`), 'utf-8')).toBe('기록 없는 판');
    expect(readFileSync(join(dst, OTHER)).equals(readFileSync(sample(OTHER)))).toBe(true);
  });
});
