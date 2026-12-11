/** 한글 편집기 복구 사본 — 저장하지 않은 문서를 앱 데이터 폴더(recovery/)에 둔다. 앱이 갑자기 꺼져도 다음에 되살린다.
 *
 * 문서 경로마다 사본 하나(같은 파일을 다시 쓰면 덮는다). 사본은 편집기가 내보낸 바이트 그대로(문서와 같은 형식)이고,
 * 원본 파일·`.bak`·저장 안 됨 표시는 건드리지 않는다. 지우는 건 앱이 저장했거나 사용자가 버렸을 때뿐.
 * 되살릴 땐 editor_open 이 사본 바이트를 주되 저장 보정 정보(바탕쪽·메모 목록)는 원본 파일에서 읽는다(hwp-save).
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { dataDir } from '../../infra/config.js';
import type { RecoveryEntry } from '../../types/rpc-contract.js';
import { atomicWriteFile } from '../files/io.js';

/** 처음 보여 준 뒤 14일 지난 사본은 목록을 볼 때 지운다 (잊힌 사본이 쌓이지 않게). 저장한 때부터 세면 2주 넘게 앱을 안 켠 사이
 *  꺼진 문서가 한 번도 안 보이고 지워졌다 */
const KEEP_MS = 14 * 24 * 60 * 60 * 1000;
/** 쓰다 끊긴 임시 파일·메타 없이 남은 사본은 이만큼 지나면 치운다 (지금 쓰는 중인 것을 건드리지 않게 넉넉히) */
const ORPHAN_MS = 24 * 60 * 60 * 1000;
/** 이보다 큰 문서는 사본을 만들지 않는다 (편집기는 대개 수 MB) */
const MAX_BYTES = 200 * 1024 * 1024;

const dir = () => {
  const d = join(dataDir(), 'recovery');
  mkdirSync(d, { recursive: true });
  return d;
};
/** 이 실행에서 쓴 사본 — 지금 편집 중인 문서라 "꺼진 문서" 목록에 넣지 않는다 */
const live = new Set<string>();
/** 경로 키: 한글 이름의 조합 방식(NFC·NFD)과 Windows 대소문자 차이는 같은 파일 */
const idOf = (path: string) => {
  const p = path.normalize('NFC');
  return createHash('sha256').update(process.platform === 'win32' ? p.toLowerCase() : p).digest('hex').slice(0, 24);
};
const files = (path: string) => {
  const base = join(dir(), idOf(path));
  return { data: `${base}.bin`, meta: `${base}.json` };
};

export async function recoveryWrite(p: { path: string; data_b64: string; title?: string; working?: boolean; base_mtime_ms?: number; base_sha256?: string }): Promise<{ ok: boolean }> {
  if (p.data_b64.length > 4 * Math.ceil(MAX_BYTES / 3)) return { ok: false };
  const bytes = Buffer.from(p.data_b64, 'base64');
  if (!bytes.length || bytes.length > MAX_BYTES) return { ok: false };
  const format: 'hwp' | 'hwpx' = /\.hwp$/i.test(p.path) ? 'hwp' : 'hwpx';
  const f = files(p.path);
  // 바이트 먼저: 꺼지는 순간이 둘 사이면 이전 메타가 새 바이트를 가리키는 것이 반대보다 낫다
  await atomicWriteFile(f.data, bytes);
  const meta: Meta = { path: p.path, name: basename(p.path), format, saved_at: Date.now(), size: bytes.length, ...(p.title ? { title: p.title } : {}), ...(p.working ? { working: true } : {}), ...(p.base_mtime_ms !== undefined ? { base_mtime_ms: p.base_mtime_ms } : {}) };
  // 바이트를 쓰고 메타를 쓰기 전에 꺼지면 옛 판의 보정 기준을 물려받지 않도록 사본의 지문도 기록한다.
  if (p.base_sha256) {
    meta.base_sha256 = p.base_sha256;
    meta.copy_sha256 = createHash('sha256').update(bytes).digest('hex');
  }
  await atomicWriteFile(f.meta, JSON.stringify(meta));
  live.add(idOf(p.path));
  return { ok: true };
}

type Meta = Omit<RecoveryEntry, 'exists'> & {
  /** 목록으로 처음 보여 준 때 (지우기는 여기서부터 센다) */
  shown_at?: number;
  /** 앱이 마지막으로 본 원본 수정 시각 */
  base_mtime_ms?: number;
  base_sha256?: string;
  copy_sha256?: string;
};

/** path 를 주면 그 문서의 사본만 (경로 비교는 idOf 와 같은 규칙) */
export async function recoveryList(path?: string): Promise<{ entries: RecoveryEntry[] }> {
  const only = path ? idOf(path) : null;
  const entries: RecoveryEntry[] = [];
  const now = Date.now();
  for (const name of readdirSync(dir())) {
    const full = join(dir(), name);
    // 쓰다 끊긴 임시 파일(예전 이름 .kordoc-tmp 포함)·메타를 쓰기 전에 꺼져 혼자 남은 사본: 목록에 안 나오니 쌓이기만 한다
    if (/\.(tmp|kordoc-tmp)$/.test(name) || (name.endsWith('.bin') && !existsSync(full.replace(/\.bin$/, '.json')))) {
      try { if (now - statSync(full).mtimeMs > ORPHAN_MS) rmSync(full, { force: true }); } catch { /* 그새 지워짐 */ }
      continue;
    }
    if (!name.endsWith('.json') || live.has(name.slice(0, -5)) || (only && name.slice(0, -5) !== only)) continue;
    const data = full.replace(/\.json$/, '.bin');
    try {
      const m = JSON.parse(readFileSync(full, 'utf-8')) as Meta;
      if (!existsSync(data) || (m.shown_at && now - m.shown_at > KEEP_MS)) {
        rmSync(full, { force: true });
        rmSync(data, { force: true });
        continue;
      }
      if (!m.shown_at) await atomicWriteFile(full, JSON.stringify({ ...m, shown_at: now })).catch(() => undefined);
      const { shown_at: _shown, base_mtime_ms: base, base_sha256: _base, copy_sha256: _copy, ...entry } = m;
      const orig = (() => { try { return statSync(m.path); } catch { return null; } })();
      // 앱은 저장할 때 사본을 지운다: 앱이 마지막으로 본 뒤 원본이 바뀌었으면 앱 밖(한글 등)에서 고쳐 저장한 것이다.
      // 사본 쓴 시각과 견주면 마지막 사본 앞에 한 고침을 놓치고, 파일 서버 시계가 빠르면 아무도 안 고쳤는데 표시가 떴다(옛 사본만 그 방식)
      const newer = !!orig && !entry.working && (base !== undefined ? Math.abs(orig.mtimeMs - base) >= 2 : orig.mtimeMs > m.saved_at + 1000);
      entries.push({ ...entry, exists: !!orig, ...(newer ? { original_newer: true } : {}) });
    } catch {
      /* 쓰는 중이던 메타는 다음에 */
    }
  }
  return { entries: entries.sort((a, b) => b.saved_at - a.saved_at) };
}

/** 이 경로의 복구 사본이 있나 (새 작업 사본 이름을 고를 때: 옛 초안의 사본을 새 초안이 물려받지 않게) */
export function hasRecovery(path: string): boolean {
  return existsSync(files(path).meta);
}

/** 문서 경로의 사본 바이트 — 없으면 null */
export function recoveryBytes(path: string): Buffer | null {
  const f = files(path);
  return existsSync(f.data) && existsSync(f.meta) ? readFileSync(f.data) : null;
}

/** 사본과 함께 기록한 원본 지문. 옛 사본·기록 도중에 꺼진 사본은 보정 없이 연다. */
export function recoveryBase(path: string, copySha: string): string | undefined {
  try {
    const m = JSON.parse(readFileSync(files(path).meta, 'utf8')) as Meta;
    return m.copy_sha256 === copySha ? m.base_sha256 : undefined;
  } catch { return undefined; }
}

export function recoveryDiscard(path: string): boolean {
  const f = files(path);
  live.delete(idOf(path));
  const had = existsSync(f.meta);
  rmSync(f.meta, { force: true });
  rmSync(f.data, { force: true });
  return had;
}
