/** 꺼내기·취합 — extract_images(그림만 폴더로) · collect_fields·collect_run(같은 서식 문서들 → 엑셀 한 장)
 *
 * 취합은 누름틀(HWPX)과 라벨-값 표 칸(extractFormFields)을 칸 이름으로 쓴다. 칸 이름 비교는 띄어쓰기를 가리지 않는다.
 */

import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { atomicWriteFile, writeClaimed } from '../files/io.js';
import { basename, join } from 'node:path';
import { extractClickHereFields, extractFormFields, type IRBlock } from 'kordoc';
import type { BatchItemResult } from '../../types/rpc-contract.js';
import { sendProgress } from '../../infra/progress.js';
import { errorText } from '../errors.js';
import { parseDoc } from '../converter/index.js';
import { cellPlain } from '../excel/index.js';
import { buildXlsx } from '../excel/xlsx.js';
import { formatOf } from '../files/format.js';
import { dropPartial, outputDir, outputFile, resultDir, safeFileName, stemOf } from '../output/index.js';

export async function extractImages(p: { path: string; output_dir?: string; allow_empty?: boolean }, signal?: AbortSignal): Promise<{ output_dir: string; count: number }> {
  const r = await parseDoc(p.path, { images: true, ocr: 'off', signal });
  const images = r.images ?? [];
  if (!images.length) {
    if (p.allow_empty) return { output_dir: '', count: 0 };
    throw new Error('이 문서에는 꺼낼 그림이 없습니다.');
  }
  // 엔진이 짓는 폴더는 만들면서 잡는다(resultDir): 이름만 고르면 같은 이름 문서를 함께 꺼내는 다른 작업과 한 폴더에 섞여 같은 이름 그림을 서로 덮었다
  const own = p.output_dir ? undefined : resultDir(join(outputDir({ source: p.path }), `${safeFileName(stemOf(p.path))}_그림`));
  const dir = p.output_dir ?? own!.path;
  // 받은 폴더가 없어서 여기서 만들면 멈출 때 비었으면 지운다. 미리 있던 폴더(사용자가 고른 폴더)는 지우지 않는다
  const made = !own && !existsSync(dir);
  await mkdir(dir, { recursive: true });
  const written: string[] = [];
  try {
    for (const img of images) {
      // 그림마다 멈춤을 본다: 안 보면 멈춘 뒤에도 수백 장을 끝까지 썼다
      signal?.throwIfAborted();
      const name = safeFileName(img.filename, 'image');
      const file = outputFile({ output_path: join(dir, name), name, claim: true });
      written.push(file);
      await atomicWriteFile(file, img.data);
    }
  } catch (err) {
    // 멈추거나 쓰다 실패하면 이번에 쓴 그림을 지우고, 엔진이 만든 폴더는 비었으면 지운다 (미리 있던 폴더·사용자가 고른 폴더는 지우지 않는다)
    await dropPartial(written, made ? dir : undefined);
    own?.release(true);
    throw err;
  }
  own?.release(false);
  return { output_dir: dir, count: images.length };
}

const label = (s: string) => s.replace(/\s+/g, ' ').trim();
const key = (s: string) => s.replace(/\s+/g, '');

/** 그림 칸 글: 문서를 읽으면 칸에 든 그림이 "![image](image_007.wmf)" 글로 온다(표 격자는 링크 풀기를 거쳐 "!image (image_007.wmf)",
 *  그림 파일을 못 꺼낸 그림은 "[이미지: image_007.wmf]"). 결재란의 서명 그림이 든 칸("07/15⏎![image](image_002.bmp)")·서명 열·로고 칸이
 *  그 글 그대로 결과 엑셀에 찍혔다(97차 k40: 실제 공문 149개를 하나씩 수합하면 21개). 글이 함께 든 칸은 그림 글만 빼고, 그림뿐인 칸은
 *  "(그림)" 으로 적는다(비우면 서명한 칸이 안 한 칸으로 보이고, 채운 칸이 서명뿐인 서식이 빈 서식으로 빠진다). 그림 글이 없는 칸은 손대지 않는다 */
const PICTURE = /!\[image\]\([^)\n]*\)|!image \(image_\d+\.\w+\)|\[이미지: image_\d+\.\w+\]/g;
export const noPictures = (s: string): string => {
  if (!/image/.test(s) || s.search(PICTURE) < 0) return s;
  const rest = s.replace(PICTURE, '').replace(/[ \t]*\n(?=\s*(?:\n|$))/g, '').trim();
  return rest || (s.trim() ? '(그림)' : '');
};
/** 칸 이름·값에서 그림 칸 글을 뺀다. 이름이 그림뿐인 칸은 칸이 아니다 */
export const withoutPictures = (fields: Array<{ label: string; value: string }>) => fields.flatMap((f) => {
  const label = noPictures(f.label);
  return label === '(그림)' ? [] : [{ label, value: noPictures(f.value) }];
});

/** 한 문서의 칸 이름·값 (누름틀 먼저, 그다음 표 칸) */
async function docFields(path: string, signal?: AbortSignal): Promise<Array<{ label: string; value: string }>> {
  return withoutPictures((await readFormDoc(path, signal)).fields);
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
  // 이름은 빈 파일로 먼저 잡는다: 고르기만 하면 같은 이름을 고른 다른 작업(다른 창·MCP 엔진)과 겹칠 때 뒤 작업이 앞 결과를 덮었다
  const outPath = outputFile({ output_path: p.output_path, source: p.paths[0], name: `취합_${p.fields.length}칸_${rows.length}건.xlsx`, claim: true });
  await writeClaimed(outPath, data);
  return { output_path: outPath, rows: rows.length, failed };
}
