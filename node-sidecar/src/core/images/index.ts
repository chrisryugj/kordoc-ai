/** 그림 다루기 — 여러 장을 한글 문서 하나로(images_to_hwpx), 크기·용량 줄이기(image_resize_batch)
 *
 * 한글 문서: 받은 차례로 한 장씩, 그림 아래에 파일 이름. 휴대폰 사진(장당 3~8MB)을 그대로 넣으면 20장에 100MB 가 넘는 문서가 되어
 * 첨부 한도를 넘는다 → 긴 변 2000px·JPEG 85 로 줄여 넣는다 (A4 본문 폭 160mm 를 300dpi 로 찍어도 1890px). 투명한 그림은 PNG 그대로.
 * 크기·용량 줄이기: 사진 방향(EXIF)대로 세우고, 원래 형식(JPEG·PNG·WebP)을 지켜 새 파일로. 원본은 건드리지 않는다.
 */

import { readFile, rm } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { markdownToHwpx } from 'kordoc';
import type { BatchItemResult } from '../../types/rpc-contract.js';
import { sendProgress } from '../../infra/progress.js';
import { errorText } from '../errors.js';
import { atomicWriteFile } from '../files/io.js';
import { outputDir, outputFile, stemOf } from '../output/index.js';

/** 한글 문서에 넣을 때 긴 변 상한(px)과 JPEG 품질 */
const HWPX_EDGE = 2000;
const HWPX_QUALITY = 85;
/** 용량 줄이기 기본값: 화면·메일·문서 첨부에 충분한 크기 */
export const SHRINK_EDGE = 1920;
export const SHRINK_QUALITY = 80;

const sharpOf = async () => (await import('sharp')).default;
const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)}MB` : `${Math.max(1, Math.round(n / 1024))}KB`);
/** 마크다운에서 글자로 읽히게 (파일 이름의 _·*·# 가 서식이 되지 않게) */
const mdText = (s: string) => s.replace(/([\\`*_{}[\]()#+\-.!|<>$~])/g, '\\$1');

/** 빈 파일로 잡아 둔 이름에 쓴다. 쓰다 실패하면(잠김·디스크 참) 잡아 둔 빈 파일을 지운다 */
async function writeClaimed(path: string, data: Uint8Array): Promise<void> {
  try {
    await atomicWriteFile(path, data);
  } catch (err) {
    await rm(path, { force: true }).catch(() => undefined);
    throw err;
  }
}

type Out = { data: Buffer; ext: 'jpg' | 'png' | 'webp'; width: number; height: number };

/** 방향대로 세우고 줄여 다시 쓴다. keep: 원래 형식을 지킨다(크기 줄이기), 아니면 JPEG(투명하면 PNG) */
async function encode(buf: Buffer, size: { edge?: number; scale?: number }, quality: number, keep: string | null, palette = false): Promise<Out> {
  const sharp = await sharpOf();
  const meta = await sharp(buf, { failOn: 'none' }).metadata();
  // EXIF 5~8 은 가로세로가 바뀐 사진
  const turned = (meta.orientation ?? 1) >= 5;
  const w0 = (turned ? meta.height : meta.width) ?? 0;
  const h0 = (turned ? meta.width : meta.height) ?? 0;
  if (!w0 || !h0) throw new Error('그림 크기를 읽지 못했습니다. 깨진 그림인지 열어 확인하세요.');
  let img = sharp(buf, { failOn: 'none' }).rotate();
  if (size.scale && size.scale < 100) {
    img = img.resize({ width: Math.max(1, Math.round((w0 * size.scale) / 100)) });
  } else if (size.edge) {
    img = img.resize({ width: size.edge, height: size.edge, fit: 'inside', withoutEnlargement: true });
  }
  const fmt = keep === 'png' || keep === 'webp' || keep === 'jpg' ? keep : meta.hasAlpha ? 'png' : 'jpg';
  const out = fmt === 'png' ? img.png({ compressionLevel: 9, ...(palette ? { palette: true, quality } : {}) })
    : fmt === 'webp' ? img.webp({ quality })
    : img.flatten({ background: '#ffffff' }).jpeg({ quality, mozjpeg: true });
  const { data, info } = await out.toBuffer({ resolveWithObject: true });
  return { data, ext: fmt, width: info.width, height: info.height };
}

const keepFormat = (path: string): string | null => {
  const e = extname(path).toLowerCase();
  return e === '.jpg' || e === '.jpeg' ? 'jpg' : e === '.png' ? 'png' : e === '.webp' ? 'webp' : null;
};

/** 그림 여러 장 → 한글 문서(HWPX) 하나. 한 장도 못 넣으면 오류 */
export async function imagesToHwpx(
  p: { paths: string[]; output_path?: string; output_dir?: string },
  signal: AbortSignal,
): Promise<{ output_path: string; count: number; failed: BatchItemResult[] }> {
  if (!p.paths.length) throw new Error('합칠 그림을 하나 이상 고르세요.');
  const images: Record<string, Uint8Array> = {};
  const parts: string[] = [];
  const failed: BatchItemResult[] = [];
  for (const [i, path] of p.paths.entries()) {
    signal.throwIfAborted();
    sendProgress({ current: i, total: p.paths.length, message: `${basename(path)} 넣는 중 (${i + 1}/${p.paths.length})` });
    try {
      const o = await encode(await readFile(path), { edge: HWPX_EDGE }, HWPX_QUALITY, null);
      const key = `kd-img-${i + 1}.${o.ext}`;
      images[key] = o.data;
      parts.push(`![${mdText(stemOf(path))}](${key})`, mdText(stemOf(path)));
    } catch (err) {
      if (signal.aborted) throw err;
      failed.push({ path, ok: false, error: errorText(err) });
    }
  }
  if (!parts.length) throw new Error(`그림을 하나도 넣지 못했습니다. ${failed[0]?.error ?? ''}`.trim());
  const count = p.paths.length - failed.length;
  const first = p.paths.find((x) => !failed.some((f) => f.path === x)) ?? p.paths[0];
  const buf = await markdownToHwpx(parts.join('\n\n'), { images });
  signal.throwIfAborted();
  // 만든 뒤에 이름 자리를 잡는다 (먼저 잡고 만들다 실패하면 빈 파일이 남는다)
  const out = outputFile({ output_path: p.output_path, output_dir: p.output_dir, source: first, name: `${stemOf(first)}${count > 1 ? `_외${count - 1}건` : ''}_그림.hwpx`, claim: true });
  await writeClaimed(out, new Uint8Array(buf));
  sendProgress({ current: p.paths.length, total: p.paths.length, message: `그림 ${count}장을 넣었습니다` });
  return { output_path: out, count, failed };
}

/**
 * 그림 크기·용량 줄이기 (파일마다 새 파일). shrink: 용량 줄이기(긴 변 1920px·품질 80, PNG 는 색 줄이기, 더 작아지지 않으면 만들지 않음).
 * 아니면 scale(%) 또는 max_edge(긴 변 px)로 크기만 바꾼다(품질 90).
 */
export async function imageResizeBatch(
  p: { paths: string[]; output_dir?: string; shrink?: boolean; max_edge?: number; scale?: number; quality?: number },
  signal: AbortSignal,
): Promise<{ results: BatchItemResult[]; output_dir: string }> {
  const shrink = !!p.shrink;
  const scale = p.scale && p.scale > 0 && p.scale < 100 ? Math.round(p.scale) : undefined;
  const edge = scale ? undefined : Math.round(p.max_edge ?? (shrink ? SHRINK_EDGE : 0)) || undefined;
  if (!shrink && !scale && !edge) throw new Error('바꿀 크기를 고르세요 (긴 변 길이 또는 비율).');
  const quality = Math.min(95, Math.max(30, Math.round(p.quality ?? (shrink ? SHRINK_QUALITY : 90))));
  const tag = shrink ? '줄임' : scale ? `${scale}%` : `${edge}px`;
  const results: BatchItemResult[] = [];
  for (const [i, path] of p.paths.entries()) {
    signal.throwIfAborted();
    // 수는 끝낸 파일 수 (끝난 파일 알림만 i+1)
    const step = { current: i, total: p.paths.length, message: `${basename(path)} ${shrink ? '줄이는' : '크기 바꾸는'} 중 (${i + 1}/${p.paths.length})` };
    sendProgress(step);
    try {
      const buf = await readFile(path);
      const o = await encode(buf, { edge, scale }, quality, keepFormat(path), shrink);
      if (shrink && o.data.length >= buf.length) {
        results.push({ path, ok: true, note: `이미 작아 줄일 것 없음 (${kb(buf.length)})` });
      } else {
        const out = outputFile({ output_dir: p.output_dir, source: path, name: `${stemOf(path)}_${tag}.${o.ext}`, claim: true });
        await writeClaimed(out, o.data);
        results.push({ path, ok: true, output_path: out, note: `${kb(buf.length)} → ${kb(o.data.length)}, ${o.width}×${o.height}` });
      }
    } catch (err) {
      if (signal.aborted) throw err;
      results.push({ path, ok: false, error: errorText(err) });
    }
    // 끝난 파일마다 결과를 알린다 (멈춰도 화면이 만든 파일을 안다)
    sendProgress({ ...step, current: i + 1, item: results[results.length - 1] });
  }
  return { results, output_dir: outputDir({ output_dir: p.output_dir, source: p.paths[0] }) };
}
