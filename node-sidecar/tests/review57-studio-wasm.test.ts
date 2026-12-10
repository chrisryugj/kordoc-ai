/** 57차 리뷰 L12: 편집기 묶음에 같은 rhwp WASM(26.8MB)이 두 벌(스튜디오의 assets/rhwp_bg-<해시>.wasm, 중계 페이지용 studio/rhwp_bg.wasm).
 *  바이트가 같으면 사본을 지우고 host.js 가 스튜디오의 것을 쓰게 한다. 빌드를 건너뛰며 중계 페이지를 다시 복사한 뒤 다시 불러도 된다 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { HOST_WASM, hostWasmPath, shareStudioWasm } from '../../scripts/studio-wasm.mjs';
import { tempDir } from './tmp-dirs.js';

const HOST_SRC = join(__dirname, '..', 'editor-host', 'host.js');
const wasm = Buffer.from('\0asm 시험 WASM');

function editor(copy: Buffer | null = wasm): string {
  const out = tempDir('kordoc-r57-studio-');
  mkdirSync(join(out, 'studio', 'assets'), { recursive: true });
  writeFileSync(join(out, 'studio', 'assets', 'rhwp_bg-B5Jf95sq.wasm'), wasm);
  if (copy) writeFileSync(join(out, 'studio', 'rhwp_bg.wasm'), copy);
  writeFileSync(join(out, 'host.js'), readFileSync(HOST_SRC, 'utf-8'));
  return out;
}

describe('L12 편집기 WASM 한 벌', () => {
  it('중계 페이지 원본은 정해 둔 자리에서 WASM 을 부른다 (자리를 바꾸면 빌드가 크게 실패한다)', () => {
    expect(readFileSync(HOST_SRC, 'utf-8').split(HOST_WASM).length - 1).toBe(1);
  });

  it('사본을 지우고 host.js 가 스튜디오의 WASM 을 부르게 한다, 다시 불러도 그대로', () => {
    const out = editor();
    expect(shareStudioWasm(out)).toBe('studio/assets/rhwp_bg-B5Jf95sq.wasm');
    expect(existsSync(join(out, 'studio', 'rhwp_bg.wasm'))).toBe(false);
    const host = readFileSync(join(out, 'host.js'), 'utf-8');
    expect(hostWasmPath(host)).toBe('studio/assets/rhwp_bg-B5Jf95sq.wasm');
    expect(existsSync(join(out, hostWasmPath(host)))).toBe(true);
    expect(host).not.toContain(HOST_WASM);
    // 빌드를 건너뛸 때: 중계 페이지를 원본으로 다시 복사한 뒤 다시 맞춘다 (사본은 이미 없다)
    writeFileSync(join(out, 'host.js'), readFileSync(HOST_SRC, 'utf-8'));
    expect(shareStudioWasm(out)).toBe('studio/assets/rhwp_bg-B5Jf95sq.wasm');
    expect(hostWasmPath(readFileSync(join(out, 'host.js'), 'utf-8'))).toBe('studio/assets/rhwp_bg-B5Jf95sq.wasm');
    expect(shareStudioWasm(out)).toBe('studio/assets/rhwp_bg-B5Jf95sq.wasm');
  });

  it('바이트가 다르면(판이 다름) 줄이지 않고 크게 실패한다', () => {
    const out = editor(Buffer.from('다른 판'));
    expect(() => shareStudioWasm(out)).toThrow('다르다');
    expect(existsSync(join(out, 'studio', 'rhwp_bg.wasm'))).toBe(true);
  });
});
