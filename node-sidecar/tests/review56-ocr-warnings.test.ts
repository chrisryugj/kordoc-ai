/** 56차 리뷰 M1: OCR 을 켰는데 못 읽은 경고
 *  kordoc 4.25.72 는 OCR 을 켠 호출이 못 읽으면 개발자용 CLI 안내(`kordoc models --export`·KORDOC_MODEL_CACHE)를 경고에 싣는다.
 *  화면 경고가 그것을 그대로 보였고, NEEDS_OCR 은 사유를 버린 채 "글자 읽기(OCR)를 켜고 다시 시도하세요"(이미 켠 호출에)로 바꿨다 */

import { describe, it, expect } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import { muteNotifications } from '../src/infra/progress.js';
import { convert, parseWarnings } from '../src/core/converter/index.js';
import { tempDir } from './tmp-dirs.js';

const dir = tempDir('kordoc-r56-ocr-');
process.env.KORDOC_AI_DATA_DIR = join(dir, 'appdata');
mkdirSync(join(dir, 'appdata'), { recursive: true });
muteNotifications();

// kordoc 4.25.72 가 폐쇄망·빈 모델 캐시에서 ocr: 'force' 로 그림 PDF 를 읽을 때 낸 경고 그대로
const OFFLINE = '폐쇄망 모드(KORDOC_OFFLINE)에서 차단됨: PP-OCRv5 mobile det 모델 다운로드 — 온라인 PC에서 `kordoc models --export <디렉토리>` 로 내보낸 뒤 이 PC에서 `kordoc models --import <디렉토리>` 하거나, KORDOC_MODEL_CACHE 로 모델 캐시 경로를 지정하세요';
const failed = {
  success: true, fileType: 'pdf', markdown: '', blocks: [],
  warnings: [
    { code: 'OCR_FAILED', message: `OCR 실행 불가: ${OFFLINE}` },
    { code: 'NEEDS_OCR', message: `이미지 기반 PDF (1페이지, 텍스트 0자): OCR 을 켰지만 글을 읽지 못했습니다 (사유: ${OFFLINE})` },
  ],
} as never;
const DEV = /kordoc models|KORDOC_|`|--[a-z]/;

describe('OCR 을 켠 호출이 못 읽었을 때', () => {
  it('CLI 명령·환경 변수 이름을 보이지 않고, 앱 안에서 할 일(설정 › 엔진과 모델)을 준다', () => {
    const shown = parseWarnings(failed, true);
    expect(shown.join('\n')).not.toMatch(DEV);
    expect(shown.join('\n')).not.toMatch(/켜고 다시/);
    expect(shown.join('\n')).toMatch(/설정 › 엔진과 모델에서 .*모델을 넣은 뒤 다시/);
    // 같은 할 일은 한 번만
    expect(shown).toHaveLength(1);
  });

  it('모델 탓이 아니면(쪽에서 글을 못 찾음) 모델을 넣으라고 하지 않는다', () => {
    const shown = parseWarnings({ ...(failed as object), warnings: [
      { code: 'OCR_FAILED', page: 2, message: '페이지 2 OCR 결과 없음' },
      { code: 'NEEDS_OCR', message: '이미지 기반 PDF (2페이지, 텍스트 0자): OCR 을 켰지만 글을 읽지 못했습니다 (쪽별 OCR_FAILED 경고 참고)' },
    ] } as never, true);
    expect(shown.join('\n')).not.toMatch(DEV);
    expect(shown.join('\n')).not.toMatch(/모델을 넣/);
    expect(shown.join('\n')).toMatch(/또렷하게/);
  });

  it('OCR 을 켜지 않은 호출은 지금처럼 켜고 다시 하라고 한다', () => {
    const shown = parseWarnings({ success: true, fileType: 'pdf', markdown: '', blocks: [], warnings: [
      { code: 'NEEDS_OCR', message: '이미지 기반 PDF (1페이지, 텍스트 0자): 텍스트 레이어가 없어 OCR이 필요합니다. ocr: true (CLI --ocr-mode on) 로 다시 파싱하면 읽습니다' },
    ] } as never);
    expect(shown).toEqual(['글자 층이 없는 쪽(스캔)이 있습니다. 글자 읽기(OCR)를 켜고 다시 시도하세요.']);
  });

  it('OCR 과 상관없는 경고에 든 개발자 말(명령·환경 변수)은 빼고, 보통 경고는 그대로 둔다', () => {
    const shown = parseWarnings({ success: true, fileType: 'hwpx', markdown: '', blocks: [], warnings: [
      { code: 'SKIPPED_IMAGE', message: '그림을 건너뜀: KORDOC_IMAGE_LIMIT 로 상한을 바꾸세요' },
      { code: 'TRUNCATED_TABLE', message: '표가 잘렸습니다' },
    ] } as never);
    expect(shown).toEqual(['표가 잘렸습니다']);
  });

  // 66차부터 빈·상한 모델 캐시는 kordoc 에 맡기기 전에 설치본의 모델로 채우고, 못 채우면(쓸 수 없는 캐시) 앱이 할 일을 적어 멈춘다
  it('변환(convert)에 OCR 을 켜고 그림 PDF 를 넣으면 화면에 CLI 안내가 없다 (실제 kordoc, 폐쇄망·채울 수 없는 빈 모델 캐시)', async () => {
    // 모델 캐시 자리가 폴더가 아니라 채울 수 없다 (권한으로 막으면 Windows 는 폴더 쓰기를 못 막는다)
    const cache = join(dir, 'models-not-a-folder');
    writeFileSync(cache, 'x');
    const env = { cache: process.env.KORDOC_MODEL_CACHE, off: process.env.KORDOC_OFFLINE };
    process.env.KORDOC_MODEL_CACHE = cache;
    process.env.KORDOC_OFFLINE = '1';
    try {
      const png = await sharp({ create: { width: 400, height: 560, channels: 3, background: '#f4f4f4' } })
        .composite([{ input: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="560"><text x="40" y="100" font-size="32">가온시 공문 스캔</text></svg>'), top: 0, left: 0 }])
        .png().toBuffer();
      const doc = await PDFDocument.create();
      const img = await doc.embedPng(png);
      doc.addPage([400, 560]).drawImage(img, { x: 0, y: 0, width: 400, height: 560 });
      const path = join(dir, '스캔.pdf');
      writeFileSync(path, await doc.save());
      const message = await convert({ path, format: 'md', save: false, ocr: 'force' }).then(() => '', (e: Error) => e.message);
      expect(message).not.toMatch(DEV);
      expect(message).not.toMatch(/켜고 다시/);
      expect(message).toMatch(/엔진과 모델/);
    } finally {
      if (env.cache === undefined) delete process.env.KORDOC_MODEL_CACHE; else process.env.KORDOC_MODEL_CACHE = env.cache;
      if (env.off === undefined) delete process.env.KORDOC_OFFLINE; else process.env.KORDOC_OFFLINE = env.off;
    }
  }, 30_000);
});
