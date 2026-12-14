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
import { MAX_PIXELS } from '../render/pdfium.js';

/** 한글 문서에 넣을 때 긴 변 상한(px)과 JPEG 품질 */
const HWPX_EDGE = 2000;
const HWPX_QUALITY = 85;
/** 그림을 한글로: 한 문서에 넣는 장수·그림 합 상한. 상한이 없어 사진 60장에 89MB 문서·43초였다(첨부 한도를 넘고 열기도 무겁다) */
export const MAX_HWPX_IMAGES = 50;
export const MAX_HWPX_BYTES = 100 * 1024 * 1024;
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

type Out = { data: Buffer; ext: 'jpg' | 'png' | 'webp'; width: number; height: number; resized: boolean };

/** 한 장의 화소 상한 (sharp 가 받는 limitInputPixels 기본값). 넘으면 sharp 는 영어 오류("Input image exceeds pixel limit") */
const tooManyPixels = (w: number, h: number) =>
  `그림이 너무 큽니다(가로 ${w.toLocaleString('ko-KR')} × 세로 ${h.toLocaleString('ko-KR')} 화소, 약 ${(MAX_PIXELS / 1e8).toFixed(1)}억 화소까지). 그림 프로그램에서 크기를 줄여 저장한 뒤 넣으세요.`;

/** 압축 없는 BMP(그림판 저장본: 1·4·8·24·32비트) → 날 화소(RGB). sharp 는 BMP 를 읽지 못해 받아 놓고 늘 실패했다. 다른 BMP(RLE 압축 등)는 null */
export function decodeBmp(buf: Buffer): { data: Buffer; width: number; height: number } | null {
  if (buf.length < 54 || buf.toString('latin1', 0, 2) !== 'BM') return null;
  const off = buf.readUInt32LE(10);
  const pal = 14 + buf.readUInt32LE(14);
  const w = buf.readInt32LE(18);
  const hRaw = buf.readInt32LE(22);
  const h = Math.abs(hRaw);
  const bpp = buf.readUInt16LE(28);
  const comp = buf.readUInt32LE(30);
  // 32비트 BITFIELDS 는 보통 꼴(빨강·초록·파랑 자리 그대로)만
  const plainMasks = comp === 3 && bpp === 32 && buf.length >= 66 && buf.readUInt32LE(54) === 0xff0000 && buf.readUInt32LE(58) === 0xff00 && buf.readUInt32LE(62) === 0xff;
  if (w <= 0 || !h || ![1, 4, 8, 24, 32].includes(bpp) || !(comp === 0 || plainMasks)) return null;
  if (w * h > MAX_PIXELS) throw new Error(tooManyPixels(w, h));
  const stride = Math.ceil((w * bpp) / 32) * 4;
  if (off + stride * h > buf.length) return null;
  const out = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    // 높이가 양수면 아래 줄부터 적혀 있다
    const row = off + (hRaw < 0 ? y : h - 1 - y) * stride;
    for (let x = 0; x < w; x++) {
      let p: number;
      if (bpp >= 24) p = row + x * (bpp / 8);
      else {
        const bit = x * bpp;
        p = pal + ((buf[row + (bit >> 3)] >> (8 - bpp - (bit & 7))) & ((1 << bpp) - 1)) * 4;
      }
      const o = (y * w + x) * 3;
      out[o] = buf[p + 2] ?? 0;
      out[o + 1] = buf[p + 1] ?? 0;
      out[o + 2] = buf[p] ?? 0;
    }
  }
  return { data: out, width: w, height: h };
}

/** 그림 안의 장 수: 여러 장짜리 TIFF(스캐너·팩스)만 장마다. 머리를 encode 와 같은 조건으로 읽고, 못 읽는 그림(BMP·깨진 파일)은 1 로 두어
 *  까닭은 encode 가 알린다 (files/format tiffPages 는 화소 상한을 넘는 TIFF 에서 오류라 장 수를 모른다) */
async function pagesOf(buf: Buffer): Promise<number> {
  const sharp = await sharpOf();
  const meta = await sharp(buf, { failOn: 'none', limitInputPixels: false }).metadata().catch(() => null);
  return meta?.format === 'tiff' ? Math.max(1, meta.pages ?? 1) : 1;
}

/** 방향대로 세우고 줄여 다시 쓴다. keep: 원래 형식을 지킨다(크기 줄이기), 아니면 JPEG(투명하면 PNG). page: 여러 장짜리 TIFF 의 몇째 장(0부터) */
async function encode(buf: Buffer, size: { edge?: number; scale?: number }, quality: number, keep: string | null, palette = false, page = 0): Promise<Out> {
  const sharp = await sharpOf();
  const bmp = decodeBmp(buf);
  const open = () => (bmp ? sharp(bmp.data, { raw: { width: bmp.width, height: bmp.height, channels: 3 } }) : sharp(buf, { failOn: 'none', page }));
  // 크기는 상한 없이 머리만 읽는다 (상한을 걸면 머리 읽기부터 영어 오류)
  const meta = bmp ? await open().metadata() : await sharp(buf, { failOn: 'none', limitInputPixels: false, page }).metadata();
  // EXIF 5~8 은 가로세로가 바뀐 사진
  const turned = (meta.orientation ?? 1) >= 5;
  const w0 = (turned ? meta.height : meta.width) ?? 0;
  const h0 = (turned ? meta.width : meta.height) ?? 0;
  if (!w0 || !h0) throw new Error('그림 크기를 읽지 못했습니다. 깨진 그림인지 열어 확인하세요.');
  if (w0 * h0 > MAX_PIXELS) throw new Error(tooManyPixels(w0, h0));
  let img = open().rotate();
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
  return { data, ext: fmt, width: info.width, height: info.height, resized: info.width !== w0 || info.height !== h0 };
}

const keepFormat = (path: string): string | null => {
  const e = extname(path).toLowerCase();
  return e === '.jpg' || e === '.jpeg' ? 'jpg' : e === '.png' ? 'png' : e === '.webp' ? 'webp' : null;
};

/** 그림 여러 장 → 한글 문서(HWPX) 하나. 여러 장짜리 TIFF 는 장마다 한 장씩(첫 장만 넣고 "1장을 합쳤습니다" 였다). count 는 넣은 장 수.
 *  한 장도 못 넣으면 오류 */
export async function imagesToHwpx(
  p: { paths: string[]; output_path?: string; output_dir?: string },
  signal: AbortSignal,
): Promise<{ output_path: string; count: number; failed: BatchItemResult[] }> {
  if (!p.paths.length) throw new Error('합칠 그림을 하나 이상 고르세요.');
  if (p.paths.length > MAX_HWPX_IMAGES) throw new Error(`그림은 한 문서에 ${MAX_HWPX_IMAGES}장까지 넣습니다(고른 그림 ${p.paths.length}장). 그림을 나눠 두세 문서로 만드세요.`);
  let bytes = 0;
  let count = 0;
  const images: Record<string, Uint8Array> = {};
  const parts: string[] = [];
  const failed: BatchItemResult[] = [];
  for (const [i, path] of p.paths.entries()) {
    signal.throwIfAborted();
    sendProgress({ current: i, total: p.paths.length, message: `${basename(path)} 넣는 중 (${i + 1}/${p.paths.length})` });
    try {
      const buf = await readFile(path);
      const pages = await pagesOf(buf);
      if (pages > MAX_HWPX_IMAGES) throw Object.assign(new Error(`${basename(path)}은(는) ${pages}장이 든 TIFF라 한글 문서 하나(${MAX_HWPX_IMAGES}장까지)에 넣지 않았습니다. 이 파일은 PDF로 저장해 쓰세요.`), { tooBig: true });
      if (count + pages > MAX_HWPX_IMAGES) throw Object.assign(new Error(`그림은 한 문서에 ${MAX_HWPX_IMAGES}장까지 넣습니다(여러 장짜리 TIFF를 장마다 세어 ${i + 1}번째 파일까지 ${count + pages}장). 그림을 나눠 두세 문서로 만드세요.`), { tooBig: true });
      // 한 장이라도 못 읽으면 그 파일을 통째로 뺀다 (몇 장만 든 채 성공으로 알리지 않게)
      const got: Out[] = [];
      for (let k = 0; k < pages; k++) {
        signal.throwIfAborted();
        got.push(await encode(buf, { edge: HWPX_EDGE }, HWPX_QUALITY, null, false, k));
      }
      // 넣을 그림 합으로 본다: 투명한 그림은 PNG 그대로라 장당 수 MB 다
      bytes += got.reduce((a, o) => a + o.data.length, 0);
      if (bytes > MAX_HWPX_BYTES) throw Object.assign(new Error(`넣을 그림이 ${MAX_HWPX_BYTES / 1048576}MB를 넘어(${i + 1}번째 그림까지) 문서를 만들지 않았습니다. 그림을 나눠 두세 문서로 만들거나 그림 용량을 줄인 뒤 넣으세요.`), { tooBig: true });
      got.forEach((o, k) => {
        const key = `kd-img-${++count}.${o.ext}`;
        const label = mdText(pages > 1 ? `${stemOf(path)} (${k + 1}/${pages}장)` : stemOf(path));
        images[key] = o.data;
        parts.push(`![${label}](${key})`, label);
      });
    } catch (err) {
      if (signal.aborted || (err as { tooBig?: boolean }).tooBig) throw err;
      failed.push({ path, ok: false, error: errorText(err) });
    }
  }
  if (!parts.length) throw new Error(`그림을 하나도 넣지 못했습니다. ${failed[0]?.error ?? ''}`.trim());
  const files = p.paths.length - failed.length;
  const first = p.paths.find((x) => !failed.some((f) => f.path === x)) ?? p.paths[0];
  const buf = await markdownToHwpx(parts.join('\n\n'), { images });
  signal.throwIfAborted();
  // 만든 뒤에 이름 자리를 잡는다 (먼저 잡고 만들다 실패하면 빈 파일이 남는다)
  const out = outputFile({ output_path: p.output_path, output_dir: p.output_dir, source: first, name: `${stemOf(first)}${files > 1 ? `_외${files - 1}건` : ''}_그림.hwpx`, claim: true });
  await writeClaimed(out, new Uint8Array(buf));
  sendProgress({ current: p.paths.length, total: p.paths.length, message: `그림 ${count}장을 넣었습니다` });
  return { output_path: out, count, failed };
}

/**
 * 그림 크기·용량 줄이기 (파일마다 새 파일). shrink: 용량 줄이기(긴 변 1920px·품질 80, PNG 는 색 줄이기, 더 작아지지 않으면 만들지 않음).
 * 아니면 scale(%) 또는 max_edge(긴 변 px)로 크기만 바꾼다(품질 90).
 * 여러 장짜리 TIFF 는 하지 않고 할 일을 알린다: 결과가 JPEG 한 장이라 첫 장만 남기고 "26KB → 3KB" 로 끝났다.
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
      const pages = await pagesOf(buf);
      if (pages > 1) throw new Error(`${pages}장이 든 TIFF라 ${shrink ? '용량을 줄이지' : '크기를 바꾸지'} 않았습니다(첫 장만 남습니다). 모든 장을 지키려면 PDF로 저장한 뒤 PDF 용량 줄이기를 하세요.`);
      const o = await encode(buf, { edge, scale }, quality, keepFormat(path), shrink);
      if (shrink && o.data.length >= buf.length) {
        results.push({ path, ok: true, note: `이미 작아 줄일 것 없음 (${kb(buf.length)})` });
      } else if (!shrink && !o.resized && keepFormat(path)) {
        // 긴 변이 이미 그보다 짧아 크기가 그대로면 같은 그림을 "_1920px" 이름으로 하나 더 만들지 않는다
        results.push({ path, ok: true, note: `이미 ${tag} 이하라 크기를 그대로 두었습니다 (${o.width}×${o.height})` });
      } else {
        // 크기는 실제로 바꿨을 때만 이름에 붙인다 (형식만 바뀐 BMP·GIF·TIFF 는 원래 이름에 새 확장자)
        const out = outputFile({ output_dir: p.output_dir, source: path, name: `${stemOf(path)}${shrink || o.resized ? `_${tag}` : ''}.${o.ext}`, claim: true });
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
