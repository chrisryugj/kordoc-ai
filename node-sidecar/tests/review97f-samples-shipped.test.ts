/** 97차 6회: 예제를 복사한 기록(samples-written.json)이 없는 설치본(기록을 남기지 않던 판에서 올린 PC)은 예제 판이 바뀔 때
 *  새 예제와 내용이 다른 예제마다 `.bak` 을 하나씩 남겼다: 사용자가 손대지 않은 옛 판 예제도 그랬다(예제 폴더에 .bak 이 열 개 넘게 생긴다).
 *  지난 판들이 실어 보낸 예제의 내용 지문(SHIPPED_SAMPLES)과 같으면 앱이 둔 판이라 백업 없이 바꾼다.
 *  백업을 남겼을 때는 samples_list 가 그 경로를 돌려줘 홈이 알린다(예전엔 어디에도 보이지 않았다) */

import { describe, it, expect, beforeAll } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SHIPPED_SAMPLES } from '../src/rpc/methods/samples-shipped.js';
import { call, sample, SAMPLES, setupEnv } from './doc-helpers.js';

const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');
let env: ReturnType<typeof setupEnv>;
let dst: string;
beforeAll(async () => {
  env = setupEnv();
  dst = (await call<{ dir: string }>('samples_list')).dir;
});
const NAME = '2-결재전점검_연습.hwpx';
const OTHER = '3-민원서류_정보공개 청구서.hwpx';
/** 기록을 남기지 않던 옛 판이 복사해 둔 예제 폴더처럼: 판 번호가 다르고 복사 기록이 없다 */
const older = () => {
  writeFileSync(join(dst, 'index.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(dst, 'index.json'), 'utf-8')), version: 0 }));
  rmSync(join(env.data, 'samples-written.json'), { force: true });
};
const baks = () => (readdirSync(dst, { recursive: true }) as string[]).filter((n) => n.endsWith('.bak'));

describe('기록 없는 옛 판의 예제 폴더', () => {
  it('지난 판이 실어 보낸 그대로인 예제는 백업 없이 새 예제로 바꾼다', async () => {
    // 지난 판 예제의 바이트는 저장소에 없어, 그 지문이 목록에 든 것처럼 시험 글의 지문을 더한다
    const old = '지난 판이 실어 보낸 예제 그대로';
    SHIPPED_SAMPLES.add(sha(old));
    try {
      writeFileSync(join(dst, NAME), old);
      older();
      const r = await call<{ backups?: string[] }>('samples_list');
      expect(readFileSync(join(dst, NAME)).equals(readFileSync(sample(NAME)))).toBe(true);
      expect(baks()).toEqual([]);
      expect(r.backups).toBeUndefined();
    } finally {
      SHIPPED_SAMPLES.delete(sha(old));
    }
  });

  it('사용자가 고친 예제는 그대로 백업하고, 남긴 자리를 이번 실행 동안 돌려준다', async () => {
    writeFileSync(join(dst, OTHER), '사용자가 고쳐 저장한 예제');
    older();
    const r = await call<{ backups?: string[] }>('samples_list');
    expect(r.backups).toEqual([join(dst, `${OTHER}.bak`)]);
    expect(readFileSync(join(dst, `${OTHER}.bak`), 'utf-8')).toBe('사용자가 고쳐 저장한 예제');
    // 홈이 아닌 화면이 먼저 불렀어도 홈이 알 수 있게, 뒤 호출에도 실린다
    expect((await call<{ backups?: string[] }>('samples_list')).backups).toEqual([join(dst, `${OTHER}.bak`)]);
  });

  it('지금 싣는 예제의 지문이 모두 목록에 있다 (예제를 바꾸면 새 지문을 더한다)', () => {
    const files = (readdirSync(SAMPLES, { recursive: true }) as string[]).filter((rel) => rel !== 'index.json' && statSync(join(SAMPLES, rel)).isFile());
    expect(files.length).toBeGreaterThan(10);
    expect(files.filter((rel) => !SHIPPED_SAMPLES.has(sha(readFileSync(join(SAMPLES, rel)))))).toEqual([]);
  });
});
