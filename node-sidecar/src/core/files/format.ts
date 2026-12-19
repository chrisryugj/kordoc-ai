/** 파일 형식 판정 — 확장자 기준, .hwp 는 HWP 3.x 여부만 머리 바이트로 가른다 */

import { closeSync, openSync, readSync } from 'node:fs';
import { extname } from 'node:path';
import type { DocFormat } from '../../types/rpc-contract.js';
import { MAX_PIXELS } from '../render/pdfium.js';

const EXT_FORMAT: Record<string, DocFormat> = {
  '.hwp': 'hwp',
  '.hwpx': 'hwpx',
  '.hml': 'hwpml',
  '.hwpml': 'hwpml',
  '.pdf': 'pdf',
  '.xls': 'xls',
  '.xlsx': 'xlsx',
  '.docx': 'docx',
  '.pptx': 'pptx',
  '.png': 'image',
  '.jpg': 'image',
  '.jpeg': 'image',
  '.webp': 'image',
  // kordoc 4.24.74~ 이 읽고(여러 장 TIFF 는 쪽마다) sharp 가 그린다. BMP 는 sharp 가 못 읽어 넣지 않는다 (그림 도구용 목록만 scanPaths pictures)
  '.gif': 'image',
  '.tif': 'image',
  '.tiff': 'image',
  '.md': 'md',
  '.markdown': 'md',
  '.txt': 'txt',
  '.csv': 'csv',
};

/** kordoc 으로 읽는 형식 */
export const PARSEABLE = new Set<DocFormat>(['hwp', 'hwp3', 'hwpx', 'hwpml', 'pdf', 'xls', 'xlsx', 'docx', 'pptx', 'image']);
/** 글자 파일 (그대로 읽음) */
export const TEXT_FORMATS = new Set<DocFormat>(['md', 'txt', 'csv']);
/** 쪽 미리보기 가능 */
export const LAYOUT_FORMATS = new Set<DocFormat>(['hwp', 'hwpx', 'pdf', 'image']);

/** HWP 3.x 서명 "HWP Document File" */
function isHwp3(path: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(path, 'r');
    const buf = Buffer.alloc(17);
    readSync(fd, buf, 0, 17, 0);
    return buf.toString('latin1') === 'HWP Document File';
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function formatOf(path: string): DocFormat {
  const f = EXT_FORMAT[extname(path).toLowerCase()] ?? 'unknown';
  return f === 'hwp' && isHwp3(path) ? 'hwp3' : f;
}

/** 오피스 임시 파일(~$), 숨김 파일 */
export function isJunkName(name: string): boolean {
  return name.startsWith('~$') || name.startsWith('.') || name.toLowerCase() === 'thumbs.db';
}

/** 그림을 PDF 쪽으로 낼 때의 장 수: 여러 장짜리 TIFF(스캐너·팩스)만 장마다, 그 밖(GIF 의 움직이는 장 포함)은 1 */
export async function tiffPages(buf: Buffer): Promise<number> {
  const sharp = (await import('sharp')).default;
  // 머리만 읽으니 화소 상한은 풀어 둔다: 기본 상한(약 2억 6천만)이면 A1 600dpi 스캔에서 "Input image exceeds pixel limit" 영어 오류였다.
  // 너무 큰 그림은 여기서 할 일과 함께 막는다(images 의 상한과 같은 문장)
  const meta = await sharp(buf, { limitInputPixels: false }).metadata();
  const w = meta.width ?? 0;
  const h = meta.height ?? 0;
  if (w * h > MAX_PIXELS) throw new Error(`그림이 너무 큽니다(가로 ${w.toLocaleString('ko-KR')} × 세로 ${h.toLocaleString('ko-KR')} 화소, 약 ${(MAX_PIXELS / 1e8).toFixed(1)}억 화소까지). 그림 프로그램에서 크기를 줄여 저장한 뒤 넣으세요.`);
  return meta.format === 'tiff' ? Math.max(1, meta.pages ?? 1) : 1;
}
