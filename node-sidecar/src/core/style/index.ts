/** 우리 서식으로 맞추기 — 견본에서 서식 읽기(style_extract)·저장(style_save·style_list·style_delete)·미리보기(style_preview)·맞추기(style_apply)
 *
 * 저장: 앱 데이터 폴더 styles/index.json (서식 JSON 만, 견본 파일은 복사하지 않는다: 견본에 든 이름·연락처가 앱 폴더에 남지 않게).
 * 서식마다 같은 줄을 styles/<id>.json 에도 남겨, 목록이 깨지거나 없어지면 이것으로 다시 세운다(서식함의 사본 옆 기록과 같은 꼴).
 */

import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { BatchItemResult, StyleEntry, StyleFormat } from '../../types/rpc-contract.js';
import { dataDir } from '../../infra/config.js';
import { readListFile, serial, writeListFile } from '../../infra/list-file.js';
import { logger } from '../../infra/logger.js';
import { applyStyle, generateStyled } from './apply.js';
import { extractStyle, styleSummary } from './extract.js';

export { extractStyle, styleSummary } from './extract.js';

const dir = () => join(dataDir(), 'styles');
const indexPath = () => join(dir(), 'index.json');
/** 서식마다 남기는 기록: <8자리 id>.json. 이 꼴이 아닌 id(손으로 고친 목록)는 기록을 쓰지도 지우지도 않는다 */
const RECORD = /^([0-9a-f]{8})\.json$/;
const recordPath = (id: string) => (/^[0-9a-f]{8}$/.test(id) ? join(dir(), `${id}.json`) : null);
const isEntry = (s: StyleEntry | null | undefined): s is StyleEntry => !!s && typeof s.id === 'string' && s.format?.version === 1;

/** forWrite: 고쳐서 다시 쓸 목록. 잠깐 못 읽은 것을 빈 목록으로 받아 저장하면 저장해 둔 서식이 다 지워진다 → 그때는 던진다.
 *  목록이 깨졌거나(쓰다 끊김) 없는데 서식마다 남긴 기록이 있으면 기록으로 다시 세운다: 전에는 보기에서 말없이 빈 목록이 되고
 *  다음 저장이 새 목록을 만들어 저장해 둔 서식이 모두 사라졌다 */
async function readIndex(forWrite = false): Promise<StyleEntry[]> {
  const seen: { broken?: true } = {};
  const j = await readListFile(indexPath(), '저장한 서식', forWrite, () => { seen.broken = true; }) as { styles?: StyleEntry[] } | null;
  if (seen.broken || (j === null && !existsSync(indexPath()) && (await recordsIn()).length > 0)) {
    // 다시 세우기는 고치는 줄에서만: 보기에서 만나면 줄에 서서 한 번 더 읽는다(그새 저장이 목록을 썼을 수 있다)
    return forWrite ? rebuildIndex() : changing(() => readIndex(true));
  }
  const list = Array.isArray(j?.styles) ? j.styles.filter(isEntry) : [];
  if (forWrite) await keepRecords(list);
  return list;
}

async function writeIndex(styles: StyleEntry[]): Promise<void> {
  await mkdir(dir(), { recursive: true });
  // sync 뒤 바꿔 넣는다: 정전 때 0바이트 목록이 남지 않게
  await writeListFile(indexPath(), JSON.stringify({ version: 1, styles }, null, 2));
}
/** 저장·지우기가 겹치면 한쪽이 사라졌다(같은 임시 이름이면 늦은 쪽은 ENOENT) */
const changing = serial();

async function recordsIn(): Promise<string[]> {
  return (await readdir(dir()).catch(() => [] as string[])).filter((f) => RECORD.test(f)).sort();
}

/** 예전 판이 저장한 서식(기록 없음)에 기록을 남긴다. 앱 데이터 폴더마다 이 엔진에서 한 번, 고치는 줄에서만(그새 지운 서식을 되살리지 않게) */
const recorded = new Set<string>();
async function keepRecords(list: StyleEntry[]): Promise<void> {
  if (recorded.has(dir())) return;
  recorded.add(dir());
  const have = new Set(await recordsIn());
  for (const s of list) {
    const p = recordPath(s.id);
    if (p && !have.has(`${s.id}.json`)) await writeListFile(p, JSON.stringify(s, null, 2)).catch(() => undefined);
  }
}

/** 서식마다 남긴 기록으로 목록을 다시 세운다 */
async function rebuildIndex(): Promise<StyleEntry[]> {
  const out: StyleEntry[] = [];
  for (const f of await recordsIn()) {
    const s = await readFile(join(dir(), f), 'utf-8').then((t) => JSON.parse(t) as StyleEntry, () => null);
    if (isEntry(s) && `${s.id}.json` === f) out.push(s);
  }
  await writeIndex(out);
  logger.warn(`[style] 저장한 서식 목록을 서식마다 남긴 기록 ${out.length}개로 다시 만들었습니다`);
  return out;
}

/** 화면이 보낸 서식은 모양만 확인한다 (저장·적용 전에) */
function checkFormat(f: unknown): StyleFormat {
  const v = f as StyleFormat | undefined;
  if (!v || v.version !== 1 || !v.margins || !v.body || !v.numbering || !Array.isArray(v.levels) || !v.title || !v.paper) {
    throw new Error('서식 내용이 올바르지 않습니다. 견본 문서를 다시 골라 서식을 읽으세요.');
  }
  return v;
}

export async function styleExtract(path: string, signal?: AbortSignal): Promise<{ format: StyleFormat; warnings: string[] }> {
  const { format, warnings } = await extractStyle(path, signal);
  return { format, warnings };
}

export async function styleList(): Promise<{ styles: StyleEntry[] }> {
  const list = await readIndex();
  // 예전 판이 저장한 서식에 기록을 남긴다 (고치는 줄에서 다시 읽어서. 못 하면 다음 저장 때)
  if (list.length && !recorded.has(dir())) await changing(() => readIndex(true)).catch(() => undefined);
  return { styles: list.sort((a, b) => b.created_at.localeCompare(a.created_at)) };
}

export async function styleSave(p: { name: string; format: unknown }): Promise<StyleEntry> {
  const name = p.name.trim();
  if (!name) throw new Error('서식 이름을 적으세요.');
  if (name.length > 40) throw new Error('서식 이름은 40자까지 됩니다.');
  const format = checkFormat(p.format);
  return changing(async () => {
    const list = await readIndex(true);
    // 같은 이름이면 새 서식으로 바꾼다 (같은 서식을 다시 읽어 저장하는 일이 흔하다)
    const entry: StyleEntry = { id: randomUUID().slice(0, 8), name, summary: styleSummary(format), created_at: new Date().toISOString(), format };
    const record = recordPath(entry.id)!;
    // 기록을 먼저 남기고 목록에 넣는다. 목록에 못 넣었으면 기록도 지운다 (목록이 없어질 때 다시 세우기가 실패한 저장을 되살리지 않게)
    await mkdir(dir(), { recursive: true });
    await writeListFile(record, JSON.stringify(entry, null, 2));
    await writeIndex([...list.filter((s) => s.name !== name), entry]).catch(async (err) => { await unlink(record).catch(() => undefined); throw err; });
    for (const s of list.filter((x) => x.name === name)) await removeRecord(s.id);
    return entry;
  });
}

async function removeRecord(id: string): Promise<void> {
  const p = recordPath(id);
  if (p) await unlink(p).catch(() => undefined);
}

export function styleDelete(id: string): Promise<boolean> {
  return changing(async () => {
    const list = await readIndex(true);
    if (!list.some((s) => s.id === id)) return false;
    await writeIndex(list.filter((s) => s.id !== id));
    await removeRecord(id);
    return true;
  });
}

async function resolveFormat(p: { style_id?: string; format?: unknown; sample_path?: string }, signal?: AbortSignal): Promise<StyleFormat> {
  if (p.style_id) {
    const hit = (await readIndex()).find((s) => s.id === p.style_id);
    if (!hit) throw new Error('저장한 서식을 찾지 못했습니다. 서식 목록을 새로 고친 뒤 다시 고르세요.');
    return hit.format;
  }
  if (p.format) return checkFormat(p.format);
  if (p.sample_path) return (await extractStyle(p.sample_path, signal)).format;
  throw new Error('서식을 먼저 고르세요. 저장한 서식을 고르거나 견본 문서를 넣으세요.');
}

/** 미리보기용 가상의 글 (가온시) — 단계 셋·※·표 하나 */
const DEMO = `수신 내부결재

제목 2026년 가온시 생활 안전 점검 계획

## 추진 배경

- 여름철 집중호우에 대비하여 생활 안전 시설을 미리 점검
  - 하천변 산책로와 지하차도 배수 시설 위주로 살핌
    - 지난해 침수 신고 12곳 우선 확인

※ 점검 결과는 누리집에 공개

## 추진 계획

- 점검 기간: 2026. 6. 1.(월) ~ 6. 19.(금)
- 점검 대상

| 구분 | 시설 수 | 담당 |
| --- | --- | --- |
| 하천변 산책로 | 8곳 | 안전총괄과 |
| 지하차도 | 4곳 | 도로과 |
`;

export async function stylePreview(p: { style_id?: string; format?: unknown }): Promise<{ preview_hwpx_b64: string }> {
  const f = await resolveFormat(p);
  const { bytes } = await generateStyled(f, DEMO, { textSource: true });
  return { preview_hwpx_b64: Buffer.from(bytes).toString('base64') };
}

export async function styleApply(
  p: { source_paths: string[]; style_id?: string; sample_path?: string; output_dir?: string },
  signal?: AbortSignal,
): Promise<{ results: BatchItemResult[]; output_dir: string; summary: string }> {
  const format = await resolveFormat(p, signal);
  const r = await applyStyle({ source_paths: p.source_paths, format, output_dir: p.output_dir }, signal);
  return { ...r, summary: format.summary };
}
