/** 한글로 바꾸기 (to_hwpx·to_hwpx_batch) — PDF·워드·엑셀·스캔본 → 고칠 수 있는 HWPX, 옛 HWP → 서식 그대로 HWPX
 *
 * HWP 가 아니면 레이아웃을 베끼지 않고 글·표·그림을 다시 조판한다 (kordoc parse → markdownToHwpx).
 * preset 을 주면 그 공문서 서식(항목부호·여백·글꼴)으로 짠다. 'auto' 면 문서 모양을 보고 고르고, 애매하면 서식 없이.
 * HWP 는 rhwp 로 옮겨서 preset 을 쓰지 않는다.
 */

import { readFile, rm } from 'node:fs/promises';
import { atomicWriteFile } from '../files/io.js';
import { basename } from 'node:path';
import { blocksToMarkdown, markdownToHwpx, type IRBlock } from 'kordoc';
import { rhwpConvert, tooBigForRhwp } from '../render/rhwp.js';
import type { BatchItemResult } from '../../types/rpc-contract.js';
import { progressScope, sendProgress } from '../../infra/progress.js';
import { cleanMessage, errorText } from '../errors.js';
import { ocrAsked, parseBytes, parseDoc, parseWarnings, textAsMarkdown, type OcrMode } from '../converter/index.js';
import { formatOf } from '../files/format.js';
import { AUTO_FIT, guessPreset, PRESETS, presetOf } from '../gongmun/index.js';
import { batchOutput, outputFile, stemOf } from '../output/index.js';

/** 표 칸 수 상한: 넘으면 한글 문서로 열 때 몇 분씩 걸리거나 열리지 않는다(엑셀 873KB·칸 20만 → HWPX XML 115MB, 다시 읽기 240초에 실패) */
const MAX_TABLE_CELLS = 100_000;
const cellsOf = (blocks: IRBlock[] | undefined): number => (blocks ?? []).reduce((n, b) => n + (b.type === 'table' && b.table ? b.table.rows * b.table.cols : 0) + cellsOf(b.children), 0);
/** 글자(한글·영문·숫자)만 이은 것: 띄어쓰기·기호·그림 자리·태그는 보지 않는다 */
const letters = (md: string) => md.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/<[^>]+>/g, '').replace(/[^가-힣A-Za-z0-9]/g, '');

export async function toHwpx(
  p: { path: string; preset?: string; ocr?: OcrMode; output_path?: string; output_dir?: string },
  signal?: AbortSignal,
  quiet = false,
): Promise<{ output_path: string; warnings: string[]; style: string }> {
  const fmt = formatOf(p.path);
  if (fmt === 'hwpx') throw new Error('이미 HWPX 문서입니다.');
  const warnings: string[] = [];
  const save = async (bytes: Uint8Array) => {
    signal?.throwIfAborted();
    const outPath = outputFile({ output_path: p.output_path, output_dir: p.output_dir, source: p.path, name: `${stemOf(p.path)}.hwpx`, claim: true });
    try {
      // 잡아 둔 빈 이름 옆에 다 쓴 뒤 바꿔 넣는다: 제자리로 쓰다 엔진이 꺼지면 결과 이름에 반쪽 HWPX 가 남았다
      await atomicWriteFile(outPath, bytes);
      return outPath;
    } catch (err) {
      await rm(outPath, { force: true });
      throw err;
    }
  };
  // 아주 큰 HWP(1천 쪽 넘게)는 rhwp 가 수 분 동안 엔진을 멈추게 해서 서식 그대로 옮기지 않는다
  const hwp = fmt === 'hwp' ? new Uint8Array(await readFile(p.path)) : null;
  const big = hwp ? await tooBigForRhwp(hwp) : null;
  if (big) warnings.push(`문서가 커서(약 ${big.toLocaleString('ko-KR')}쪽) 서식 그대로 옮기지 않고 글·표를 다시 짰습니다.`);
  if (hwp && !big) {
    // 옛 HWP 는 다시 짜지 않고 rhwp 로 서식 그대로 HWPX 로 옮긴다. 못 열면 아래에서 글·표를 다시 짠다
    let bytes: Uint8Array | undefined;
    try {
      bytes = await rhwpConvert(hwp, 'hwpx', signal);
    } catch (err) {
      if (signal?.aborted) throw err;
      warnings.push(`서식 그대로 옮기지 못해 글·표를 다시 짰습니다 (${errorText(err)}).`);
    }
    if (bytes) return { output_path: await save(bytes), warnings, style: '서식 그대로' };
  }
  // PDF 그림은 쪽 끝에 몰지 않고 읽는 차례 제자리에
  const r = await parseDoc(p.path, { ocr: p.ocr, images: true, imagePlacement: 'flow', progressLabel: quiet ? '읽는 중' : `${basename(p.path)} 읽는 중`, signal });
  if (!r.markdown.trim()) throw new Error('문서에서 글자를 찾지 못했습니다. 스캔본이면 글자 읽기(OCR)를 켜고 다시 시도하세요.');
  const cells = cellsOf(r.blocks);
  if (cells > MAX_TABLE_CELLS) throw new Error(`표 칸이 너무 많아(약 ${Math.round(cells / 10_000)}만 칸) 한글 문서로 바꾸면 열 때 몇 분씩 걸리거나 열리지 않습니다. 필요한 시트나 범위만 따로 저장해 바꾸거나 엑셀로 두세요.`);
  // 글 파일은 줄마다 한 문단·기호는 글자로, CSV 는 표로 (그대로 넘기면 마크다운으로 읽혀 "# …" 이 제목이 되고 CSV 는 쉼표 글로 남았다)
  const fmtText = formatOf(p.path);
  const md = fmtText === 'txt' ? textAsMarkdown(r.markdown) : fmtText === 'csv' && r.blocks.length ? blocksToMarkdown(r.blocks) : r.markdown;
  // 'auto': 문서 모양(수신·시행 줄, □○ 항목, 회의록·보도자료 등)을 보고 갈래를 고른다
  let preset = p.preset === 'auto' ? guessPreset(md) : p.preset ? presetOf(p.preset) : undefined;
  const images = Object.fromEntries((r.images ?? []).map((i) => [i.filename, i.data]));
  let genWarnings: string[] = [];
  const gen = (withPreset: typeof preset) => markdownToHwpx(md, {
    // 원본 글에 끝 표시가 이미 있으므로 엔진이 "끝." 을 또 붙이지 않게
    ...(withPreset ? { gongmun: { preset: withPreset, endMark: false, autoFit: { ...AUTO_FIT } } } : {}),
    ...(Object.keys(images).length ? { images } : {}),
    warnings: genWarnings,
  });
  let buf = await gen(preset);
  if (preset) {
    // 공문서 서식은 항목 번호를 서식 기호로 다시 매긴다: 원문 번호가 사라지거나("1. 사업명" → "□ 사업명") 날짜가 번호로 읽히고
    // ("2016. . ." → "ㅇ ..") 보도자료 띠·제목이 더해졌다. 다시 읽어 글자가 원문과 다르면 자동으로 고른 서식은 빼고, 고른 서식이면 알린다
    signal?.throwIfAborted();
    const back = await parseBytes(Buffer.from(buf), { reflowPages: false }, undefined, signal).catch(() => null);
    if (!back?.success || letters(back.markdown) !== letters(md)) {
      if (p.preset === 'auto') {
        preset = undefined;
        genWarnings = [];
        buf = await gen(undefined);
        if (!quiet) warnings.push('공문서 서식을 입히면 원문의 번호·날짜·제목이 바뀌어 서식 없이 바꿨습니다. 서식이 필요하면 서식 입히기를 쓰세요.');
      } else warnings.push('공문서 서식을 입히면서 원문의 번호·날짜·제목 일부가 바뀌었습니다. 결과를 원문과 견줘 확인하세요.');
    }
  }
  // 일괄(quiet)에서는 "N개 페이지에 OCR 적용" 안내를 뺀다: 확인할 일이 아니라서, 결과 줄에 실으면 경고 줄·빠른 동작 "확인 필요"가 된다
  const parsed = quiet ? { ...r, warnings: r.warnings?.filter((w) => w.code !== 'OCR_APPLIED') } : r;
  warnings.push(...parseWarnings(parsed, ocrAsked(p.ocr)), ...genWarnings.map(cleanMessage));
  const outPath = await save(new Uint8Array(buf));
  const style = preset ? `${PRESETS.find((x) => x.id === preset)?.label ?? preset} 서식` : '꾸밈 없이';
  return { output_path: outPath, warnings: [...new Set(warnings)].slice(0, 20), style };
}

export async function toHwpxBatch(p: { paths: string[]; preset?: string; output_dir?: string }, signal: AbortSignal): Promise<{ results: BatchItemResult[]; output_dir: string }> {
  const results: BatchItemResult[] = [];
  const out = batchOutput(p.output_dir);
  for (const [i, path] of p.paths.entries()) {
    signal.throwIfAborted();
    // 수는 끝낸 파일 수 (끝난 파일 알림만 i+1): 한 파일이면 시작하자마자 100%였다
    const step = { current: i, total: p.paths.length, message: `${basename(path)} 한글로 바꾸는 중 (${i + 1}/${p.paths.length})` };
    sendProgress(step);
    try {
      // 결과 폴더에 못 쓰면 문서를 읽기 전에 실패로 (convert_batch 와 같다)
      const bad = out.problem(path);
      if (bad) throw bad;
      // 파일 안 쪽 진행(읽는 중 3/30쪽)은 파일 단계 안에서: 30쪽 PDF 하나에 알림이 시작·끝 두 개뿐이었다
      const r = await progressScope.run(step, () => toHwpx({ path, preset: p.preset, output_dir: p.output_dir }, signal, true));
      results.push({ path, ok: true, output_path: r.output_path, note: r.style, ...(r.warnings.length ? { warnings: r.warnings } : {}) });
    } catch (err) {
      if (signal.aborted) throw err;
      results.push({ path, ok: false, error: errorText(err) });
    }
    // 끝난 파일마다 결과를 알린다 (멈춰도 화면이 만든 파일을 안다)
    sendProgress({ ...step, current: i + 1, item: results[results.length - 1] });
  }
  return { results, output_dir: out.dir(p.paths[0]) };
}
