/** 파일 목록 펼치기(scan_paths)·문서 정보(doc_info)·큰 문서 표지(doc_weight) */

import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { DocInfo, DocWeight, FileEntry } from '../../types/rpc-contract.js';
import { DAMAGED, parseFailure } from '../errors.js';
import { parseBytes, parseWarnings } from '../converter/index.js';
import { unseenNoteOf } from '../converter/unseen.js';
import { pdfPageCount } from '../pdf-pages/work.js';
import { estimatePages, knowsPages } from '../render/rhwp.js';
import { kordocPageCount } from '../render/kordoc-preview.js';
import { formatOf, isJunkName, LAYOUT_FORMATS, PARSEABLE, tiffPages } from './format.js';
import { HEAVY_XML_BYTES, zipXmlBytesOfFile } from './zip-read.js';

const MAX_FILES = 2000;
const MAX_DEPTH = 12;

/** 파일·폴더 섞인 목록 → 지원 문서만 (폴더는 하위까지, 숨김·임시 파일 제외, 최대 2,000개).
 *  accept: 이 형식만 files 에 담아 상한에 세고, 나머지 지원 문서는 rejected(경로, 2,000개까지)로. 우리 기관 문서 모음은 한글 문서만 받는데
 *  PDF 2,000개가 먼저 차면 뒤 폴더의 한글 문서를 하나도 못 넣었다.
 *  pictures: 그림 도구(크기·용량·한글로)만 받는 BMP 도 그림으로 담는다. 문서로는 읽지 못하므로 그림 도구가 있는 여러 파일 화면만 준다 */
export async function scanPaths(paths: string[], accept?: (format: FileEntry['format']) => boolean, pictures = false): Promise<{ files: FileEntry[]; skipped: number; truncated?: boolean; rejected?: string[] }> {
  const files: FileEntry[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  /** 상한(2,000개)에 걸려 문서가 더 있는데도 담지 못했다. 말없이 빼면 찾기는 "없습니다"로, 수합은 일부만으로 끝난다 */
  let truncated = false;
  const rejected: string[] = [];
  const kindOf = (path: string) => (pictures && /\.bmp$/i.test(path) ? 'image' : formatOf(path));

  const addFile = (path: string, st: { size: number; mtimeMs: number } | null) => {
    const format = kindOf(path);
    if (format === 'unknown' || isJunkName(basename(path))) {
      skipped++;
      return;
    }
    if (accept && !accept(format)) {
      if (rejected.length < MAX_FILES && !rejected.includes(path)) rejected.push(path);
      return;
    }
    if (files.length >= MAX_FILES) {
      if (!seen.has(path)) truncated = true;
      return;
    }
    if (seen.has(path)) return;
    seen.add(path);
    files.push({ path, name: basename(path), size: st?.size ?? 0, format, ...(st ? { modified: Math.round(st.mtimeMs) } : {}) });
  };

  /** 너무 깊어 담지 않는 폴더에 다룰 문서가 있나 (빈 폴더·다루지 않는 파일만이면 빠진 것이 없다). 항목 500개까지 보고, 넘으면 있다고 본다 */
  const hasDocs = async (dir: string, budget = { n: 500 }): Promise<boolean> => {
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (--budget.n < 0) return true;
      if (isJunkName(e.name) || e.name === 'node_modules' || e.isSymbolicLink()) continue;
      if (e.isFile() && kindOf(join(dir, e.name)) !== 'unknown') return true;
      if (e.isDirectory() && (await hasDocs(join(dir, e.name), budget))) return true;
    }
    return false;
  };

  const walk = async (dir: string, depth: number): Promise<void> => {
    // 너무 깊은 폴더도 "더 있다"로 알린다: 말없이 빼면 찾기·수합·폴더 합치기가 일부 문서만으로 끝났다
    if (depth > MAX_DEPTH) {
      if (await hasDocs(dir)) truncated = true;
      return;
    }
    // 상한에 닿았으면 더 훑지 않는다. 남은 폴더에 무엇이 있는지는 모르므로 "더 있다"로 알린다
    if (files.length >= MAX_FILES) { truncated = true; return; }
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    entries.sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    for (const e of entries) {
      if (isJunkName(e.name) || e.name === 'node_modules' || e.isSymbolicLink()) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) await walk(p, depth + 1);
      else if (e.isFile()) addFile(p, await stat(p).catch(() => null));
    }
  };

  for (const p of paths) {
    const st = await stat(p).catch(() => null);
    if (!st) skipped++;
    else if (st.isDirectory()) await walk(p, 0);
    else if (st.isFile()) addFile(p, st);
  }
  return { files, skipped, ...(truncated ? { truncated: true } : {}), ...(accept ? { rejected } : {}) };
}

/** 상한에 걸렸을 때 화면·도구 결과에 싣는 말 */
export const TOO_MANY_FILES = `문서가 ${MAX_FILES.toLocaleString('ko-KR')}개를 넘거나 폴더가 ${MAX_DEPTH}단계보다 깊어 일부만 다뤘습니다. 나머지는 폴더를 나눠 다시 하세요.`;

/** PDF 는 다 읽으면 느려서(300쪽 12초) 고르게 흩은 6쪽만 읽어 OCR 필요 여부를 본다 */
function samplePages(count: number): string {
  const picks = new Set([1, 2, Math.ceil(count / 4), Math.ceil(count / 2), Math.ceil((count * 3) / 4), count]);
  return [...picks].filter((n) => n >= 1 && n <= count).sort((a, b) => a - b).join(',');
}

/** 풀린 본문이 아주 큰 문서인가: 문서를 읽지 않고 ZIP 끝의 목록만 본다 (HWPX·DOCX 같은 ZIP 문서만. HWP 는 풀린 크기를 미리 알 수 없어 늘 아니다).
 *  화면이 무거운 일을 시작할 때 "메모리를 많이 씁니다"를 알리는 데 쓴다. 못 읽는 파일은 아니라고 답한다(그 까닭은 실제 기능이 알린다) */
export async function docWeight(path: string): Promise<DocWeight> {
  return { heavy: (await zipXmlBytesOfFile(path)) >= HEAVY_XML_BYTES };
}

/** exact_pages 가 조판으로 다시 세는 어림 쪽 수 상한 (쪽 찾기도 3,000쪽 넘는 어림은 하지 않는다) */
const MAX_EXACT_PAGES = 3000;

export async function docInfo(path: string, password?: string, exactPages = false, signal?: AbortSignal): Promise<DocInfo> {
  const st = await stat(path);
  if (!st.isFile()) throw new Error('파일이 아닙니다. 파일을 고르세요.');
  const format = formatOf(path);
  const info: DocInfo = {
    path,
    name: basename(path),
    size: st.size,
    // scan_paths 의 modified 와 같은 반올림 ms (소수 그대로면 바뀌지 않은 파일도 창으로 돌아올 때마다 다시 읽었다)
    mtime_ms: Math.round(st.mtimeMs),
    format,
    encrypted: false,
    needs_ocr: format === 'image',
    has_layout: LAYOUT_FORMATS.has(format),
    editable: format === 'hwpx',
    warnings: [],
  };
  // 여러 장 TIFF(스캐너·팩스)는 장 수를 쪽 수로. 못 읽는 그림은 예전처럼 1 (미리보기·글 읽기가 까닭을 알린다)
  if (format === 'image') return { ...info, page_count: await tiffPages(await readFile(path)).catch(() => 1) };
  if (!PARSEABLE.has(format)) return info;

  const buf = await readFile(path);
  const locked = (msg: string): DocInfo => ({ ...info, encrypted: true, editable: false, warnings: [msg] });
  let pages: string | undefined;
  if (format === 'pdf') {
    try {
      // 쪽 수는 작업자(pdf-work)의 PDFium 으로: 엔진 스레드에서 열면 WASM 힙이 원본을 품고 줄지 않았다
      pages = samplePages(await pdfPageCount(path, password, signal));
    } catch (err) {
      if (signal?.aborted) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      if (/암호/.test(msg)) return locked(msg);
    }
  }
  // 큰 문서(압축을 푼 XML 30MB~ 등)는 작업자 스레드에서 (parseBytes): 엔진 스레드에서 바로 읽으면 200KB HWPX 하나에 RSS 1.26GB
  const r = await parseBytes(buf, { filePath: path, password, pages, images: false, ocr: false });
  if (!r.success) {
    if (r.code === 'ENCRYPTED') {
      return locked(password ? '암호가 맞지 않습니다. 다시 확인하세요.' : '암호가 걸린 문서입니다. 암호를 넣으면 열 수 있습니다.');
    }
    if (r.code === 'DRM_PROTECTED') return { ...locked('한컴 문서보안(DRM)이 걸린 문서라 열 수 없습니다.'), has_layout: false };
    // 확장자로는 읽을 수 있는 형식인데 내용을 못 알아봤다(형식 모름·구역 없음·까닭 없는 읽기 실패):
    // 다른 형식이 아니라 깨졌거나 저장이 덜 된 파일. kordoc 은 까닭을 모르는 오류를 '문서 처리 중 오류가 발생했습니다' 로만 준다
    // (4.24.82 부터 PDF 엔진이 못 연 PDF 는 'PDF 파일을 읽을 수 없습니다')
    if (r.code === 'UNSUPPORTED_FORMAT' || r.code === 'NO_SECTIONS' || (r.code === 'PARSE_ERROR' && /^(문서 처리 중 오류가 발생했습니다|PDF 파일을 읽을 수 없습니다)/.test(r.error ?? ''))) throw new Error(DAMAGED);
    throw parseFailure(r, !!password);
  }
  const unseen = await unseenNoteOf(r, () => buf);
  const m = r.metadata;
  const quality = r.pageQuality ?? [];
  const counted = m?.pageCount ?? r.pageCount;
  // 한글 문서의 쪽 수는 한글이 저장해 둔 줄 배치로 센다(pageMode layout). 줄 배치가 없으면(앱이 만든 문서·다른 프로그램 저장본)
  // kordoc 4.26.4 부터 줄을 다시 짜서 센다(reflow, exact_pages 의 조판과 같은 쪽 수). 아주 큰 문서는 다시 짜지 않고 구역 수(section)를 주므로 어림이다
  let estimated = (format === 'hwp' || format === 'hwpx') && !knowsPages(m?.pageMode);
  const est = estimated ? estimatePages(counted ?? 0, r.markdown ?? '') : null;
  let pageCount = est ?? counted;
  let laid = 0;
  // 어림이면 부른 쪽이 원할 때(exact_pages: 편집기 열기 전 1,000쪽 묻기) kordoc 조판으로 센다. 3,000쪽 넘는 어림은 조판하지 않는다
  if (estimated && exactPages && (pageCount ?? 0) <= MAX_EXACT_PAGES) {
    // 조판이 실패하면 어림 그대로 (멈춤만 그대로 던진다)
    try { laid = await kordocPageCount(new Uint8Array(buf), password, signal); } catch { signal?.throwIfAborted(); }
    if (laid) { pageCount = laid; estimated = false; }
  }
  return {
    ...info,
    page_count: pageCount,
    ...(estimated ? { page_estimated: true } : {}),
    title: m?.title || undefined,
    author: m?.author || undefined,
    created: m?.createdAt,
    modified: m?.modifiedAt,
    encrypted: !!password,
    editable: info.editable && !password,
    ...(unseen ? { unseen } : {}),
    needs_ocr: format === 'pdf' && quality.length > 0 && quality.filter((q) => q.needsOcr).length * 2 >= quality.length,
    // 안내 글은 글 양으로 쪽 수를 바꿨을 때만 (앱이 만든 짧은 문서마다 붙이지 않는다)
    warnings: [...(est && !laid ? ['쪽 수는 글 양으로 어림잡은 값입니다(한글에서 저장하지 않은 문서).'] : []), ...parseWarnings(r)].slice(0, 10),
  };
}
