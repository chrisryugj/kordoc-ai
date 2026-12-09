/** 51차 리뷰: 효과 집계. MCP-10 앱 엔진·MCP 엔진이 거의 같이 저장하면 한쪽 건수가 사라짐(잠금), USAGE-1 문서 수합(collect_gather)이 안 셈
 *  한 프로세스에 usage 모듈을 두 벌(엔진 A·B) 띄운다 */

import { describe, it, expect, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { call, sample, setupEnv } from './doc-helpers.js';
import { tempDir } from './tmp-dirs.js';

// 예전 저장은 파일을 읽은 뒤 await 로 임시 파일을 썼다: 엔진 A 의 그 쓰기를 붙잡아 사이에 엔진 B 가 저장하게 한다
// (지금 저장은 잠금 안에서 동기로 한 번에 끝나 이 길을 타지 않는다)
const gate = vi.hoisted(() => { let open!: () => void; const wait = new Promise<void>((r) => { open = r; }); return { hold: true, wait, open: () => open() }; });
vi.mock('node:fs/promises', async (orig) => {
  const real = await orig<typeof import('node:fs/promises')>();
  return {
    ...real,
    default: real,
    writeFile: async (...a: Parameters<typeof real.writeFile>) => {
      if (gate.hold && String(a[0]).includes('usage.json') && String(a[0]).endsWith('.tmp')) { gate.hold = false; await gate.wait; }
      return real.writeFile(...a);
    },
  };
});

const fresh = async () => { vi.resetModules(); return import('../src/infra/usage.js'); };
const draft = (data: string) => Object.values(JSON.parse(readFileSync(join(data, 'usage.json'), 'utf-8')).months as Record<string, Record<string, number>>)[0]?.draft;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('MCP-10 두 엔진이 같은 usage.json 에 저장', () => {
  it('A 의 미뤄 둔 저장과 B 의 꺼질 때 저장이 겹쳐도 건수가 더해진다 (6건이 1건이 되었다)', async () => {
    const data = tempDir('kordoc-r51-usage-');
    process.env.KORDOC_AI_DATA_DIR = data;
    const A = await fresh();
    const B = await fresh();
    A.recordUsage('generate_hwpx', {}, {});
    await sleep(2300); // A 의 2초 뒤 저장
    for (let i = 0; i < 5; i++) B.recordUsage('generate_hwpx', {}, {});
    B.flushUsage(); // MCP 엔진이 꺼지며 저장
    gate.open();
    await sleep(300);
    expect(draft(data)).toBe(6);
  }, 20_000);

  it('다른 엔진이 잠금을 쥐고 있으면 미뤄 둔 저장은 기다렸다가 쓰고, 죽은 엔진의 오래된 잠금은 치운다', async () => {
    const data = tempDir('kordoc-r51-usage-');
    process.env.KORDOC_AI_DATA_DIR = data;
    mkdirSync(data, { recursive: true });
    const lock = join(data, 'usage.json.lock');
    writeFileSync(lock, '999999:다른엔진');
    const A = await fresh();
    A.recordUsage('generate_hwpx', {}, {});
    await sleep(2400);
    expect(existsSync(join(data, 'usage.json')), '남이 쥔 잠금을 무시하고 썼다').toBe(false);
    unlinkSync(lock);
    await sleep(500);
    expect(draft(data)).toBe(1);
    expect(existsSync(lock)).toBe(false);
    // 오래된 잠금 (죽은 엔진): 치우고 쓴다
    writeFileSync(lock, '999999:죽은엔진');
    const old = new Date(Date.now() - 60_000);
    utimesSync(lock, old, old);
    A.recordUsage('generate_hwpx', {}, {});
    A.flushUsage();
    expect(draft(data)).toBe(2);
    expect(existsSync(lock)).toBe(false);
  }, 20_000);

  it('꺼지는 길(flushUsage)은 잠금이 안 풀려도 잠깐 기다린 뒤 쓴다 (안 쓰면 그 건수가 사라진다), 남의 잠금은 지우지 않는다', async () => {
    const data = tempDir('kordoc-r51-usage-');
    process.env.KORDOC_AI_DATA_DIR = data;
    mkdirSync(data, { recursive: true });
    const lock = join(data, 'usage.json.lock');
    writeFileSync(lock, '999999:다른엔진');
    const A = await fresh();
    A.recordUsage('generate_hwpx', {}, {});
    A.flushUsage();
    expect(draft(data)).toBe(1);
    expect(readFileSync(lock, 'utf-8')).toBe('999999:다른엔진');
  });
});

describe('USAGE-1 문서 수합', () => {
  it('collect_gather(화면 문서 수합·작업 도구 collect_submissions)가 모은 문서 수를 센다. 앞 수합을 다시 만든 것은 또 세지 않는다', async () => {
    const env = setupEnv();
    const usage = await import('../src/infra/usage.js');
    const scan = await call('scan_paths', { paths: [sample('취합')] });
    const files = scan.files.map((f: { path: string }) => f.path);
    const g = await call('collect_gather', { paths: files });
    expect(g.rows).toBe(5);
    usage.flushUsage();
    const months = () => JSON.parse(readFileSync(join(env.data, 'usage.json'), 'utf-8')).months as Record<string, Record<string, number>>;
    expect(Object.values(months())[0]).toMatchObject({ collect: 5 });
    await call('collect_gather', { paths: files, output_path: g.output_path, overwrite: true });
    usage.flushUsage();
    expect(Object.values(months())[0]).toMatchObject({ collect: 5 });
  }, 60_000);
});
