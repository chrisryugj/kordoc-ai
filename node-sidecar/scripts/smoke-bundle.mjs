/**
 * 번들 스모크 — 설치본이 까는 그대로 사이드카를 띄워 엔진 셀프테스트를 통과하는지 본다.
 *
 * 설치본에는 레포의 node_modules 가 없다. dist/(bundle.mjs + 스테이징된 dist/node_modules) 와
 * models/ 만 실린다. 그래서 둘을 레포 바깥 임시 폴더로 옮겨, 동봉할 Node 런타임
 * (src-tauri/resources/node) 으로 띄운다 — 위쪽 node_modules 를 주워 올 수 없는 사용자 PC 조건.
 *
 * 관문: engine_selftest 의 모든 단계(HWPX 왕복·PDF·렌더·이미지 OCR·llama 바인딩) 통과.
 * (v1.5.0 은 ping 만 봐서, 엔진은 뜨는데 기능이 죽는 번들을 못 걸렀다)
 *
 * 사용: node scripts/smoke-bundle.mjs   (node-sidecar 에서, build:bundle 다음)
 */
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hostWasmPath } from '../../scripts/studio-wasm.mjs';

// 어디서 실행해도 node-sidecar 기준으로
process.chdir(resolve(dirname(fileURLToPath(import.meta.url)), '..'));

const TIMEOUT_MS = 180_000;

if (!existsSync('dist/bundle.mjs') || !existsSync('dist/node_modules')) {
  console.error('[smoke] dist/bundle.mjs·dist/node_modules 없음 — 먼저 `tsc && npm run build:bundle`');
  process.exit(1);
}

const bundledNode = resolve('..', 'src-tauri', 'resources', 'node', process.platform === 'win32' ? 'node.exe' : 'node');
if (!existsSync(bundledNode)) {
  console.error(`[smoke] 동봉 Node 없음 (${bundledNode}) — 먼저 node scripts/fetch-node.mjs (레포 루트). 시스템 Node 로는 설치본 조건을 증명할 수 없다`);
  process.exit(1);
}
const nodeBin = bundledNode;

const stage = mkdtempSync(join(tmpdir(), 'kordoc-smoke-'));
// 설치본이 싣는 것만 (src-tauri/tauri.conf.json bundle.resources): 번들 하나와 스테이징된 node_modules.
// tsc 산출물(dist/core 등)·소스맵은 싣지 않으니 여기서도 빼야 엔진이 그것에 기대면 잡힌다
mkdirSync(join(stage, 'dist'));
cpSync(join('dist', 'bundle.mjs'), join(stage, 'dist', 'bundle.mjs'));
cpSync(join('dist', 'node_modules'), join(stage, 'dist', 'node_modules'), { recursive: true });
if (existsSync('models')) cpSync('models', join(stage, 'models'), { recursive: true });
const withEditor = existsSync('editor');
if (withEditor) cpSync('editor', join(stage, 'editor'), { recursive: true });
const dataDir = join(stage, 'appdata');

// Node 가 없는 사용자 PC 조건: PATH 에서 node·npm·npx 가 든 폴더를 빼고 NODE_OPTIONS·NODE_PATH 도 지운다.
// (CI 러너·개발 PC 에는 Node 가 있어서, 그대로 두면 엔진이 몰래 시스템 Node 에 기대도 못 잡는다)
const tools = process.platform === 'win32' ? ['node.exe', 'npm.cmd', 'npx.cmd'] : ['node', 'npm', 'npx'];
const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
const pathDirs = (process.env[pathKey] ?? '').split(delimiter).filter(Boolean);
const cleanDirs = pathDirs.filter((d) => !tools.some((t) => existsSync(join(d, t))));
const env = { ...process.env, [pathKey]: cleanDirs.join(delimiter), KORDOC_AI_DATA_DIR: dataDir };
delete env.KORDOC_MODEL_CACHE;
delete env.NODE_PATH;
delete env.NODE_OPTIONS;

console.log(`[smoke] 동봉 Node ${nodeBin}`);
console.log(`[smoke] ${join(stage, 'dist', 'bundle.mjs')} (node_modules 없음, PATH 에서 Node 폴더 ${pathDirs.length - cleanDirs.length}곳 뺌)`);

/** Windows 가 프로세스를 죽인 종료 코드(NTSTATUS)의 뜻. Node 는 부호 없는 수로 준다(3221226505 = 0xC0000409) */
const NT_STATUS = {
  0xc0000409: '프로그램이 스스로 중단함: 단언 실패(Assertion failed)·abort·스택 버퍼 검사 실패',
  0xc0000005: '접근 위반: 잘못된 메모리를 읽거나 씀',
  0xc0000374: '힙 손상',
  0xc00000fd: '스택 넘침',
  0xc000001d: '잘못된 명령: 이 CPU 가 지원하지 않는 명령일 수 있음',
  0xc0000135: '필요한 DLL 을 찾지 못함',
  0xc000013a: 'Ctrl+C 로 끝남',
};
/** 죽은 종료 코드를 16진수와 뜻으로 (맥·리눅스는 신호 이름) */
function exitText(code, signal) {
  if (signal) return `signal ${signal}`;
  if (typeof code !== 'number') return `code ${code}`;
  if (code < 0x80000000) return `code ${code}`;
  const hex = `0x${code.toString(16).toUpperCase()}`;
  return `code ${code} = ${hex}${NT_STATUS[code] ? `, ${NT_STATUS[code]}` : ''}`;
}

/** 엔진을 한 번 띄워 셀프테스트(와 편집기 서버)를 본다. died: 판정 전에 엔진 프로세스가 끝남 */
function runEngine(dataDir) {
  return new Promise((done) => {
    const child = spawn(nodeBin, [join(stage, 'dist', 'bundle.mjs')], { stdio: ['pipe', 'pipe', 'pipe'], cwd: stage, env: { ...env, KORDOC_AI_DATA_DIR: dataDir } });

    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'engine_selftest', params: {} })}\n`);

    let settled = false;
    function finish(ok, reason, died = false) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // 사이드카가 실제로 끝난 뒤에 나간다: SIGKILL 직후 process.exit 하면 Windows 에서 닫히는 중인 파이프 핸들 때문에
      // libuv 가 "Assertion failed: !(handle->flags & UV_HANDLE_CLOSING) async.c" 로 이 스크립트를 죽인다(실측: 셀프테스트는 통과인데 끝 코드 127)
      const end = () => done({ ok, reason, died, err, selftestOk });
      if (child.exitCode !== null || child.signalCode !== null) return end();
      child.once('exit', end);
      child.kill('SIGKILL');
      setTimeout(end, 5000).unref();
    }

    let selftestOk = false;
    child.stdout.on('data', async () => {
      for (const line of out.split('\n')) {
        if (!line.trim()) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id === 1 && !selftestOk) {
          if (msg.error) return finish(false, `RPC 오류: ${msg.error.message}`);
          for (const s of msg.result.steps) console.log(`  ${s.ok ? '✓' : '✗'} ${s.name} ${s.ms}ms${s.detail ? `: ${s.detail}` : ''}`);
          if (!msg.result.ok) return finish(false, '셀프테스트 실패 단계 있음');
          selftestOk = true;
          if (!withEditor) {
            console.log('  - editor_server 건너뜀 (node-sidecar/editor 없음: scripts/build-rhwp-studio.mjs)');
            return finish(true);
          }
          child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'editor_server', params: {} })}\n`);
        }
        if (msg.id === 2) {
          if (msg.error) return finish(false, `editor_server 오류: ${msg.error.message}`);
          try {
            const host = await fetch(msg.result.host_url);
            const studio = await fetch(new URL('./studio/index.html', msg.result.host_url));
            // 중계 페이지가 실제로 부르는 WASM (편집기 빌드가 스튜디오의 것 하나로 맞춘다: scripts/studio-wasm.mjs)
            const hostJs = await (await fetch(new URL('./host.js', msg.result.host_url))).text();
            const wasmPath = hostWasmPath(hostJs);
            const wasm = await fetch(new URL(`./${wasmPath}`, msg.result.host_url), { method: 'HEAD' });
            const ok = host.ok && studio.ok && wasm.ok && wasm.headers.get('content-type') === 'application/wasm';
            console.log(`  ${ok ? '✓' : '✗'} editor_server ${msg.result.host_url} (studio ${msg.result.studio_version}, ${wasmPath})`);
            return finish(ok, '편집기 파일 응답 이상');
          } catch (e) {
            // 엔진이 죽어서 접속이 끊긴 것이면 exit 가 곧 온다: 그 길이 종료 코드와 함께 닫게 잠깐 기다린다
            await new Promise((r) => setTimeout(r, 500));
            return finish(false, `편집기 서버 접속 실패: ${e.message}`);
          }
        }
      }
    });
    child.on('exit', (code, signal) => finish(false, `사이드카가 응답 전에 종료됨 (${exitText(code, signal)})`, true));
    const timer = setTimeout(() => finish(false, `${TIMEOUT_MS / 1000}초 안에 응답 없음`), TIMEOUT_MS);
  });
}

/** 실패 까닭과 엔진 stderr 의 마지막 40줄. 엔진이 죽었으면 마지막으로 시작한 셀프테스트 단계("[selftest] <단계>" 줄)도 따로 적는다
 *  (죽으며 찍은 글이 40줄을 넘으면 그 줄이 꼬리에서 밀려난다). 셀프테스트를 다 지난 뒤면 그 줄은 이미 끝난 단계라 적지 않는다 */
function tell(r) {
  console.error(`[smoke] ❌ ${r.reason}`);
  const step = r.died && !r.selftestOk ? [...r.err.matchAll(/\[selftest\] (\S+)/g)].at(-1)?.[1] : undefined;
  if (step) console.error(`[smoke] 죽을 때 돌던 셀프테스트 단계: ${step}`);
  if (r.died && r.selftestOk) console.error('[smoke] 셀프테스트는 모두 통과한 뒤 편집기 서버를 확인하다 죽음');
  if (r.err) console.error(`[smoke] stderr:\n${r.err.split('\n').slice(-40).join('\n')}`);
}

const first = await runEngine(dataDir);
if (first.ok) console.log('[smoke] ✅ 엔진 셀프테스트 통과');
else {
  tell(first);
  // 엔진이 판정 전에 죽었으면 같은 번들을 한 번 더 띄워 본다: 늘 죽는지(번들이 깨짐) 드물게 죽는지(경쟁 조건)를 가른다.
  // 판정은 처음 결과 그대로 실패다 (드물게 죽는 엔진도 사용자 PC 에서 돌던 일을 실패시킨다: 숨기지 않는다)
  if (first.died) {
    console.error('[smoke] 엔진이 죽어서 같은 번들을 한 번 더 띄워 봅니다 (판정은 실패 그대로)');
    const again = await runEngine(join(stage, 'appdata-again'));
    if (again.ok) console.error('[smoke] 다시 해 보니 통과: 늘 죽는 것이 아니라 드문 경쟁 조건입니다');
    else {
      console.error('[smoke] 다시 해도 실패했습니다');
      tell(again);
    }
  }
}
try {
  rmSync(stage, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
} catch {
  /* Windows EBUSY: 청소 실패는 판정과 무관 */
}
process.exitCode = first.ok ? 0 : 1;
setTimeout(() => process.exit(), 50).unref();
