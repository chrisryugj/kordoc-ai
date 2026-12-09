/** 내장 글자 읽기(OCR) 모델 자리와 손글씨 다시 읽기 모델
 *
 * kordoc 은 ocr 을 켜면(true·'force') 손글씨로 보이는 쪽에서 손글씨 모델(약 15MB)을 huggingface.co 에서 스스로 받는다
 * (builtinOcrConfig 의 autoRec.fetch). 그 받기는 앱의 폐쇄망 관문·통신 기록을 거치지 않는다(폐쇄망 모드면 KORDOC_OFFLINE 이
 * 막지만 기록에 남지 않는다). 그래서 kordoc 에 OCR 을 맡기는 곳은 모두 `gatedOcr` 를 거쳐, 이 PC 에 검사값이 맞는 손글씨 모델이
 * 없으면 ocrRec 'printed'(기본 모델만, 손글씨 모델을 받지도 쓰지도 않음)로 부른다. 받기는 설정의 단추가 앱의 모델 받기 길
 * (core/ai/models.ts downloadHandwritingModel: 넘겨주기마다 assertAllowed·통신 기록)로 한다.
 * 이 파일은 다른 core 모듈을 불러오지 않는다(converter·system·ai/models 가 모두 불러온다).
 */

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { ParseOptions } from 'kordoc';

/** kordoc 모델 캐시 (앱은 시작할 때 앱 데이터 models 로 정한다: seedBundledModels) */
export function modelCacheDir(): string {
  const env = process.env.KORDOC_MODEL_CACHE;
  return env && env.trim() ? env : join(homedir(), '.cache', 'kordoc', 'models');
}

/** kordoc 4.25.68 의 손글씨 다시 읽기 모델(OCR_HANDWRITING_FALLBACK_REC_MODEL)과 같은 값. kordoc 을 올리면 시험
 *  (review52-net)이 kordoc 안의 값과 맞춰 본다 */
export const HANDWRITING_REC = {
  file: 'rec_korean_hw.onnx',
  url: 'https://huggingface.co/Rebeccaaaaaaaa/korean-handwriting-rec/resolve/bb4c2714cf6b05e5d13bfe22199d0e6d30866597/model/rec_korean_hw.onnx',
  sha256: '1655d6abd17989f1922855dd77922e532e74275fe237e5f07174b623993fef81',
  size_mb: 15,
};

export const handwritingPath = () => join(modelCacheDir(), 'ppocr', HANDWRITING_REC.file);

/** 검사값을 맞춰 본 파일 (경로 → 크기:수정 시각). 같은 파일은 다시 읽지 않는다 */
const verified = new Map<string, string>();

/** 손글씨 모델이 이 PC 에 있고 검사값이 맞나. 틀린 파일이 있으면 kordoc 이 그 파일을 다시 받으려 한다 */
export async function handwritingReady(): Promise<boolean> {
  const path = handwritingPath();
  const st = await stat(path).catch(() => null);
  if (!st?.isFile() || !st.size) return false;
  const stamp = `${st.size}:${st.mtimeMs}`;
  if (verified.get(path) === stamp) return true;
  const h = createHash('sha256');
  const ok = await pipeline(createReadStream(path), async function* (src) { for await (const c of src) h.update(c as Buffer); })
    .then(() => h.digest('hex') === HANDWRITING_REC.sha256, () => false);
  if (ok) verified.set(path, stamp);
  else verified.delete(path);
  return ok;
}

type OcrOpts = Pick<ParseOptions, 'ocr' | 'ocrRec'>;

/** kordoc 에 OCR 을 맡기기 전에 꼭 거친다: 손글씨 모델이 없으면 kordoc 이 스스로 받지 않게 ocrRec 'printed' 로.
 *  끈 OCR·자동(undefined: kordoc 이 받지 않는다)·AI 로 읽기(함수)·이미 고른 ocrRec 는 그대로 */
export async function gatedOcr<T extends OcrOpts>(o: T): Promise<T> {
  if (!o.ocr || typeof o.ocr === 'function' || o.ocrRec !== undefined) return o;
  return (await handwritingReady()) ? o : { ...o, ocrRec: 'printed' };
}
