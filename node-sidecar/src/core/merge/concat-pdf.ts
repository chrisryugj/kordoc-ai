/** PDF 유틸 — 병합 + 분리 */

import { readFile, mkdir, access, stat } from 'node:fs/promises';
import { dirname, basename, extname, join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { assertPageSpec, parsePageSpec } from '../render/index.js';
import { sendProgress } from '../../infra/progress.js';
import { logger } from '../../infra/logger.js';
import type { MergeFailure, MergeFilesParams, MergeFilesResult } from './types.js';
import { atomicWriteFile } from '../files/io.js';
import { dropPartial, resultDir, stemOf } from '../output/index.js';
import { loadPdf, securedNote } from '../export/index.js';
import { errorText } from '../errors.js';
import { lossNote, saveCopied, type PdfLoss } from '../export/pdf-safe.js';
import { checkPageTree, MAX_WORK_BYTES, pdfTooBig, tooManyPagesOutside } from '../pdf-pages/tree.js';

/** 여러 PDF를 하나로 병합 */
export async function concatPdf(
  params: MergeFilesParams,
  signal: AbortSignal,
): Promise<MergeFilesResult> {
  const { files, output_path } = params;
  const failedFiles: string[] = [];
  // 못 넣은 까닭 (안 주면 "읽지 못했습니다" 한 문장으로만 보여 손상된 쪽 목록·쪽 수 상한 안내가 묻혔다)
  const failed: MergeFailure[] = [];
  const secured: string[] = [];
  const lost: Record<PdfLoss, string[]> = { bookmarks: [], signature: [] };
  const merged = await PDFDocument.create();

  logger.info(`[concat-pdf] ${files.length}개 PDF 병합 시작`);

  for (let i = 0; i < files.length; i++) {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');

    sendProgress({
      current: i + 1,
      total: files.length,
      message: `PDF 합치는 중 ${i + 1}/${files.length}: ${basename(files[i])}`,
    });

    try {
      const buffer = await readFile(files[i]);
      const gone: PdfLoss[] = [];
      const doc = await loadPdf(buffer, { signal, copy: true, onSecured: () => secured.push(basename(files[i])), onLost: (k) => gone.push(k) });
      const pages = await merged.copyPages(doc, doc.getPageIndices());
      for (const page of pages) merged.addPage(page);
      for (const k of gone) lost[k].push(basename(files[i]));
    } catch (err) {
      failedFiles.push(files[i]);
      failed.push({ path: files[i], error: errorText(err) });
      // 로그에는 파일 이름만 (MCP 엔진의 stderr 는 AI 프로그램 로그에 남는다). 파일 오류 원문에도 전체 경로가 들어 다듬은 문장으로
      logger.warn(`[concat-pdf] 실패: ${basename(files[i])}: ${errorText(err)}`);
    }
  }

  if (merged.getPageCount() === 0) throw new Error(`합칠 수 있는 PDF 파일이 없습니다. ${failed[0]?.error ?? ''}`.trim());

  await mkdir(dirname(output_path), { recursive: true });
  const outputBytes = await saveCopied(merged);
  await atomicWriteFile(output_path, outputBytes);

  logger.info(`[concat-pdf] done → ${basename(output_path)} (${outputBytes.length} bytes, ${merged.getPageCount()} pages, ${failedFiles.length}개 실패)`);

  const warnings = [
    ...(secured.length ? [securedNote(secured)] : []),
    ...(['bookmarks', 'signature'] as const).filter((k) => lost[k].length).map((k) => lossNote(k, lost[k])),
  ];
  return {
    success: true,
    output_path,
    file_count: files.length,
    total_length: outputBytes.length,
    failed_files: failedFiles,
    failed,
    ...(warnings.length ? { warnings } : {}),
  };
}

/** PDF를 페이지별로 분리 */
export interface SplitPdfParams {
  file: string;
  output_dir: string;
  /** 분리 방식: 'each' = 1페이지씩, 'range' = 범위 지정 */
  mode?: 'each' | 'range';
  /** range 모드: "1-3,5,7-10" 형식 */
  ranges?: string;
}

export interface SplitPdfResult {
  success: boolean;
  /** 실제로 쓴 폴더 (전에 나눈 결과가 있으면 (2) 폴더) */
  output_dir: string;
  output_files: string[];
  total_pages: number;
  /** 보안 설정 PDF 라 쪽을 그림으로 나눴다 (글자 찾기·복사 안 됨), 책갈피·전자서명을 잃었다 */
  notice?: string;
}

/** 쉼표로 나눈 조각마다 한 묶음(0-based 쪽). "7-" 는 끝까지, "1~3" 도 범위. 읽지 못한 조각은 오류
 *  (말없이 버리면 "7-" 로 쪽 빼기를 했을 때 한 쪽도 안 뺀 원본 사본을 성공으로 냈다) */
function parseRanges(rangeStr: string, maxPage: number): number[][] {
  assertPageSpec(rangeStr);
  return rangeStr.split(/[,，、]/).map((s) => s.trim()).filter(Boolean).map((part) => {
    const pages = parsePageSpec(part, maxPage).filter((p) => p <= maxPage).map((p) => p - 1);
    // 문서에 없는 쪽("15"·"0")·거꾸로 적은 범위("5-3")도 말없이 빼지 않는다
    if (!pages.length) throw new Error(`쪽 "${part}"이(가) 이 문서(${maxPage}쪽)에 없습니다. 1부터 ${maxPage} 사이로, 범위는 작은 쪽을 앞에 적으세요.`);
    return pages;
  });
}

/** PDF 페이지 수 조회 */
export async function getPdfPageCount(filePath: string): Promise<{ page_count: number }> {
  const buffer = await readFile(filePath);
  const doc = await PDFDocument.load(buffer);
  checkPageTree(doc, tooManyPagesOutside);
  return { page_count: doc.getPageCount() };
}

/** PDF 페이지 추출 — include/exclude 모드 */
export interface ExtractPdfPagesParams {
  file: string;
  output_path: string;
  /** 페이지 지정: "1,3,5-7" 형식 */
  pages: string;
  /** include: 지정 페이지만 추출, exclude: 지정 페이지 제외 */
  mode?: 'include' | 'exclude';
}

export interface ExtractPdfPagesResult {
  success: boolean;
  output_path: string;
  extracted_pages: number;
  total_pages: number;
  /** 쪽을 그림으로 넣었다, 책갈피·전자서명을 잃었다 */
  notice?: string;
}

export async function extractPdfPages(
  params: ExtractPdfPagesParams,
  signal: AbortSignal,
): Promise<ExtractPdfPagesResult> {
  const { file, output_path, pages, mode = 'include' } = params;
  const buffer = await readFile(file);
  const notes: string[] = [];
  const srcDoc = await loadPdf(buffer, { signal, copy: true, onSecured: () => notes.push(securedNote([basename(file)])), onLost: (k) => notes.push(lossNote(k, [basename(file)])) });
  const totalPages = srcDoc.getPageCount();

  // 지정된 페이지 인덱스 파싱 (0-based)
  const specified = new Set<number>();
  for (const group of parseRanges(pages, totalPages)) {
    for (const idx of group) specified.add(idx);
  }

  // include: 지정 페이지만, exclude: 지정 페이지 제외
  const targetIndices = mode === 'include'
    ? [...specified].sort((a, b) => a - b)
    : Array.from({ length: totalPages }, (_, i) => i).filter(i => !specified.has(i));

  if (targetIndices.length === 0) {
    throw new Error(mode === 'include'
      ? '뽑을 쪽이 없습니다'
      : '빼고 나면 남는 쪽이 없습니다');
  }

  signal.throwIfAborted();

  const doc = await PDFDocument.create();
  const copiedPages = await doc.copyPages(srcDoc, targetIndices);
  for (const page of copiedPages) doc.addPage(page);

  await mkdir(dirname(output_path), { recursive: true });

  // 파일 존재 시 넘버링 추가하여 덮어쓰기 방지
  let finalPath = output_path;
  const dir = dirname(output_path);
  const ext = extname(output_path);
  const stem = basename(output_path, ext);
  let n = 1;
  while (await access(finalPath).then(() => true, () => false)) {
    n++;
    finalPath = join(dir, `${stem}(${n})${ext}`);
  }

  const outputBytes = await saveCopied(doc);
  await atomicWriteFile(finalPath, outputBytes);

  logger.info(`[extract-pdf] ${basename(file)} → ${basename(finalPath)} (${targetIndices.length}/${totalPages}p, ${mode})`);

  return {
    success: true,
    output_path: finalPath,
    extracted_pages: targetIndices.length,
    total_pages: totalPages,
    ...(notes.length ? { notice: notes.join(' ') } : {}),
  };
}

export async function splitPdf(
  params: SplitPdfParams,
  signal: AbortSignal,
): Promise<SplitPdfResult> {
  const { file, mode = 'each', ranges } = params;
  // 쪽 나누기는 원본을 통째로 엔진 메모리에 든다: PDF 작업 화면과 같은 상한 (2GB 넘는 파일은 영어 오류였다)
  const size = (await stat(file)).size;
  if (size > MAX_WORK_BYTES) throw new Error(pdfTooBig(size));
  const buffer = await readFile(file);
  // 보안 설정만 걸린 PDF(발급 서류)는 쪽 그림으로 바꿔 나눈다 — 합본·PDF 작업 화면과 같게
  const notes: string[] = [];
  const srcDoc = await loadPdf(buffer, { signal, copy: true, onSecured: () => notes.push(securedNote([basename(file)])), onLost: (k) => notes.push(lossNote(k, [basename(file)])) });
  const totalPages = srcDoc.getPageCount();
  const outputFiles: string[] = [];
  // 맥 경로의 자소 갈라진 이름은 완성형으로, 대문자 .PDF 도 뺀다
  const baseName = stemOf(file);

  // 전에 나눈 결과가 든 폴더면 덮어쓰지 않고 (2) 폴더에
  const folder = resultDir(params.output_dir);
  const output_dir = folder.path;

  logger.info(`[split-pdf] ${basename(file)} (${totalPages}p) → ${mode} 모드`);

  try {
    if (mode === 'range' && ranges) {
      const groups = parseRanges(ranges, totalPages);
      for (let gi = 0; gi < groups.length; gi++) {
        if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
        const doc = await PDFDocument.create();
        const pages = await doc.copyPages(srcDoc, groups[gi]);
        for (const page of pages) doc.addPage(page);
        const outPath = join(output_dir, `${baseName}_${gi + 1}.pdf`);
        await atomicWriteFile(outPath, await saveCopied(doc), false);
        outputFiles.push(outPath);
      }
    } else {
      for (let i = 0; i < totalPages; i++) {
        if (signal.aborted) throw new DOMException('Aborted', 'AbortError');

        sendProgress({
          current: i + 1,
          total: totalPages,
          message: `PDF 나누는 중 ${i + 1}/${totalPages}쪽`,
        });

        const doc = await PDFDocument.create();
        const [page] = await doc.copyPages(srcDoc, [i]);
        doc.addPage(page);
        const outPath = join(output_dir, `${baseName}_p${String(i + 1).padStart(3, '0')}.pdf`);
        await atomicWriteFile(outPath, await saveCopied(doc), false);
        outputFiles.push(outPath);
      }
    }
  } catch (err) {
    // 멈추거나 쓰다 실패하면 반쯤 만든 조각을 남기지 않는다
    await dropPartial(outputFiles);
    folder.release(true);
    throw err;
  }
  folder.release(false);

  logger.info(`[split-pdf] done → ${outputFiles.length}개 파일`);

  return {
    success: true,
    output_dir,
    output_files: outputFiles,
    total_pages: totalPages,
    ...(notes.length ? { notice: notes.join(' ') } : {}),
  };
}
