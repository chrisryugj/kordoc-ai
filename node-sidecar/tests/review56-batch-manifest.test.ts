/** 56차 리뷰 L4: 우클릭 메뉴가 넘긴 파일 목록(kordoc-batch-*.json)을 못 읽을 때 오류에 영어(manifest·JSON·JSON.parse 원문)가 섞였다.
 *  화면은 "넘겨받은 파일 목록을 읽지 못했습니다: " 뒤에 이 문장을 붙인다 → 할 일까지 적은 한국어 한 문장 */

import { describe, it, expect, afterAll } from 'vitest';
import { rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RpcRouter } from '../src/rpc/router.js';
import { registerAllMethods } from '../src/rpc/methods/index.js';

const router = new RpcRouter();
registerAllMethods(router);
const made: string[] = [];
afterAll(() => { for (const f of made) rmSync(f, { force: true }); });

/** 임시 폴더에 목록 파일을 쓴다 (이름은 앱이 쓰는 꼴, 숫자는 겹치지 않게) */
function manifest(body: string | Buffer, name = `kordoc-batch-${Date.now()}${made.length}.json`): string {
  const p = join(tmpdir(), name);
  writeFileSync(p, body);
  made.push(p);
  return p;
}
async function errorOf(path: string): Promise<string> {
  const r = await router.dispatch('read_batch_manifest', { path });
  expect(r.result).toBeUndefined();
  return r.error?.message ?? '';
}
/** 영어 낱말(파일 이름 괄호는 뺌)이 없고, 할 일(다시 …)이 있다 */
function korean(msg: string) {
  expect(msg.replace(/\([^)]*\.json\)/g, '')).not.toMatch(/[A-Za-z]{3,}/);
  expect(msg).toMatch(/다시/);
}

describe('파일 목록 읽기 오류는 할 일이 든 한국어', () => {
  it('목록이 깨졌을 때(JSON 이 아님) 영어 파싱 오류를 보이지 않는다', async () => {
    korean(await errorOf(manifest('{"action": "convert", files: [')));
  });

  it('꼴이 틀린 목록(action·files 없음)', async () => {
    korean(await errorOf(manifest('{"what": 1}')));
  });

  it('너무 큰 목록', async () => {
    korean(await errorOf(manifest(Buffer.alloc(1024 * 1024 + 10, 0x20))));
  });

  it('이름이 앱이 쓰는 꼴이 아닌 파일', async () => {
    korean(await errorOf(manifest('{"action":"x","files":[]}', `random-${Date.now()}.json`)));
  });

  it('임시 폴더 밖의 목록', async () => {
    // 시험 폴더(엔진 폴더)는 임시 폴더 밖이다. 폴더를 보기 전에 거절하므로 파일은 없어도 된다
    korean(await errorOf(join(process.cwd(), 'kordoc-batch-1.json')));
  });
});
