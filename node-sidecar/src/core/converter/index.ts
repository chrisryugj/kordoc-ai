/** 문서 읽기·변환 — 문서 기능 공용 parseDoc + convert·convert_batch
 *
 * parseDoc: 파일 → kordoc ParseSuccess (실패는 사람이 읽을 오류로 throw). md·txt·csv 는 글 그대로.
 * convert: 형식 md·html·json·chunks·txt(마크다운 표시를 걷은 글, 표는 탭), save=false 면 저장 없이 content 만.
 * 그림은 CLI 와 같은 자리(`images/<문서 이름>/`)에 저장하고 본문 참조를 그 경로로 고친다.
 */

import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, rmdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { blocksToChunks, blocksToMarkdown, parse, renderHtml, type IRBlock, type ParseOptions, type ParseResult, type ParseSuccess } from 'kordoc';
import iconv from 'iconv-lite';
import type { BatchItemResult, ConvertParams, ConvertResult } from '../../types/rpc-contract.js';
import { getSettings } from '../../infra/config.js';
import { progressScope, sendProgress } from '../../infra/progress.js';
import { registerJob, runJob } from '../../infra/worker.js';
import { cleanMessage, DAMAGED, errorText, IMAGE_DAMAGED, parseFailure } from '../errors.js';
import { csvDelimiter, parseCsv } from '../excel/csv.js';
import { formatOf, TEXT_FORMATS } from '../files/format.js';
import { atomicWriteFile } from '../files/io.js';
import { zipXmlBytes } from '../files/zip-read.js';
import { batchOutput, claimDir, outputFile, stemOf } from '../output/index.js';
import { assertPageSpec, kordocPages } from '../render/index.js';
import { markdownToPlain } from './plain.js';
import { plainTextMarkdown, textBlocks } from './text-blocks.js';
import { unseenNoteOf } from './unseen.js';
import { gatedOcr } from '../ocr/models.js';

export type OcrMode = 'auto' | 'force' | 'off';

export interface ParseDocOptions {
  password?: string;
  pages?: string;
  /** 생략하면 설정(convert.ocr) */
  ocr?: OcrMode;
  images?: boolean;
  plain?: boolean;
  htmlTables?: boolean;
  /** 원본 표 구조 그대로 (패치·양식 경로) */
  keepLayout?: boolean;
  /** 브라우저가 못 그리는 그림(BMP·TIFF 등)만 PNG 로 바꾼다 — 브라우저로 그리는 PDF·HTML·마크다운용. 글(markdown)과 images 만 맞춘다(blocks 는 그대로) */
  drawableImages?: boolean;
  /** PDF 그림 블록을 쪽 끝이 아니라 읽는 차례 제자리에 ("flow") */
  imagePlacement?: ParseOptions['imagePlacement'];
  /** XLSX 백분율 서식 칸을 엑셀 화면처럼 "85.5%" 로 (끄면 0.855) */
  xlsxPercent?: boolean;
  /** 주면 쪽 진행률을 알림으로 보낸다 */
  progressLabel?: string;
  signal?: AbortSignal;
}

/** auto 는 kordoc 기본(캐시에 모델이 있으면 필요한 쪽만, 내려받지 않음) */
function ocrOption(mode: OcrMode): ParseOptions['ocr'] {
  return mode === 'force' ? 'force' : mode === 'off' ? false : undefined;
}

/** UTF-8 이 아니면 CP949(엑셀이 저장한 CSV 등)로.
 * Node 의 euc-kr 디코더는 CP949 확장 한글(똠·햏 등 EUC-KR 2350자 밖)을 깨뜨려서 iconv-lite 로 읽는다. */
export function decodeText(buf: Uint8Array): string {
  // 엑셀 "유니코드 텍스트"·메모장 UTF-16 저장본 (BOM 으로 안다)
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf.subarray(2));
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf.subarray(2));
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    text = iconv.decode(buf, 'cp949');
  }
  return text.replace(/^﻿/, '');
}

export async function readTextFile(path: string): Promise<string> {
  return decodeText(await readFile(path));
}

/** 글 파일(.txt) → 마크다운: 줄마다 한 문단, 마크다운 기호는 글자로.
 *  그대로 넘기면 "# 3층 회의실" 이 제목, "*중요*" 가 기울임(별표가 사라짐), "| 칸 | 나눔 |" 이 표가 되고 줄이 한 문단으로 붙었다 */
export function textAsMarkdown(text: string): string {
  return text.split(/\r?\n/).map((l) => l.trimEnd().replace(/[\\`*_{}[\]()#+\-.!|<>~$]/g, '\\$&')).join('\n\n');
}

/** CSV 는 글은 그대로 두고 표 블록도 만든다 (명부 고르기·표 뽑기가 blocks 의 표를 찾는다) */
function csvBlocks(text: string): IRBlock[] {
  // 탭·세미콜론 CSV 도 (쉼표로만 읽어 "1,000" 같은 금액이 칸 둘로 쪼개져 한글 표에 들어갔다)
  const grid = parseCsv(text, csvDelimiter(text)).filter((r) => r.some((c) => c.trim()));
  if (!grid.length) return [];
  // 펼쳐 넘기면(Math.max(...)) 약 12.5만 줄 넘는 CSV 에서 RangeError
  const cols = grid.reduce((m, r) => Math.max(m, r.length), 0);
  const cells = grid.map((r) => Array.from({ length: cols }, (_, i) => ({ text: r[i] ?? '', colSpan: 1, rowSpan: 1 })));
  return [{ type: 'table', table: { rows: grid.length, cols, cells, hasHeader: grid.length > 1 } }];
}

registerJob('parse', ({ buf, opts }: { buf: Uint8Array; opts: ParseOptions }, port) => {
  const stop = new AbortController();
  void port.next().then(() => stop.abort());
  return parse(Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength), { ...opts, signal: stop.signal, onProgress: (current, total) => port.send({ current, total }) });
});

type Progress = (current: number, total: number) => void;

/** 작업자 스레드에서 kordoc 으로 읽기 (취소하면 작업자를 끝낸다. 글자를 읽을 수 있는 PDF·그림은 읽던 쪽을 마친 뒤에) */
export async function parseInWorker(buf: Uint8Array, opts: Omit<ParseOptions, 'onProgress'>, onProgress?: Progress, signal?: AbortSignal): Promise<ParseResult> {
  const o = await gatedOcr(opts);
  const zipOrOle = (buf[0] === 0x50 && buf[1] === 0x4b) || (buf[0] === 0xd0 && buf[1] === 0xcf);
  return runJob<ParseResult>('parse', { buf, opts: o }, { signal, windDown: o.ocr !== false && !zipOrOle, onMessage: (m: { current: number; total: number }) => onProgress?.(m.current, m.total) }).result;
}

/** kordoc 으로 읽기. 큰 PDF(3MB~)·아주 큰 파일(30MB~)은 작업자 스레드에서 (infra/worker: 800쪽 PDF 를 읽는 20초 동안 엔진이 멈추고 취소도 못 받았다).
 *  ZIP 꼴(HWPX·DOCX·XLSX·PPTX)은 압축을 푼 XML 크기로 잰다: 200KB HWPX 의 XML 이 43MB 라 엔진 스레드에서 읽는 동안 RSS 1.26GB 였다.
 *  OCR 옵션은 gatedOcr 를 거친다(kordoc 이 손글씨 모델을 관문 밖에서 받지 않게) */
export async function parseBytes(buf: Buffer, opts: Omit<ParseOptions, 'onProgress'>, onProgress?: Progress, signal?: AbortSignal): Promise<ParseResult> {
  const pdf = buf.subarray(0, 5).toString('latin1') === '%PDF-';
  if (buf.length >= (pdf ? 3 : 30) * 1024 * 1024 || zipXmlBytes(buf) >= 30 * 1024 * 1024) return parseInWorker(buf, opts, onProgress, signal);
  // 멈춤 신호는 kordoc 에도 넘긴다(4.25.72~: 쪽·구역·시트 사이에서 멈춘다). 진행 알림이 없는 형식도 도중에 멈춘다
  return parse(buf, { ...(await gatedOcr(opts)), signal, onProgress: (current, total) => { signal?.throwIfAborted(); onProgress?.(current, total); } });
}

export async function parseDoc(path: string, opts: ParseDocOptions = {}): Promise<ParseSuccess> {
  const { signal } = opts;
  signal?.throwIfAborted();
  assertPageSpec(opts.pages);
  if (TEXT_FORMATS.has(formatOf(path))) {
    const markdown = await readTextFile(path);
    return { success: true, fileType: 'unknown', markdown, blocks: formatOf(path) === 'csv' ? csvBlocks(markdown) : [] };
  }
  const buf = await readFile(path);
  signal?.throwIfAborted();
  const label = opts.progressLabel;
  const base: Omit<ParseOptions, 'onProgress'> = {
    filePath: path,
    pages: opts.pages?.trim() ? kordocPages(opts.pages) : undefined,
    password: opts.password,
    ocr: ocrOption(opts.ocr ?? getSettings().convert.ocr),
    images: opts.images,
    plain: opts.plain,
    htmlTables: opts.htmlTables,
    layoutTables: opts.keepLayout ? 'keep' : undefined,
    // 서식 경로(keepLayout)는 표 오른쪽 끝의 빈 입력 칸도 지킨다: 잘리면 "성명 | (빈칸)" 양식의 칸이 칸 목록에서 빠졌다(결재문서 206건 중 54건 94칸)
    ...(opts.keepLayout ? { keepTrailingEmptyCols: true } : {}),
    imagePlacement: opts.imagePlacement,
    ...(opts.xlsxPercent ? { xlsxPercent: true } : {}),
  };
  const r = await parseBytes(buf, base, (current, total) => {
    if (label) sendProgress({ current, total, message: `${label} ${current}/${total}쪽` });
  }, signal);
  signal?.throwIfAborted();
  // 이름은 읽는 형식(그림·한글·PDF…)인데 내용을 못 알아보면 손상된 파일이다: "지원하지 않는 형식… 그림 파일을 넣으세요" 는
  // 그림 파일(깨진 .png)을 넣은 사람에게 맞지 않는 안내였다
  if (!r.success && r.code === 'UNSUPPORTED_FORMAT' && formatOf(path) !== 'unknown') {
    throw new Error(formatOf(path) === 'image' ? IMAGE_DAMAGED : DAMAGED);
  }
  if (!r.success) throw parseFailure(r, !!opts.password);
  return opts.drawableImages && opts.images ? withDrawableImages(r, buf, base, signal) : r;
}

/** 브라우저가 그리는 그림 형식 */
const DRAWABLE = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml']);

/** 브라우저가 못 그리는 그림(BMP·TIFF 등)만 PNG 로 바꿔 끼운다.
 *  엔진의 imageFormat 은 모든 그림을 바꿔 JPEG 사진까지 무손실 PNG 로 부풀린다(사진 문서가 몇 배로 커진다).
 *  못 그리는 그림이 있을 때만 같은 옵션으로 한 번 더 읽어(그림 차례가 같다) 그 그림의 이름·바이트만 가져온다. 못 바꾼 그림(WMF 등)은 그대로 */
async function withDrawableImages(r: ParseSuccess, buf: Buffer, base: Omit<ParseOptions, 'onProgress'>, signal?: AbortSignal): Promise<ParseSuccess> {
  const images = r.images ?? [];
  if (images.every((i) => DRAWABLE.has(i.mimeType))) return r;
  const again = await parseBytes(buf, { ...base, imageFormat: 'png' }, undefined, signal).catch((err) => { if (signal?.aborted) throw err; return null; });
  const png = again?.success ? again.images ?? [] : [];
  if (png.length !== images.length) return r;
  let markdown = r.markdown;
  images.forEach((img, i) => {
    const p = png[i];
    if (DRAWABLE.has(img.mimeType) || !DRAWABLE.has(p.mimeType)) return;
    if (p.filename !== img.filename) markdown = markdown.split(`(${img.filename})`).join(`(${p.filename})`).split(`"${img.filename}"`).join(`"${p.filename}"`);
    Object.assign(img, { filename: p.filename, data: p.data, mimeType: p.mimeType });
  });
  return { ...r, markdown };
}

/** 이 호출이 kordoc 에 OCR 을 켜서 맡기나 (생략하면 설정 convert.ocr). auto 는 kordoc 에 OCR 을 켜지 않는다 */
export function ocrAsked(mode?: OcrMode): boolean {
  return (mode ?? getSettings().convert.ocr) === 'force';
}

/** 개발자용 말: 백틱, kordoc 명령, --옵션, 환경 변수 이름(KORDOC_MODEL_CACHE·OCR_FAILED 같은 대문자_이름), "ocr: true"·CLI */
const DEV_TEXT = /`|\bkordoc (?:models|--)|(?:^|\s)--[a-z]|\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b|ocr: true|\bCLI\b/;
/** OCR 을 못 돌린 까닭이 모델(없음·받기 막힘)일 때 */
const OCR_MODEL_CAUSE = /모델|model|폐쇄망|KORDOC_OFFLINE|KORDOC_MODEL_CACHE|다운로드|download|fetch failed|ENOTFOUND/i;
const OCR_NO_MODEL = '글자 읽기(OCR) 모델이 없어 스캔한 쪽의 글자를 읽지 못했습니다. 설정 › 엔진과 모델에서 모델을 넣은 뒤 다시 하세요.';
const OCR_NOT_RUN = '글자 읽기(OCR)를 실행하지 못했습니다. 설정 › 엔진과 모델에서 엔진 점검을 눌러 어디서 막히는지 확인하세요.';
const OCR_UNREAD = '스캔한 쪽의 글자를 읽지 못했습니다. 그림이 흐리거나 글자가 너무 작을 수 있습니다. 더 또렷하게 스캔해 다시 하세요.';
/** 한글 3.x 문서에서 kordoc 이 모르는 글자를 뺐을 때(4.26.11~): "HWP3 글자 4개는 뜻을 모르는 코드라 글에서 빠졌습니다 (0x21f9)" */
const HWP3_LOST = /^HWP3 글자 (\d+)개는 뜻을 모르는 코드/;
/** 글에 넣지 않은 차트·개체(4.26.45~): "문서에 든 차트 3개, 엑셀 개체 1개의 값은 결과에 없습니다. charts 옵션(--charts)을 켜면 …" */
const SKIPPED_VALUES = /^문서에 든 ((?:(?:, )?(?:차트|SmartArt|엑셀 개체) \d+개)+)의 값/;
/** "OLE 개체 2개의 내용은 읽지 않았습니다(옛 한글 차트, 다른 프로그램의 그림·수식·표). 원본에서 확인하세요" */
const SKIPPED_OBJECTS = /^OLE 개체 (\d+)개의 내용은 읽지 않았습니다/;

/** kordoc 경고 → 화면 문장.
 *  ocr: 이 호출이 OCR 을 켰나(ocrAsked). 켜지 않았으면 OCR 필요 경고는 "켜고 다시"로, 켰는데 못 읽었으면(NEEDS_OCR·OCR_FAILED)
 *  까닭(모델 없음·실행 못 함·글을 못 찾음)에 맞는 앱 안 할 일로. kordoc 은 이때 CLI 안내(`kordoc models --export`·KORDOC_MODEL_CACHE)를 싣는다.
 *  OCR 과 상관없는 경고라도 명령·환경 변수 이름이 든 문장은 뺀다.
 *  보이지 않는 글(INVISIBLE_TEXT, 4.26.11~)도 뺀다: 로고 옆 흰 글자의 기관 이름까지 곳마다 내서, convert 가 장식을 거른 한 줄(unseenNote)로 알린다.
 *  한글이 열지 않는 구역의 경고(4.26.13~)도 같은 코드라 그 한 줄에 넣는다 */
export function parseWarnings(r: ParseSuccess, ocr = false): string[] {
  // OCR 을 실제로 돌리다 실패했으면(자동 모드 포함) 켠 호출로 본다
  const tried = ocr || (r.warnings ?? []).some((w) => w.code === 'OCR_FAILED');
  const out = (r.warnings ?? []).flatMap((w) => {
    if (w.code === 'INVISIBLE_TEXT') return [];
    if (tried && (w.code === 'NEEDS_OCR' || w.code === 'OCR_FAILED')) {
      return [OCR_MODEL_CAUSE.test(w.message) ? OCR_NO_MODEL : /실행 불가/.test(w.message) ? OCR_NOT_RUN : OCR_UNREAD];
    }
    if (w.code === 'NEEDS_OCR' || /CLI|ocr: true/.test(w.message)) return ['글자 층이 없는 쪽(스캔)이 있습니다. 글자 읽기(OCR)를 켜고 다시 시도하세요.'];
    const lost = HWP3_LOST.exec(w.message);
    if (lost) return [`알아보지 못한 글자 ${lost[1]}개가 글에서 빠졌습니다. 한글에서 원본을 열어 빠진 글자를 확인하세요.`];
    const values = SKIPPED_VALUES.exec(w.message);
    if (values) return [`문서에 든 ${values[1]}의 값은 글로 옮기지 않았습니다. 필요한 값은 원본에서 확인하세요.`];
    const objects = SKIPPED_OBJECTS.exec(w.message);
    if (objects) return [`다른 프로그램으로 만들어 넣은 개체 ${objects[1]}개(그림·수식·표 등)는 글로 옮기지 못했습니다. 원본에서 확인하세요.`];
    return DEV_TEXT.test(w.message) ? [] : [cleanMessage(w.message)];
  });
  return [...new Set(out)];
}

const EXT: Record<NonNullable<ConvertParams['format']>, string> = { md: '.md', html: '.html', json: '.json', chunks: '.chunks.json', txt: '.txt' };

/** quiet: 일괄 변환 안(파일 단계 progressScope)이라 쪽 진행 글에 파일 이름을 빼고 "읽는 중 n/m쪽" 만 (바깥 단계 글에 파일 이름이 있다) */
export async function convert(p: ConvertParams & { path: string; save?: boolean; page_texts?: boolean }, signal?: AbortSignal, quiet = false): Promise<ConvertResult> {
  const format = p.format ?? 'md';
  const save = p.save !== false;
  const keepImages = save && p.images !== false && (format === 'md' || format === 'html' || format === 'json');
  const r = await parseDoc(p.path, {
    password: p.password,
    pages: p.pages,
    ocr: p.ocr,
    images: keepImages,
    // 마크다운·HTML 은 브라우저·미리보기 창이 그림을 그린다: 못 그리는 형식만 PNG 로, PDF 그림은 읽는 차례 제자리에
    drawableImages: format === 'md' || format === 'html',
    imagePlacement: 'flow',
    plain: format === 'txt',
    htmlTables: p.html_tables,
    keepLayout: p.keep_layout,
    // 저장하지 않는 읽기(글 보기·글자 세기)도 쪽 진행을 낸다: 큰 문서의 글 보기가 "글을 뽑는 중"만 보였다
    progressLabel: quiet ? '읽는 중' : `${basename(p.path)} 읽는 중`,
    signal,
  });

  // 멈췄으면 쓰지 않는다 (글 만들기가 끝난 뒤 온 멈춤에도 파일을 써서, 화면은 "대기"인데 결과가 생겼다)
  signal?.throwIfAborted();
  // 이름은 빈 파일로 잡는다(claim): 같은 이름 결과를 동시에 만드는 변환 둘이 한 이름을 골라 뒤 결과가 앞 결과를 덮었다
  const outPath = save ? outputFile({ output_dir: p.output_dir, source: p.path, name: stemOf(p.path) + EXT[format], claim: true }) : undefined;
  // 이름을 잡은 뒤의 어떤 실패에도 잡아 둔 결과 파일과 그림 폴더를 지운다: 쓰기 실패만 치웠더니, 그림 폴더를 만들 수 없을 때
  // (결과 폴더에 images 라는 파일이 있거나 images 폴더가 읽기 전용) 0바이트 결과 파일이 남았다
  let imgDir: string | undefined;
  let hadImages = true;
  try {
    const images = outPath ? (r.images ?? []) : [];
    const docStem = outPath ? stemOf(outPath).replace(/\.chunks$/, '') : stemOf(p.path);
    // 그림 폴더는 결과 파일과 따로 겹침을 피한다: 확장자만 다른 결과(보고서.md·보고서.html)가 images/보고서 를 같이 쓰면 뒤의 것이 앞 문서의 그림을 덮었다
    // 고르기만 하지 않고 만들면서 잡는다(claimDir): 같은 이름 문서를 md 와 html 로 함께 바꾸면 둘이 같은 폴더를 골라 한 문서의 그림이 다른 문서의 그림으로 덮였다
    hadImages = !!outPath && existsSync(join(dirname(outPath), 'images'));
    imgDir = outPath && images.length ? claimDir(join(dirname(outPath), 'images', docStem)) : undefined;
    const folder = imgDir ? basename(imgDir) : docStem;
    // 링크에서 뜻이 갈리는 글자(빈칸·괄호·#·%·?)만 바꾼다: 한글 이름은 메모장으로 열어도 읽히게 그대로
    // encodeURIComponent 는 괄호를 바꾸지 않아 직접 적는다(짝 없는 ")" 에서 마크다운 링크 주소가 끊겼다: "붙임1) 계획")
    const link = `images/${folder.replace(/[ ()#%?]/g, (ch) => ({ '(': '%28', ')': '%29' } as Record<string, string>)[ch] ?? encodeURIComponent(ch))}/`;
    const linked = (t: string) => (images.length
      ? t.replace(/!\[image\]\(image_/g, `![image](${link}image_`).replace(/(<img\b[^>]*\bsrc=")image_/g, `$1${link}image_`)
      : t);
    const markdown = linked(r.markdown);

    let content: string;
    const source = formatOf(p.path);
    // 글 파일은 parseDoc 이 글만 준다(CSV 는 표 블록까지): 구조 자료는 여기서 블록을 나누고, 웹 페이지는 CSV 를 표로·TXT 를 줄 모양 그대로 낸다 (PDF 만들기와 같게)
    const blocks = source === 'txt' || source === 'md' ? textBlocks(r.markdown, source === 'md') : r.blocks;
    // 문서에서 읽은 문단의 줄은 원본이 나눈 줄이라 <br> 로 지킨다("붙임 1. … 1부.\n2. … 1부." 가 한 줄이 됐다). MD 원고의 줄바꿈은 마크다운대로 빈칸
    if (format === 'html') content = renderHtml(source === 'csv' && blocks.length ? blocksToMarkdown(blocks) : source === 'txt' ? plainTextMarkdown(r.markdown) : markdown, { breaks: source !== 'md', inlineMath: !TEXT_FORMATS.has(source) });
    else if (format === 'chunks') content = JSON.stringify(blocksToChunks(blocks), null, 2);
    else if (format === 'json') {
      content = JSON.stringify({
        fileType: r.fileType,
        pageCount: r.pageCount,
        metadata: r.metadata,
        outline: r.outline,
        warnings: r.warnings,
        blocks,
        pages: r.pages,
        images: images.map((i) => ({ filename: i.filename, mimeType: i.mimeType, path: link + i.filename })),
      }, (_k, v) => (v instanceof Uint8Array ? undefined : v), 2);
    } else if (format === 'txt' && !TEXT_FORMATS.has(source)) content = markdownToPlain(markdown);
    else content = markdown;

    if (outPath) {
      // 옆에 다 쓴 뒤 바꿔 넣는다: 최종 이름에 바로 쓰다 꺼지면 반쪽 결과가 남았다. 못 쓰면 아래 catch 가 잡아 둔 것을 지운다
      await atomicWriteFile(outPath, content);
      if (imgDir) {
        await mkdir(imgDir, { recursive: true });
        // 이름은 끝 이름만: 그림 이름에 경로가 섞여 와도 그림 폴더 밖에 쓰지 않게
        for (const img of images) await atomicWriteFile(join(imgDir, basename(img.filename.replace(/\\/g, '/'))), img.data);
      }
    }
    // 화면에 보이지 않는 글(흰 글자·아주 작은 글자)은 kordoc 이 보통 본문으로 낸다: 뽑은 글에는 있는데 문서를 연 사람은 못 보는 글이
    // 있다고 알린다 (받은 문서에 AI 만 읽는 지시를 그렇게 넣는다). 못 읽으면 알림만 없다
    const unseen = await unseenNoteOf(r, () => readFile(p.path).catch(() => new Uint8Array()));
    return {
      ...(outPath ? { output_path: outPath } : {}),
      content,
      page_count: r.pageCount ?? r.metadata?.pageCount,
      warnings: [...parseWarnings(r, ocrAsked(p.ocr)), ...(unseen ? [unseen] : [])],
      ...(p.page_texts && format === 'md' && r.pages?.length ? { page_texts: r.pages.map((x) => ({ page: x.pageNumber, content: linked(x.markdown) })) } : {}),
    };
  } catch (err) {
    if (outPath) await rm(outPath, { force: true }).catch(() => undefined);
    // 그림 폴더는 이번에 새로 잡은 것이라 통째로, 이번에 생긴 images 폴더는 비었을 때만
    if (imgDir) await rm(imgDir, { recursive: true, force: true }).catch(() => undefined);
    if (outPath && !hadImages) await rmdir(join(dirname(outPath), 'images')).catch(() => undefined);
    throw err;
  }
}

export async function convertBatch(p: ConvertParams & { paths: string[] }, signal: AbortSignal): Promise<{ results: BatchItemResult[]; output_dir: string }> {
  const results: BatchItemResult[] = [];
  const total = p.paths.length;
  const out = batchOutput(p.output_dir);
  for (const [i, path] of p.paths.entries()) {
    signal.throwIfAborted();
    // 수는 끝낸 파일 수: 시작할 때 i+1 을 보내면 마지막 파일을 하는 내내 100%로 보였다(끝난 파일 알림만 i+1)
    const step = { current: i, total, message: `${basename(path)} 변환 중 (${i + 1}/${total})` };
    sendProgress(step);
    try {
      // 결과 폴더에 못 쓰면 문서를 읽기 전에 실패로 (읽기 전용 폴더에서 파일마다 끝까지 읽은 뒤 권한 오류였다)
      const bad = out.problem(path);
      if (bad) throw bad;
      // 파일 안 쪽 진행(읽는 중 3/40쪽)은 파일 단계 안에서 낸다: 파일 수는 그대로, 글만 덧붙는다 (큰 스캔 PDF 하나에 진행이 멈춰 보였다)
      const r = await progressScope.run(step, () => convert({ ...p, path, save: true }, signal, true));
      // 엔진 경고(글자 층 없는 스캔 쪽·그림 상한)를 버리면 거의 빈 결과가 "완료"로 보였다 (to_hwpx_batch 와 같이 싣는다)
      results.push({ path, ok: true, output_path: r.output_path, ...(r.warnings?.length ? { warnings: r.warnings } : {}) });
    } catch (err) {
      if (signal.aborted) throw err;
      results.push({ path, ok: false, error: errorText(err) });
    }
    // 끝난 파일마다 결과를 알린다: 중간에 멈추면 응답이 없어, 이것이 없으면 이미 만든 파일이 화면에 "대기"로 남는다
    sendProgress({ ...step, current: i + 1, item: results[results.length - 1] });
  }
  return { results, output_dir: out.dir(p.paths[0]) };
}
