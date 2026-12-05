/** 쪽 미리보기 (render_pages) — HWP·HWPX 는 kordoc 렌더(PNG), PDF 는 PDFium, 이미지는 그대로(크면 축소)
 *
 * 그 밖의 형식은 'NO_LAYOUT:' 으로 시작하는 오류 — 프론트는 글 보기로 바꾼다.
 * 쪽을 안 고르면 앞 5쪽, 한 번에 최대 20쪽 (data URL 크기 상한).
 */

import { readFile } from 'node:fs/promises';
import { renderDocument } from 'kordoc';
import type { PagePreview } from '../../types/rpc-contract.js';
import { logger } from '../../infra/logger.js';
import { formatOf, tiffPages } from '../files/format.js';
import { isHeavyPage, openPdf, rasterPdfPage } from './pdfium.js';

const DEFAULT_PAGES = 5;
const MAX_PAGES = 20;

/** 쪽 범위 한 조각: "3" · "3-5" · "3~5" · "3–5" · "7-"(끝까지) */
const PAGE_PART = /^\s*(\d+)\s*([-~–—〜～]\s*(\d*))?\s*$/;

/** 앱 쪽 표기("3~5"·"3–5" 줄표 갈래, "7-" 끝까지, 전각 쉼표·、)를 kordoc 이 읽는 꼴("3-5", "7-99999", ",")로. kordoc 은 끝 쪽을 실제 쪽 수로 줄인다.
 *  그대로 넘기면 kordoc 이 못 읽는 조각을 버려 첫 쪽 하나만 읽고도 문서 전체처럼 답했다 */
export function kordocPages(spec: string): string {
  return spec.replace(/[，、]/g, ',').replace(/[~–—〜～]/g, '-').split(',').map((s) => s.trim()).filter(Boolean)
    .map((s) => (/^\d+\s*-$/.test(s) ? `${s.replace(/\s*-$/, '')}-99999` : s.replace(/\s+/g, ''))).join(',');
}

/** 쪽 범위 글에 읽지 못한 조각이 있으면 사람이 고칠 수 있는 오류 (조각을 말없이 버리면 "전체 쪽"으로 돌았다) */
export function assertPageSpec(spec: string | undefined): void {
  if (!spec?.trim()) return;
  const bad = spec.split(/[,，、]/).map((s) => s.trim()).filter((s) => s && !PAGE_PART.test(s));
  if (bad.length) throw new Error(`쪽 번호 "${bad[0]}"을(를) 읽지 못했습니다. "1-3, 5"처럼 숫자와 붙임표·쉼표로 적으세요.`);
}

/** "1-3,5" · "3~5" · "7-"(끝까지, max 필요) → 1-based 쪽 번호 오름차순 */
export function parsePageSpec(spec: string | undefined, max?: number): number[] {
  if (!spec?.trim()) return [];
  const out = new Set<number>();
  for (const part of spec.split(/[,，、]/)) {
    const m = PAGE_PART.exec(part);
    if (!m) continue;
    const a = Number(m[1]);
    const b = m[2] ? (m[3] ? Number(m[3]) : (max ?? a)) : a;
    const end = Math.min(b, max ?? b, a + 10_000);
    for (let n = Math.max(1, a); n <= end; n++) out.add(n);
  }
  return [...out].sort((x, y) => x - y);
}

const dataUrl = (mime: string, buf: Buffer) => `data:${mime};base64,${buf.toString('base64')}`;
const pt = (v: number) => Math.round(v * 100) / 100;

export async function renderPages(
  p: { path: string; pages?: string; max_width?: number; password?: string },
  signal?: AbortSignal,
): Promise<{ page_count: number; pages: PagePreview[] }> {
  const fmt = formatOf(p.path);
  const maxW = Math.round(Math.min(Math.max(p.max_width ?? 1000, 200), 2400));
  if (fmt === 'hwp' || fmt === 'hwpx') return renderHangul(p.path, p.pages, maxW, p.password, signal);
  if (fmt === 'pdf') return renderPdf(p.path, p.pages, maxW, p.password, signal);
  if (fmt === 'image') return renderImage(p.path, p.pages, maxW);
  throw new Error('NO_LAYOUT: 이 형식은 쪽 모양 미리보기가 없습니다. 글 보기로 확인하세요.');
}

async function renderHangul(path: string, spec: string | undefined, maxW: number, password: string | undefined, signal?: AbortSignal) {
  const wanted = parsePageSpec(spec);
  if (spec?.trim() && !wanted.length) throw new Error('쪽 번호를 "1-3,5"처럼 적으세요.');
  const buf = await readFile(path);
  const r = await renderDocument(buf, {
    format: 'png',
    pages: wanted.length ? wanted.slice(0, MAX_PAGES).join(',') : `1-${DEFAULT_PAGES}`,
    maxWidthPx: maxW,
    password,
  }).catch((err: unknown) => {
    // kordoc 렌더(4.21.18)는 암호 HWPX 를 풀지 못하고 영어 XML 오류를 낸다. 화면은 NO_LAYOUT 을 보고 글 보기로 넘어간다
    logger.warn(`[render_pages] kordoc 렌더 실패: ${err instanceof Error ? err.message : String(err)}`);
    throw new Error(`NO_LAYOUT: ${password ? '암호가 걸린 문서는' : '이 문서는'} 쪽 모양 미리보기를 만들지 못했습니다. 글 보기로 확인하세요.`);
  });
  signal?.throwIfAborted();
  const pages: PagePreview[] = [];
  for (const a of r.assets) {
    if (!a.page || !Buffer.isBuffer(a.data)) continue;
    const size = r.scene.pages.find((sp) => sp.page === a.page);
    pages.push({ page: a.page, width: pt(size?.width ?? 0), height: pt(size?.height ?? 0), data_url: dataUrl('image/png', a.data) });
  }
  return { page_count: r.scene.pages.length, pages };
}

async function renderPdf(path: string, spec: string | undefined, maxW: number, password: string | undefined, signal?: AbortSignal) {
  const doc = await openPdf(new Uint8Array(await readFile(path)), password);
  try {
    const count = doc.getPageCount();
    const wanted = spec?.trim() ? parsePageSpec(spec, count) : Array.from({ length: Math.min(DEFAULT_PAGES, count) }, (_, i) => i + 1);
    if (!wanted.length) throw new Error(`고른 쪽이 문서에 없습니다. 이 문서는 ${count}쪽입니다.`);
    const pages: PagePreview[] = [];
    for (const n of wanted.slice(0, MAX_PAGES)) {
      signal?.throwIfAborted();
      // 그림이 너무 큰 쪽은 비워 둔다 (화면은 받지 못한 쪽을 빈 자리로 두고 다시 묻지 않는다)
      const r = await rasterPdfPage(doc, n, maxW).catch((err: unknown) => {
        if (!isHeavyPage(err)) throw err;
        logger.warn(`[render_pages] ${err instanceof Error ? err.message : err}`);
        return null;
      });
      if (r) pages.push({ page: n, width: pt(r.width), height: pt(r.height), data_url: dataUrl('image/png', r.data) });
    }
    return { page_count: count, pages };
  } finally {
    doc.destroy();
  }
}

/** 이미지 — width·height 는 원본 픽셀 */
/** 그림 한 장(여러 장 TIFF 는 장마다 한 쪽) */
async function renderImage(path: string, spec: string | undefined, maxW: number) {
  const sharp = (await import('sharp')).default;
  const buf = await readFile(path);
  const count = await tiffPages(buf);
  const wanted = spec?.trim() ? parsePageSpec(spec, count).filter((n) => n <= count) : Array.from({ length: Math.min(DEFAULT_PAGES, count) }, (_, i) => i + 1);
  if (!wanted.length) throw new Error(`고른 쪽이 그림에 없습니다. 이 그림은 ${count}장입니다.`);
  const pages: PagePreview[] = [];
  for (const n of wanted.slice(0, MAX_PAGES)) {
    const meta = await sharp(buf, { page: n - 1 }).metadata();
    const w = meta.width ?? 0;
    const h = meta.height ?? 0;
    const mime = meta.format === 'jpeg' ? 'image/jpeg' : meta.format === 'png' ? 'image/png' : meta.format === 'webp' ? 'image/webp' : '';
    const fits = mime && w <= maxW && (meta.orientation ?? 1) === 1;
    const data = fits ? buf : await sharp(buf, { page: n - 1 }).rotate().resize({ width: maxW, withoutEnlargement: true }).png().toBuffer();
    pages.push({ page: n, width: w, height: h, data_url: dataUrl(fits ? mime : 'image/png', data) });
  }
  return { page_count: count, pages };
}
