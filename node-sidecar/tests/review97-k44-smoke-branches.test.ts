/** 번들 스모크(scripts/smoke-bundle.mjs)의 갈래: 가짜 엔진으로 돌려 종료 코드와 알리는 글을 본다 (97차 k44)
 *
 *  스모크는 CI 와 릴리스 빌드가 깨진 엔진을 설치 파일로 넘기지 않게 막는 관문이다. 엔진이 죽으면 같은 번들을 한 번 더 띄워 보는데,
 *  다시 해 보니 통과해도 판정은 실패(종료 코드 1)여야 한다. 셀프테스트를 다 지난 뒤(편집기 서버 확인 중) 죽은 엔진을
 *  "죽을 때 돌던 셀프테스트 단계: llama_binding" 으로 알려, 이미 끝난 단계를 탓하던 것도 본다 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const repo = join(__dirname, '..', '..');
const root = mkdtempSync(join(tmpdir(), 'kd-k44-smoke-'));
const side = join(root, 'node-sidecar');
const temp = join(root, 'tmp');
const log = join(root, 'engines.txt');
const WASM = './studio/assets/rhwp_bg-abc123.wasm';

/** MODE 대로 답하거나 죽는 엔진. 둘째로 띄운 것은 데이터 폴더 이름이 again 으로 끝난다 */
const ENGINE = `
import { createInterface } from 'node:readline';
import { createServer } from 'node:http';
import { appendFileSync } from 'node:fs';
const mode = process.env.FAKE_MODE;
const first = !process.env.KORDOC_AI_DATA_DIR.endsWith('again');
appendFileSync(process.env.FAKE_LOG, process.pid + '\\n');
const say = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
const die = () => { console.error('Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)'); process.exit(7); };
createInterface({ input: process.stdin }).on('line', (line) => {
  const req = JSON.parse(line);
  if (req.id === 1) {
    console.error('[selftest] hwpx_generate_parse');
    console.error('[selftest] ocr_image');
    if (mode === 'die' || (mode === 'die-once' && first)) return die();
    return say(1, { ok: mode !== 'bad-step', steps: [{ name: 'ocr_image', ok: mode !== 'bad-step', ms: 1 }] });
  }
  if (mode === 'editor-die-once' && first) return die();
  const server = createServer((q, r) => {
    if (q.url.endsWith('host.js')) return r.end("const wasm = '${WASM}';");
    r.writeHead(200, q.url.endsWith('.wasm') ? { 'content-type': 'application/wasm' } : {}).end();
  }).listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    if (mode === 'editor-closed') server.close();
    say(2, { host_url: 'http://127.0.0.1:' + port + '/host.html', studio_version: '0' });
  });
});
`;

beforeAll(() => {
  const nodeDir = join(root, 'src-tauri', 'resources', 'node');
  for (const d of [join(side, 'scripts'), join(side, 'dist', 'node_modules'), join(side, 'editor'), join(root, 'scripts'), nodeDir, temp]) mkdirSync(d, { recursive: true });
  copyFileSync(join(repo, 'node-sidecar', 'scripts', 'smoke-bundle.mjs'), join(side, 'scripts', 'smoke-bundle.mjs'));
  copyFileSync(join(repo, 'scripts', 'studio-wasm.mjs'), join(root, 'scripts', 'studio-wasm.mjs'));
  writeFileSync(join(side, 'dist', 'bundle.mjs'), ENGINE);
  // Windows 는 심볼릭 링크에 권한이 필요하다
  if (process.platform === 'win32') copyFileSync(process.execPath, join(nodeDir, 'node.exe'));
  else symlinkSync(process.execPath, join(nodeDir, 'node'));
});
// Windows 는 막 끝난 node.exe 를 잠깐 못 지울 수 있다: 임시 폴더가 남는 것은 시험의 실패가 아니다
afterAll(() => { try { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* 남겨 둔다 */ } });

function smoke(mode: string) {
  writeFileSync(log, '');
  const r = spawnSync(process.execPath, [join(side, 'scripts', 'smoke-bundle.mjs')], {
    encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '', FAKE_MODE: mode, FAKE_LOG: log, TMPDIR: temp, TMP: temp, TEMP: temp },
  });
  return { code: r.status, text: r.stdout + r.stderr, engines: readFileSync(log, 'utf8').trim().split('\n').length };
}

describe('번들 스모크의 판정', () => {
  it('정상이면 한 번 띄우고 종료 코드 0', () => {
    const r = smoke('ok');
    expect(r.text).toContain('엔진 셀프테스트 통과');
    expect(r).toMatchObject({ code: 0, engines: 1 });
    // Windows 는 막 끝낸 엔진의 폴더를 잠깐 못 지울 수 있다(스크립트도 그 실패는 판정에 넣지 않는다)
    if (process.platform !== 'win32') expect(readdirSync(temp)).toEqual([]);
  }, 60_000);

  it('셀프테스트 도중 한 번 죽으면 한 번 더 띄워 보고, 그것이 통과해도 실패로 끝난다', () => {
    const r = smoke('die-once');
    expect(r.text).toContain('죽을 때 돌던 셀프테스트 단계: ocr_image');
    expect(r.text).toContain('다시 해 보니 통과');
    expect(r).toMatchObject({ code: 1, engines: 2 });
    if (process.platform !== 'win32') expect(readdirSync(temp)).toEqual([]);
  }, 60_000);

  it('늘 죽으면 다시 해도 실패했다고 적고, 단계 실패는 다시 띄우지 않는다', () => {
    const r = smoke('die');
    expect(r.text).toContain('다시 해도 실패했습니다');
    expect(r).toMatchObject({ code: 1, engines: 2 });
    expect(smoke('bad-step')).toMatchObject({ code: 1, engines: 1 });
  }, 60_000);

  it('셀프테스트를 다 지난 뒤 편집기 서버를 확인하다 죽으면 셀프테스트 단계를 탓하지 않는다', () => {
    const r = smoke('editor-die-once');
    expect(r.text).toContain('사이드카가 응답 전에 종료됨 (code 7)');
    expect(r.text).toContain('셀프테스트는 모두 통과한 뒤 편집기 서버를 확인하다 죽음');
    expect(r.text).not.toContain('죽을 때 돌던 셀프테스트 단계');
    expect(r).toMatchObject({ code: 1, engines: 2 });
  }, 60_000);

  it('엔진은 살아 있고 편집기 서버만 닫혀 있으면 접속 실패로 알리고 다시 띄우지 않는다', () => {
    const r = smoke('editor-closed');
    expect(r.text).toContain('편집기 서버 접속 실패');
    expect(r).toMatchObject({ code: 1, engines: 1 });
  }, 60_000);
});
