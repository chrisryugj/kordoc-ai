/** 꺼내기·취합 — extract_images(그림만 폴더로) · collect_fields·collect_run(같은 서식 문서들 → 엑셀 한 장)
 *
 * 취합은 누름틀(HWPX)과 라벨-값 표 칸(extractFormFields)을 칸 이름으로 쓴다. 칸 이름 비교는 띄어쓰기를 가리지 않는다.
 */

import { mkdir, readFile } from 'node:fs/promises';
import { atomicWriteFile } from '../files/io.js';
import { basename, join } from 'node:path';
import { extractClickHereFields, extractFormFields, type IRBlock } from 'kordoc';
import type { BatchItemResult } from '../../types/rpc-contract.js';
import { sendProgress } from '../../infra/progress.js';
import { errorText } from '../errors.js';
import { parseDoc } from '../converter/index.js';
import { cellPlain } from '../excel/index.js';
import { buildXlsx } from '../excel/xlsx.js';
import { formatOf } from '../files/format.js';
import { dropPartial, outputDir, outputFile, safeFileName, stemOf, uniquePath } from '../output/index.js';
import { existsSync } from 'node:fs';

export async function extractImages(p: { path: string; output_dir?: string; allow_empty?: boolean }, signal?: AbortSignal): Promise<{ output_dir: string; count: number }> {
  const r = await parseDoc(p.path, { images: true, ocr: 'off', signal });
  const images = r.images ?? [];
  if (!images.length) {
    if (p.allow_empty) return { output_dir: '', count: 0 };
    throw new Error('이 문서에는 꺼낼 그림이 없습니다.');
  }
  const dir = p.output_dir ?? uniquePath(join(outputDir({ source: p.path }), `${safeFileName(stemOf(p.path))}_그림`));
  // 미리 있던 폴더(사용자가 고른 폴더)는 멈춰도 지우지 않는다
  const made = !existsSync(dir);
  await mkdir(dir, { recursive: true });
  const written: string[] = [];
  try {
    for (const img of images) {
      // 그림마다 멈춤을 본다: 안 보면 멈춘 뒤에도 수백 장을 끝까지 썼다
      signal?.throwIfAborted();
      const file = uniquePath(join(dir, safeFileName(img.filename, 'image')));
      written.push(file);
      await atomicWriteFile(file, img.data);
    }
  } catch (err) {
    // 멈추거나 쓰다 실패하면 이번에 쓴 그림을 지우고, 엔진이 만든 폴더는 비었으면 지운다
    await dropPartial(written, made ? dir : undefined);
    throw err;
  }
  return { output_dir: dir, count: images.length };
}

const label = (s: string) => s.replace(/\s+/g, ' ').trim();
const key = (s: string) => s.replace(/\s+/g, '');

/** 한 문서의 칸 이름·값 (누름틀 먼저, 그다음 표 칸) */
async function docFields(path: string, signal?: AbortSignal): Promise<Array<{ label: string; value: string }>> {
  return (await readFormDoc(path, signal)).fields;
}

/** 칸 이름·값 + 본문 글 (문서 수합이 부서 이름을 본문에서도 찾는다) + 최상위 표 (명단형 표를 줄마다 읽는다) */
export async function readFormDoc(path: string, signal?: AbortSignal): Promise<{ fields: Array<{ label: string; value: string }>; markdown: string; tables: NonNullable<IRBlock['table']>[] }> {
  const out: Array<{ label: string; value: string }> = [];
  if (formatOf(path) === 'hwpx') {
    const buf = await readFile(path);
    for (const f of await extractClickHereFields(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer)) {
      out.push({ label: label(f.name), value: f.value.trim() });
    }
  }
  const r = await parseDoc(path, { images: false, ocr: 'off', keepLayout: true, signal });
  // 표 칸의 이름·값은 kordoc 칸 글이다: 첨자 태그와 원문 $ 앞 역슬래시를 걷는다 (결과 엑셀에 "30m<sup>2</sup>"·"US\$5" 로 찍혔다)
  for (const f of extractFormFields(r.blocks).fields) out.push({ label: label(cellPlain(f.label)), value: cellPlain(f.value).trim() });
  const tables = r.blocks.flatMap((b) => (b.type === 'table' && b.table ? [b.table] : []));
  return { fields: out.filter((f) => f.label && f.label.length <= 40), markdown: r.markdown, tables };
}

export async function collectFields(p: { paths: string[] }, signal: AbortSignal): Promise<{ fields: Array<{ label: string; count: number }> }> {
  const seen = new Map<string, { label: string; docs: Set<number> }>();
  for (const [i, path] of p.paths.entries()) {
    signal.throwIfAborted();
    sendProgress({ current: i + 1, total: p.paths.length, message: `${basename(path)} 칸 찾는 중 (${i + 1}/${p.paths.length})` });
    const fields = await docFields(path, signal).catch((err) => {
      if (signal.aborted) throw err;
      return [];
    });
    for (const f of fields) {
      const k = key(f.label);
      const e = seen.get(k) ?? { label: f.label, docs: new Set<number>() };
      e.docs.add(i);
      seen.set(k, e);
    }
  }
  const fields = [...seen.values()].map((e) => ({ label: e.label, count: e.docs.size }));
  return { fields: fields.sort((a, b) => b.count - a.count) };
}

export async function collectRun(
  p: { paths: string[]; fields: string[]; output_path?: string },
  signal: AbortSignal,
): Promise<{ output_path: string; rows: number; failed: BatchItemResult[] }> {
  if (!p.fields.length) throw new Error('엑셀로 모을 칸을 하나 이상 고르세요.');
  const rows: string[][] = [];
  const failed: BatchItemResult[] = [];
  for (const [i, path] of p.paths.entries()) {
    signal.throwIfAborted();
    sendProgress({ current: i + 1, total: p.paths.length, message: `${basename(path)} 모으는 중 (${i + 1}/${p.paths.length})` });
    try {
      const values = new Map<string, string>();
      for (const f of await docFields(path, signal)) {
        const k = key(f.label);
        if (!values.get(k)) values.set(k, f.value);
      }
      rows.push([basename(path), ...p.fields.map((f) => values.get(key(f)) ?? '')]);
    } catch (err) {
      if (signal.aborted) throw err;
      failed.push({ path, ok: false, error: errorText(err) });
    }
  }
  if (!rows.length) throw new Error(`모을 수 있는 문서가 없습니다. ${failed[0]?.error ?? ''}`.trim());
  const data = await buildXlsx([{ name: '취합', header: true, rows: [['파일', ...p.fields], ...rows] }]);
  const outPath = outputFile({ output_path: p.output_path, source: p.paths[0], name: `취합_${p.fields.length}칸_${rows.length}건.xlsx` });
  await atomicWriteFile(outPath, data);
  return { output_path: outPath, rows: rows.length, failed };
}
