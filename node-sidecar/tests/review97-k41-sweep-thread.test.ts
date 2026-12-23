/** 97차 k41: Windows 설치본 스모크에서 엔진이 셀프테스트 도중 libuv 단언으로 죽었다(드물게, 종료 코드 0xC0000409).
 *  "Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), file src\win\async.c, line 94"
 *  Node 24 는 환경(작업자 스레드·프로세스)을 끝낼 때 스레드 사이 깨우기 핸들(task_queues_async_)을 먼저 닫고 그 뒤에야 깨우지 말라는
 *  표시를 내린다(src/env.cc RunCleanup, 상류 nodejs/node#67417 열림). 그 틈에 V8 의 배열 버퍼 청소 스레드가 네이티브 모듈이 만든
 *  Buffer(sharp 결과)를 놓으면 닫히는 핸들을 깨운다. 유닉스 libuv 는 그냥 지나가고 Windows 는 단언으로 프로세스를 끝낸다.
 *  엔진은 작업이 끝난 작업자를 바로 끝내므로(infra/worker runJob) OCR 처럼 sharp 를 쓴 작업자를 끝낼 때마다 그 틈이 열린다.
 *  고침: 엔진 입구가 배열 버퍼 청소를 그 환경의 스레드에서 하게 한다(V8 --no-concurrent-array-buffer-sweeping).
 *  맥에서는 단언이 없어 죽음을 재현하지 못한다: 여기서는 고침이 제자리에 있는지와 이 Node 에서 그 값이 먹는지만 본다 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const FLAG = 'concurrent-array-buffer-sweeping';
const bundled = join(__dirname, '..', '..', 'src-tauri', 'resources', 'node', process.platform === 'win32' ? 'node.exe' : 'node');
/** 설치본이 쓰는 Node (받아 두지 않은 곳에서는 시험을 돌리는 Node) */
const node = existsSync(bundled) ? bundled : process.execPath;

describe('배열 버퍼 청소를 환경의 스레드에서 (Windows 에서 작업자를 끝낼 때 엔진이 죽던 것)', () => {
  it('엔진 입구가 주 스레드에서, 요청을 받기 전에 끈다', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'main.ts'), 'utf8').replace(/\r\n/g, '\n');
    const at = src.indexOf(`if (isMainThread) setFlagsFromString('--no-${FLAG}');`);
    expect(at).toBeGreaterThan(-1);
    // 함수 안이 아니라 파일 맨 위: main() 은 MCP 서버·등록 지우기 길에서 일찍 갈라진다
    expect(at).toBeLessThan(src.indexOf('async function main()'));
    expect(src.slice(0, at).split('\n').at(-1)).toBe('');
  });

  it('이 Node 의 V8 에 그 값이 있고, 켜진 뒤에 바꾼 값을 받는다', () => {
    const options = execFileSync(node, ['--v8-options'], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).replace(/\r\n/g, '\n');
    // 동봉 Node 를 올려 값이 없어지거나 이름이 바뀌면 고침이 말없이 꺼진다
    expect(options).toMatch(new RegExp(`--${FLAG} .*\\n\\s+type: bool\\s+default: --${FLAG}\\b`));
    // 값을 켠 뒤에 못 바꾸게 잠그는 Node 면 엔진 입구의 setFlagsFromString 이 듣지 않는다
    expect(options).toMatch(/--freeze-flags-after-init .*\n\s+type: bool\s+default: --no-freeze-flags-after-init\b/);
  });

  it('그 값을 끄고도 네이티브 모듈이 만든 Buffer 를 만들고 놓는다', () => {
    // sharp 결과 Buffer 를 2만 개 만들고 버린 뒤 그대로 끝낸다 (상류 재현과 같은 꼴: 끝나는 동안 V8 이 그 메모리를 놓는다)
    const script = `
      require('node:v8').setFlagsFromString('--no-${FLAG}');
      const sharp = require('sharp');
      (async () => {
        let bytes = 0;
        for (let i = 0; i < 40; i++) {
          const made = await Promise.all(Array.from({ length: 500 }, () => sharp({ create: { width: 8, height: 8, channels: 3, background: '#fff' } }).raw().toBuffer()));
          for (const b of made) bytes += b.length;
        }
        process.stdout.write(String(bytes));
      })();`;
    const out = execFileSync(node, ['-e', script], { cwd: join(__dirname, '..'), encoding: 'utf8' });
    expect(out).toBe(String(20000 * 8 * 8 * 3));
  }, 120_000);
});
