/**
 * Tauri 의 Rust 크레이트(src-tauri/Cargo.lock)와 npm 패키지(pnpm-lock.yaml)의 판 대조.
 *
 * tauri build 는 두 쪽의 major·minor 가 다르면 화면 빌드 전에 끝난다. cargo check·vite build 만 도는 CI 는 이 검사를 거치지 않아,
 * deep-link 크레이트만 2.6.3 으로 올리고 npm 은 2.4.8 에 남은 커밋이 CI 를 통과했고 릴리스에서야 설치 파일을 못 만들었다.
 *
 * 사용: node scripts/check-tauri-versions.mjs  (CI: 어긋나면 실패)
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** 두 잠금 파일의 글 → 견준 쌍 전부. Tauri CLI 와 같은 짝: tauri 와 @tauri-apps/api, tauri-plugin-X 와 @tauri-apps/plugin-X */
export function tauriPairs(cargoLock, pnpmLock) {
  const crates = new Map([...cargoLock.replace(/\r\n/g, '\n').matchAll(/^name = "(tauri(?:-plugin-[\w-]+)?)"\nversion = "([^"]+)"/gm)].map((m) => [m[1], m[2]]));
  // importers 의 앱 의존만 (뒤의 packages·snapshots 에는 남의 의존도 있다)
  const npm = [...pnpmLock.replace(/\r\n/g, '\n').matchAll(/^ {6}'@tauri-apps\/(api|plugin-[\w-]+)':\n {8}specifier: .*\n {8}version: ([\w.+-]+)/gm)];
  if (!crates.has('tauri') || !npm.some((m) => m[1] === 'api')) throw new Error('[tauri-versions] 잠금 파일에서 tauri 판을 찾지 못했다 (형식이 바뀌었는지 볼 것)');
  return npm.flatMap(([, name, version]) => {
    const crate = name === 'api' ? 'tauri' : `tauri-${name}`;
    const rust = crates.get(crate);
    return rust ? [{ crate, rust, npm: `@tauri-apps/${name}`, version }] : [];
  });
}

const minor = (v) => v.split('.').slice(0, 2).join('.');
export const mismatched = (pairs) => pairs.filter((p) => minor(p.rust) !== minor(p.version));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const pairs = tauriPairs(readFileSync('src-tauri/Cargo.lock', 'utf-8'), readFileSync('pnpm-lock.yaml', 'utf-8'));
  const bad = mismatched(pairs);
  for (const p of bad) console.error(`[tauri-versions] ${p.crate} ${p.rust} 와 ${p.npm} ${p.version} 의 major·minor 가 다르다: tauri build 가 설치 파일을 만들지 못한다`);
  if (bad.length) process.exit(1);
  console.log(`[tauri-versions] 일치 (${pairs.length}쌍)`);
}
