/**
 * 편집기 묶음(node-sidecar/editor)의 rhwp WASM 을 한 벌로.
 *
 * 스튜디오 빌드(vite)는 해시 붙은 studio/assets/rhwp_bg-<해시>.wasm 을 쓰고, 중계 페이지(host.js)는 빌드가 public 에 넣은
 * studio/rhwp_bg.wasm 을 써서 같은 26.8MB 가 설치본에 두 벌 실렸다. 바이트가 같은지 본 뒤 사본을 지우고 host.js 가
 * 스튜디오의 것을 쓰게 바꾼다. 중계 페이지를 다시 복사한 뒤(빌드를 건너뛸 때 포함) 다시 불러도 된다.
 *
 * 돌려주는 값: 중계 페이지가 쓰는 WASM 의 편집기 폴더 기준 경로 (예: studio/assets/rhwp_bg-B5Jf95sq.wasm)
 */
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** host.js 원본이 부르는 WASM 자리 */
export const HOST_WASM = "'./studio/rhwp_bg.wasm'";

export function shareStudioWasm(out) {
  const studio = join(out, 'studio');
  const hashed = readdirSync(join(studio, 'assets')).filter((f) => /^rhwp_bg-[\w-]+\.wasm$/.test(f));
  if (hashed.length !== 1) throw new Error(`[studio-wasm] 스튜디오의 rhwp WASM 이 하나가 아니다: ${hashed.join(', ') || '없음'}`);
  const target = `studio/assets/${hashed[0]}`;
  const copy = join(studio, 'rhwp_bg.wasm');
  if (existsSync(copy)) {
    // 판이 달라 바이트가 다르면 한 벌로 줄일 수 없다 (중계 페이지가 다른 엔진으로 해시를 매긴다)
    if (!readFileSync(copy).equals(readFileSync(join(out, target)))) throw new Error('[studio-wasm] studio/rhwp_bg.wasm 과 스튜디오의 WASM 이 다르다');
  }
  const hostPath = join(out, 'host.js');
  const host = readFileSync(hostPath, 'utf-8');
  const n = host.split(HOST_WASM).length - 1;
  if (n === 1) writeFileSync(hostPath, host.replace(HOST_WASM, `'./${target}'`));
  else if (!host.includes(`'./${target}'`)) throw new Error(`[studio-wasm] host.js 에 WASM 자리(${HOST_WASM})가 ${n}곳이다`);
  if (existsSync(copy)) rmSync(copy);
  return target;
}

/** 중계 페이지(host.js 글)가 부르는 WASM 의 편집기 폴더 기준 경로 (스모크·E2E 가 그 파일이 오는지 본다) */
export function hostWasmPath(hostJs) {
  const m = /'\.\/(studio\/[^']*rhwp_bg[^']*\.wasm)'/.exec(hostJs);
  if (!m) throw new Error('[studio-wasm] host.js 에서 WASM 자리를 찾지 못했다');
  return m[1];
}
