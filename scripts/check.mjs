// 푸시 전 점검: CI 가 하는 시험을 이 PC 에서 차례로 돌린다. 푸시마다 도는 CI 에는 맥이 없어서(.github/workflows/ci.yml) 맥 시험은 여기서만 돈다.
//   node scripts/check.mjs             모두
//   node scripts/check.mjs engine rust 고른 것만 (engine·front·rust·smoke). 준비(동봉 Node·엔진·편집기·화면 빌드)는 늘 한다
//   node scripts/check.mjs --slow      느린 CI 러너 흉내(맥): 시험을 낮은 우선순위로 돌려, 시간 상한에 가까운 시험을 찾는다
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const slow = args.includes('--slow') && process.platform === 'darwin';
const only = args.filter((a) => !a.startsWith('--'));
const node = process.execPath;
const at = (...p) => join(root, ...p);
const tsc = at('node_modules/typescript/bin/tsc');

const STEPS = [
  // 준비: Rust 시험은 설치 파일에 넣을 것(tauri.conf.json resources)이 있어야 빌드되고, 스모크는 지금 소스로 만든 묶음을 봐야 한다
  ['', '동봉 Node', '.', node, ['scripts/fetch-node.mjs']],
  ['', '엔진 빌드', '.', node, ['scripts/build-sidecar.mjs']],
  ['', '편집기 빌드', '.', node, ['scripts/build-rhwp-studio.mjs']],
  ['', '화면 빌드', '.', node, ['node_modules/vite/bin/vite.js', 'build']],
  ['engine', '엔진 시험', 'node-sidecar', node, ['node_modules/vitest/vitest.mjs', 'run', ...(slow ? ['--maxWorkers=4'] : [])]],
  ['front', '화면 타입', '.', node, [tsc, '--noEmit']],
  ['front', '화면 시험', '.', node, ['node_modules/vitest/vitest.mjs', 'run']],
  ['front', 'RPC 허용 목록', '.', node, ['scripts/sync-rpc-whitelist.mjs', '--check']],
  ['front', 'Tauri 버전', '.', node, ['scripts/check-tauri-versions.mjs']],
  ['rust', 'Rust 시험', 'src-tauri', 'cargo', ['test', '--lib', '--locked']],
  ['smoke', '번들 스모크', 'node-sidecar', node, ['scripts/smoke-bundle.mjs']],
];

const unknown = only.filter((o) => !STEPS.some(([group]) => group === o));
if (unknown.length) { console.error(`모르는 이름: ${unknown.join(', ')} (engine·front·rust·smoke)`); process.exit(2); }

const failed = [];
for (const [group, name, cwd, cmd, argv] of STEPS) {
  if (group && only.length && !only.includes(group)) continue;
  console.log(`\n── ${name}`);
  const t = Date.now();
  // CI 와 같은 상한으로 보려고 느린 실행에는 CI 표지를 켠다 (node-sidecar/tests/cpu-time.ts 의 budget)
  const low = slow && group;
  const r = spawnSync(low ? '/usr/sbin/taskpolicy' : cmd, low ? ['-b', cmd, ...argv] : argv,
    { cwd: at(cwd), stdio: 'inherit', env: low ? { ...process.env, CI: 'true' } : process.env });
  const ok = r.status === 0;
  if (!ok) failed.push(name);
  console.log(`${ok ? '통과' : '실패'} ${name} ${((Date.now() - t) / 1000).toFixed(0)}초${r.error ? ` (${r.error.message})` : ''}`);
  if (!ok && !group) break; // 준비가 안 되면 뒤의 시험은 볼 것이 없다
}
console.log(failed.length ? `\n푸시하지 말 것. 실패: ${failed.join(', ')}` : '\n모두 통과');
process.exit(failed.length ? 1 : 0);
