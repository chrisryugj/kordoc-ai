/** RPC 메서드 — 효과 집계·보안 상태 (리드) */

import type { RpcRouter } from '../router.js';
import { usageDismissBroken, usageReport, usageReset } from '../../infra/usage.js';
import { netLogSnapshot } from '../../infra/net-guard.js';
import { dataDir, getSettings } from '../../infra/config.js';
import { aiConfigured, getProvider } from '../../infra/llm/index.js';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeBackup } from '../../core/files/backup.js';
import { serial } from '../../infra/list-file.js';
import { SHIPPED_SAMPLES } from './samples-shipped.js';

/** 설치본: <sidecar>/dist/bundle.mjs → <sidecar>/samples · 개발(tsc): dist/rpc/methods → ../../../samples */
function bundledSamples(): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  return [join(here, '..', 'samples'), join(here, '..', '..', '..', 'samples')].find((d) => existsSync(join(d, 'index.json'))) ?? null;
}

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const samplesQueue = serial();

/** 새 판 예제를 앱 데이터의 예제 폴더로 옮긴다. 통째로 덮어 복사하던 때는 사용자가 고쳐 저장한 예제가 판이 바뀔 때 백업 없이 사라졌다:
 *  그 자리의 파일이 앱이 복사해 둔 판(앱 데이터 samples-written.json: 파일 → 내용 지문)이 아니고 새 예제와도 다르면 덮어쓰기 전 백업과
 *  같은 이름 규칙(.bak, 있으면 날짜)으로 남긴 뒤 바꾼다. 기록이 없는 옛 판의 폴더는 새 예제와 다른 파일을 모두 모르는 판으로 본다.
 *  백업을 못 한 파일은 바꾸지 않고 그대로 둔다. index.json 은 맨 끝에 옮긴다(도중에 꺼지면 다음에 다시) */
async function copySamples(src: string, dst: string): Promise<string[]> {
  const marks = join(dataDir(), 'samples-written.json');
  let mine: Record<string, string> = {};
  try { mine = JSON.parse(readFileSync(marks, 'utf-8')) as Record<string, string>; } catch { /* 처음이거나 기록을 남기지 않던 판 */ }
  const next: Record<string, string> = {};
  const backups: string[] = [];
  const files = (readdirSync(src, { recursive: true }) as string[]).filter((rel) => rel !== 'index.json' && statSync(join(src, rel)).isFile());
  for (const rel of [...files, 'index.json']) {
    const bytes = readFileSync(join(src, rel));
    const to = join(dst, rel);
    const want = sha(bytes);
    let had: string | null = null;
    try { had = sha(readFileSync(to)); } catch { /* 아직 없는 파일 */ }
    if (had !== want) {
      // 지난 판들이 실어 보낸 그대로인 파일(SHIPPED_SAMPLES)도 앱이 둔 판이다: 기록을 남기지 않던 판에서 올린 PC 에서 손대지 않은 예제마다 .bak 이 생겼다
      if (had && rel !== 'index.json' && had !== mine?.[rel] && !SHIPPED_SAMPLES.has(had)) {
        try { backups.push(await makeBackup(to)); } catch { continue; }
      }
      mkdirSync(dirname(to), { recursive: true });
      writeFileSync(to, bytes);
    }
    next[rel] = want;
  }
  try { writeFileSync(marks, JSON.stringify(next)); } catch { /* 못 적으면 다음 판에서 한 번 더 백업한다 */ }
  return backups;
}

/** 이번 실행에서 예제를 새 판으로 바꾸며 남긴 백업: 홈의 예제 자리가 알린다. 예제 목록은 홈·대화·접수함이 따로 불러, 바꾼 그 호출에만 실으면
 *  홈이 아닌 화면이 먼저 불렀을 때 아무 데도 보이지 않는다 */
let sampleBackups: string[] = [];

/** 예제는 앱 데이터 폴더로 복사해서 쓴다 — 사용자가 고쳐도 설치본 원본은 그대로 */
async function samplesList() {
  const src = bundledSamples();
  if (!src) throw new Error('예제 문서가 설치돼 있지 않습니다.');
  const dst = join(dataDir(), 'samples');
  const srcIndex = JSON.parse(readFileSync(join(src, 'index.json'), 'utf-8')) as { version: number; note: string; scenarios: Array<{ id: string; title: string; description: string; files: string[]; hours_ago?: Record<string, number> }> };
  let fresh = true;
  try { fresh = JSON.parse(readFileSync(join(dst, 'index.json'), 'utf-8')).version !== srcIndex.version; } catch { /* 처음 */ }
  if (fresh) {
    sampleBackups = await copySamples(src, dst);
    // 판 묶음(최종본 찾기)은 고친 차례가 수정 시각이다. 설치·git 은 시각을 남기지 않아 복사할 때 다시 매긴다
    for (const sc of srcIndex.scenarios) {
      for (const [f, h] of Object.entries(sc.hours_ago ?? {})) {
        const t = new Date(Date.now() - h * 3_600_000);
        try { utimesSync(join(dst, f), t, t); } catch { /* 없는 파일은 목록에서 빠진다 */ }
      }
    }
  }
  return {
    dir: dst,
    note: srcIndex.note,
    scenarios: srcIndex.scenarios.map(({ hours_ago: _h, ...sc }) => ({ ...sc, files: sc.files.map((f) => join(dst, f)).filter((f) => existsSync(f)) })),
    ...(sampleBackups.length ? { backups: sampleBackups } : {}),
  };
}

export function registerInsight(router: RpcRouter): void {
  router.register('usage_report', (params) => usageReport(params.range === 'all' ? 'all' : 'month'));
  router.register('usage_reset', async () => {
    await usageReset();
    return true;
  });
  router.register('usage_dismiss_broken', () => usageDismissBroken());
  // 한 번에 하나씩: 홈과 대화 화면이 켜지며 함께 부른다. 판이 바뀐 때 둘이 겹치면 고친 예제 하나에 백업이 둘 생긴다
  router.register('samples_list', () => samplesQueue(samplesList));
  router.register('security_status', () => {
    const s = getSettings();
    let isCloud = false;
    if (aiConfigured()) isCloud = getProvider().isCloud;
    const net = netLogSnapshot();
    return {
      offline: s.privacy.offline,
      ai_provider: s.ai.provider,
      ai_is_cloud: isCloud,
      redact_before_cloud: s.ai.redact_before_cloud,
      external_sent: net.external_sent,
      recent: net.entries.slice(0, 50),
      data_dir: dataDir(),
      telemetry: false,
    };
  });
}
