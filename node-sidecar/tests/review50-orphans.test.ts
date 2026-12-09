/** 50차 리뷰 L1: 멈춘 엔진을 SIGKILL 로 다시 켜면(manager.rs kill_child) 엔진이 띄운 자식(kordoc CLI·구독 프로그램, 맥은 detached)이
 *  고아로 남아 일을 끝까지 했다. 엔진이 자식 pid 를 앱 데이터 장부에 적고, 새 엔진이 켤 때 명령 줄을 확인한 뒤 끈다 */

import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';
import { afterAll, describe, expect, it } from 'vitest';
import { tempDir } from './tmp-dirs.js';

const SRC = join(__dirname, '..', 'src');
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const spawned: ChildProcess[] = [];
afterAll(() => { for (const c of spawned) try { process.kill(-c.pid!, 'SIGKILL'); } catch { try { c.kill('SIGKILL'); } catch { /* 이미 끝남 */ } } });

const base = tempDir('kordoc-r50-orphan-');
const data = join(base, 'appdata');
mkdirSync(data, { recursive: true });
process.env.KORDOC_AI_DATA_DIR = data;
const ledgerOf = (pid: number) => join(data, 'engine-children', `${pid}.json`);

/** 오래 잠자는 프로세스 (그룹째 끌 수 있게 detached) */
function sleeper(tag: string): ChildProcess {
  const c = spawn(process.execPath, ['-e', `/*${tag}*/ setTimeout(() => {}, 20000)`], { detached: true, stdio: 'ignore' });
  spawned.push(c);
  return c;
}

describe.skipIf(process.platform === 'win32')('L1 엔진 다시 켜기 뒤 고아 자식', () => {
  it('SIGKILL 로 끝난 엔진이 띄운 자식을 새 엔진이 켤 때 끄고, 결과 파일을 쓰지 못하게 한다', async () => {
    // 엔진이 띄우는 오래 걸리는 일 (구독 프로그램 자리): 2초 뒤 결과 파일을 쓴다
    const work = join(base, 'fake-work.mjs');
    const marker = join(base, 'orphan-wrote.txt');
    writeFileSync(work, `import { writeFileSync } from 'node:fs';\nsetTimeout(() => writeFileSync(process.argv[2], '고아가 끝까지 돌아 결과를 썼다'), 2000);\n`);
    // 엔진 꼴: 장부를 켜고(main.ts) 구독 프로그램 띄우기(runProgram)로 그 일을 띄운 뒤 주 스레드가 멈춘다(멈춤 감시가 다시 켜는 경우)
    const entry = join(base, 'engine-like.ts');
    writeFileSync(entry, [
      `import { enableChildLedger } from ${JSON.stringify(join(SRC, 'infra', 'child-ledger.ts'))};`,
      `import { runProgram } from ${JSON.stringify(join(SRC, 'infra', 'llm', 'subscription', 'program.ts'))};`,
      'enableChildLedger();',
      `const program = { provider: 'claude-code', command: process.execPath, lead: [${JSON.stringify(work)}], entry: ${JSON.stringify(work)} };`,
      `void runProgram(program, [${JSON.stringify(marker)}], { signal: new AbortController().signal, idleMs: 600000 }).catch(() => {});`,
      `setTimeout(() => { process.stdout.write('ready\\n'); setTimeout(() => { for (;;) {} }, 50); }, 100);`,
    ].join('\n'));
    const bundle = join(base, 'engine-like.mjs');
    await build({
      entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile: bundle, logLevel: 'silent',
      banner: { js: `import { createRequire as __r } from 'node:module'; const require = __r(import.meta.url);` },
    });
    const engine = spawn(process.execPath, [bundle], { stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, KORDOC_AI_DATA_DIR: data } });
    spawned.push(engine);
    await once(engine.stdout!, 'data');
    const ledger = JSON.parse(readFileSync(ledgerOf(engine.pid!), 'utf-8')) as { children: Array<{ pid: number; mark: string }> };
    expect(ledger.children.map((c) => c.mark)).toEqual([work]);
    const kid = ledger.children[0].pid;
    engine.kill('SIGKILL'); // manager.rs kill_child 와 같은 끄기
    await once(engine, 'exit');
    await sleep(200);
    expect(alive(kid), '엔진을 끄면 자식도 끝나야 하는데 이미 끝났다 (시험 전제가 틀림)').toBe(true);

    // 새 엔진이 켤 때 (main.ts)
    const { sweepOrphanChildren } = await import('../src/infra/child-ledger.js');
    expect(await sweepOrphanChildren()).toBe(1);
    for (let i = 0; i < 40 && alive(kid); i++) await sleep(50);
    expect(alive(kid), '엔진을 다시 켜도 자식이 고아로 남았다').toBe(false);
    expect(existsSync(ledgerOf(engine.pid!))).toBe(false);
    await sleep(2300);
    expect(existsSync(marker), '고아 자식이 끝까지 돌아 결과 파일을 썼다').toBe(false);
  }, 20_000);

  it('pid 가 다른 프로세스에 다시 쓰였으면(명령 줄에 표지가 없거나, 표지가 같아도 부모가 살아 있으면) 끄지 않고, 주인 엔진이 살아 있는 장부는 건드리지 않는다', async () => {
    const { sweepOrphanChildren } = await import('../src/infra/child-ledger.js');
    mkdirSync(join(data, 'engine-children'), { recursive: true });
    // 주인이 이미 끝난 장부: 적힌 pid 를 지금은 다른 프로세스가 쓴다
    const gone = spawn(process.execPath, ['-e', '0']);
    await once(gone, 'exit');
    const other = sleeper('다른 프로그램');
    // 같은 프로그램(같은 경로)을 살아 있는 다른 프로세스가 띄웠다 (살아 있는 MCP 엔진이 띄운 kordoc CLI 같은 경우)
    const same = sleeper('/kordoc/dist/cli.js');
    writeFileSync(ledgerOf(gone.pid!), JSON.stringify({ owner: { pid: gone.pid, mark: '/엔진/bundle.mjs' }, children: [{ pid: other.pid, mark: '/kordoc/dist/cli.js' }, { pid: same.pid, mark: '/kordoc/dist/cli.js' }] }));
    // 주인이 살아 있는 장부 (바깥 AI 프로그램이 띄운 MCP 엔진)
    const mcp = sleeper('MCP 엔진');
    const busy = sleeper('MCP 엔진의 자식');
    writeFileSync(ledgerOf(mcp.pid!), JSON.stringify({ owner: { pid: mcp.pid, mark: 'MCP 엔진' }, children: [{ pid: busy.pid, mark: 'MCP 엔진의 자식' }] }));
    await sleep(100);
    expect(await sweepOrphanChildren()).toBe(0);
    expect(alive(other.pid!)).toBe(true);
    expect(alive(same.pid!), '표지가 같다고 부모가 살아 있는 프로세스를 껐다').toBe(true);
    expect(alive(busy.pid!)).toBe(true);
    expect(existsSync(ledgerOf(gone.pid!))).toBe(false); // 끝난 엔진의 장부는 치운다
    expect(existsSync(ledgerOf(mcp.pid!))).toBe(true);
  });
});
