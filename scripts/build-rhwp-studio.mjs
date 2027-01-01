/**
 * 내장 한글 편집기 빌드 — rhwp-studio(MIT, edwardkim/rhwp) 를 오프라인용으로 빌드해 node-sidecar/editor/ 에.
 *
 * - 소스: rhwp 고정 태그를 스파스 클론 (편집기·SDK·글꼴만, 3.7GB 레포를 다 받지 않는다)
 * - WASM: 같은 버전의 npm @rhwp/core 가 wasm-pack 산출물(pkg)과 같다 → Rust 없이 Node 만으로 빌드
 * - 외부 웹폰트 끔(RHWP_DISABLE_EXTERNAL_WEBFONTS=1) — 폐쇄망. 글꼴은 레포 assets/fonts(OFL) 동봉
 * - 서비스워커·예제 문서 제거 — 앱 안 임시 포트에서 도는 페이지라 캐시가 쌓이기만 한다
 * - 앱 쪽 중계 페이지(node-sidecar/editor-host)와 SDK(@rhwp/editor) 를 같은 출처에 함께 둔다
 * - 편집기 AI 플러그인(node-sidecar/studio-plugin/kordoc-ai-plugin.mjs·kordoc-ai-ops.mjs)을 스튜디오에 함께 빌드한다(scripts/rhwp-patches.mjs)
 *
 * 사용: node scripts/build-rhwp-studio.mjs      (레포 루트에서. 결과가 있으면 버전이 같을 때 건너뜀)
 *       node scripts/build-rhwp-studio.mjs --force
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { AI_PLUGIN_FILES, ALLOW_FILE, allowAiPlugin } from './rhwp-patches.mjs';
import { shareStudioWasm } from './studio-wasm.mjs';

const RHWP_VERSION = '0.9.3'; // 올릴 땐 이 줄과 아래 커밋을 같이 (studio·core·editor SDK 를 같은 버전으로 맞춘다)
// v${RHWP_VERSION} 태그가 가리키는 커밋 (`git ls-remote https://github.com/edwardkim/rhwp.git refs/tags/v<판>`). 태그가 다른 커밋으로
// 옮겨져도 모른 채 그 코드를 빌드해 서명된 설치본에 싣지 않게, 받은 뒤 대조한다
const RHWP_COMMIT = 'd29161a12171a8dab4982089752b25414fd2bd4f';
const OUT = resolve('node-sidecar', 'editor');
const HOST_SRC = resolve('node-sidecar', 'editor-host');
const PLUGIN_DIR = resolve('node-sidecar', 'studio-plugin');
const force = process.argv.includes('--force');
// 플러그인은 스튜디오 번들에 들어가니, 플러그인·패치가 바뀌면 다시 빌드한다
const hash = createHash('sha256').update(readFileSync(resolve('scripts', 'rhwp-patches.mjs')));
for (const f of AI_PLUGIN_FILES) hash.update(readFileSync(join(PLUGIN_DIR, f)));
const pluginHash = hash.digest('hex').slice(0, 16);

const versionFile = join(OUT, 'version.json');
const built = existsSync(versionFile) ? JSON.parse(readFileSync(versionFile, 'utf-8')) : null;
if (!force && built?.studio === RHWP_VERSION && built?.plugin === pluginHash) {
  // 중계 페이지만 고쳤을 수 있으니 그건 늘 다시 복사 (WASM 자리도 다시 맞춘다: 예전 빌드의 두 벌도 여기서 한 벌로)
  for (const f of readdirSync(HOST_SRC)) cpSync(join(HOST_SRC, f), join(OUT, f));
  shareStudioWasm(OUT);
  console.log(`[rhwp-studio] 이미 ${RHWP_VERSION}: 중계 페이지만 갱신`);
  process.exit(0);
}

const isWin = process.platform === 'win32';
const npm = isWin ? 'npm.cmd' : 'npm';
const run = (cmd, args, cwd, env = {}) =>
  // 셸은 npm.cmd 에만: node.exe 경로("C:\Program Files\…")를 셸로 넘기면 공백에서 잘린다
  execFileSync(cmd, args, { cwd, stdio: 'inherit', shell: isWin && cmd.endsWith('.cmd'), env: { ...process.env, ...env } });

const work = join(tmpdir(), `kordoc-rhwp-build-${RHWP_VERSION}`);
const src = join(work, 'rhwp');
mkdirSync(work, { recursive: true });

// 1) 소스 (스파스·blobless). 받아 둔 것이 그 커밋이 아니거나 git 을 못 읽으면(임시 폴더 청소가 .git 일부를 지움) 다시 받는다
const headOf = () => {
  try { return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: src, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; }
};
if (!existsSync(join(src, 'rhwp-studio', 'package.json')) || headOf() !== RHWP_COMMIT) {
  rmSync(src, { recursive: true, force: true });
  run('git', ['clone', '--depth', '1', '--branch', `v${RHWP_VERSION}`, '--filter=blob:none', '--sparse', 'https://github.com/edwardkim/rhwp.git', 'rhwp'], work);
  // 0.9.0 스튜디오는 PDF 가져오기 Worker(rhwp-shared/pdf)·누름틀 동작(rhwp-shared/forms)·셰이더(src/renderer)·ajv(vendor) 를 레포 밖에서 가져온다
  run('git', ['sparse-checkout', 'set', 'rhwp-studio', 'npm/editor', 'npm/hwpctrl-ocx', 'assets/logo', 'assets/fonts', 'rhwp-shared', 'vendor/npm/ajv', 'src/renderer'], src);
}
const head = headOf();
if (head !== RHWP_COMMIT) {
  console.error(`[rhwp-studio] v${RHWP_VERSION} 가 ${RHWP_COMMIT} 가 아니라 ${head} 를 가리킵니다. 태그가 옮겨졌는지 확인하고 RHWP_COMMIT 을 맞추세요 (작업 폴더 ${src} 를 지우면 다시 받습니다)`);
  process.exit(1);
}

// 2) WASM pkg = npm @rhwp/core 같은 버전, SDK = npm @rhwp/editor 같은 버전
const packs = join(work, 'packs');
rmSync(packs, { recursive: true, force: true });
mkdirSync(packs, { recursive: true });
run(npm, ['pack', `@rhwp/core@${RHWP_VERSION}`, `@rhwp/editor@${RHWP_VERSION}`, '--silent'], packs);
for (const t of readdirSync(packs).filter((f) => f.endsWith('.tgz'))) {
  const name = t.replace(/\.tgz$/, '');
  mkdirSync(join(packs, name), { recursive: true });
  // 풀 곳은 상대 이름으로: Git Bash 의 GNU tar 는 "C:\…" 의 콜론을 원격 호스트로 읽어 실패한다 (Windows 기본 tar 는 둘 다 됨)
  run('tar', ['-xzf', t, '-C', name], packs);
}
const corePkg = join(packs, `rhwp-core-${RHWP_VERSION}`, 'package');
const sdkPkg = join(packs, `rhwp-editor-${RHWP_VERSION}`, 'package');
const pkgDir = join(src, 'pkg');
mkdirSync(pkgDir, { recursive: true });
for (const f of ['rhwp.js', 'rhwp_bg.wasm', 'rhwp.d.ts', 'rhwp_bg.wasm.d.ts']) cpSync(join(corePkg, f), join(pkgDir, f));
const studioDir = join(src, 'rhwp-studio');
for (const f of ['rhwp.js', 'rhwp_bg.wasm']) cpSync(join(pkgDir, f), join(studioDir, 'public', f));

// 3) 편집기 AI 플러그인 — 소스는 캐시돼 다시 쓰이니, 허용 목록 패치는 원본으로 되돌린 뒤 건다
run('git', ['checkout', '--', `rhwp-studio/${ALLOW_FILE}`], src);
const mainPath = join(studioDir, ALLOW_FILE);
writeFileSync(mainPath, allowAiPlugin(readFileSync(mainPath, 'utf-8')));
for (const f of AI_PLUGIN_FILES) cpSync(join(PLUGIN_DIR, f), join(studioDir, 'src', f));

// 4) 빌드
run(npm, ['ci', '--no-audit', '--no-fund'], studioDir);
rmSync(join(studioDir, 'dist'), { recursive: true, force: true });
run(process.execPath, [join('node_modules', 'vite', 'bin', 'vite.js'), 'build', '--base=./'], studioDir, { RHWP_DISABLE_EXTERNAL_WEBFONTS: '1' });
// 캐시 소스는 원본으로 되돌린다 (다음 빌드·패치 시험이 원본에 건다)
run('git', ['checkout', '--', `rhwp-studio/${ALLOW_FILE}`], src);
for (const f of AI_PLUGIN_FILES) rmSync(join(studioDir, 'src', f), { force: true });

// 5) 가지치기
const dist = join(studioDir, 'dist');
for (const p of ['samples', 'sw.js', 'registerSW.js', 'manifest.webmanifest', 'rhwp.d.ts', 'rhwp_bg.wasm.d.ts']) rmSync(join(dist, p), { recursive: true, force: true });
for (const f of readdirSync(dist)) if (/^workbox-.*\.js$/.test(f)) rmSync(join(dist, f));
const indexPath = join(dist, 'index.html');
let html = readFileSync(indexPath, 'utf-8');
html = html
  .replace(/<script[^>]*registerSW\.js[^>]*><\/script>/g, '')
  .replace(/<link[^>]*manifest\.webmanifest[^>]*>/g, '');
writeFileSync(indexPath, html);
if (/registerSW|serviceWorker\.register/.test(html)) throw new Error('[rhwp-studio] 서비스워커 등록이 index.html 에 남았다');

// 6) 배치: studio/ + sdk/ + 중계 페이지 + 라이선스
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
cpSync(dist, join(OUT, 'studio'), { recursive: true, dereference: true });
// 윈도 git 은 public/fonts 심볼릭 링크(→ ../../assets/fonts)를 경로 한 줄짜리 글 파일로 받는다 → 글꼴이 빠져 편집기가 404
const studioFonts = join(OUT, 'studio', 'fonts');
if (!statSync(studioFonts, { throwIfNoEntry: false })?.isDirectory()) {
  rmSync(studioFonts, { force: true });
  cpSync(join(src, 'assets', 'fonts'), studioFonts, { recursive: true });
}
mkdirSync(join(OUT, 'sdk'), { recursive: true });
// 0.9.2 부터 SDK 의 index.js·transport.js 는 password-save-contract.js 를 불러온다(빠지면 중계 페이지가 SDK 를 못 읽는다)
for (const f of ['index.js', 'transport.js', 'document-agent-contract.js', 'password-save-contract.js']) cpSync(join(sdkPkg, f), join(OUT, 'sdk', f));
for (const f of readdirSync(HOST_SRC)) cpSync(join(HOST_SRC, f), join(OUT, f));
mkdirSync(join(OUT, 'licenses'), { recursive: true });
cpSync(join(corePkg, 'LICENSE'), join(OUT, 'licenses', 'rhwp-LICENSE.txt'));
const fontsDir = join(src, 'assets', 'fonts');
for (const f of readdirSync(fontsDir)) if (/\.(md|txt)$/i.test(f)) cpSync(join(fontsDir, f), join(OUT, 'licenses', f));
// rhwp 가 밝힌 제3자 목록(WASM 에 든 Rust 크레이트)과 스튜디오에 묶이는 패키지 라이선스. 빌드 임시 폴더가 지워져도 고지(scripts/third-party-notices.mjs)가 읽게
if (existsSync(join(src, 'THIRD_PARTY_LICENSES.md'))) cpSync(join(src, 'THIRD_PARTY_LICENSES.md'), join(OUT, 'licenses', 'rhwp-THIRD_PARTY_LICENSES.md'));
for (const dep of Object.keys(JSON.parse(readFileSync(join(studioDir, 'package.json'), 'utf-8')).dependencies ?? {})) {
  const dir = join(studioDir, 'node_modules', dep);
  const lic = existsSync(dir) ? readdirSync(dir).find((f) => /^(licen[cs]e|copying)/i.test(f)) : undefined;
  if (lic) cpSync(join(dir, lic), join(OUT, 'licenses', `rhwp-studio-${dep.replace(/^@/, '').replace('/', '-')}-LICENSE.txt`));
}
writeFileSync(versionFile, JSON.stringify({ studio: RHWP_VERSION, sdk: RHWP_VERSION, plugin: pluginHash, built_at: new Date().toISOString() }, null, 2));

// 중계 페이지가 쓰는 WASM 은 스튜디오의 것 하나로 (같은 26.8MB 가 두 벌 실렸다)
const hostWasm = shareStudioWasm(OUT);

for (const must of ['studio/index.html', hostWasm, 'studio/rhwp.js', 'sdk/index.js', 'host.html', 'host.js']) {
  if (!existsSync(join(OUT, must))) throw new Error(`[rhwp-studio] 빠진 파일: ${must}`);
}
console.log(`[rhwp-studio] ✅ ${RHWP_VERSION} → ${OUT}`);
