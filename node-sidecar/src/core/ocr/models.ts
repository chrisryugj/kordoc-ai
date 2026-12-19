/** 내장 글자 읽기(OCR) 모델 자리와 손글씨 다시 읽기 모델
 *
 * kordoc 은 ocr 을 켜면(true·'force') 손글씨로 보이는 쪽에서 손글씨 모델(약 15MB)을 huggingface.co 에서 스스로 받는다
 * (builtinOcrConfig 의 autoRec.fetch). 그 받기는 앱의 폐쇄망 관문·통신 기록을 거치지 않는다(폐쇄망 모드면 KORDOC_OFFLINE 이
 * 막지만 기록에 남지 않는다). 그래서 kordoc 에 OCR 을 맡기는 곳은 모두 `gatedOcr` 를 거쳐, 이 PC 에 검사값이 맞는 손글씨 모델이
 * 없으면 ocrRec 'printed'(기본 모델만, 손글씨 모델을 받지도 쓰지도 않음)로 부른다. 받기는 설정의 단추가 앱의 모델 받기 길
 * (core/ai/models.ts downloadHandwritingModel: 넘겨주기마다 assertAllowed·통신 기록)로 한다.
 * 이 파일은 다른 core 모듈을 불러오지 않는다(converter·system·ai/models 가 모두 불러온다).
 */

import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, rename, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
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

/** 파일이 있고 검사값이 sha256 과 같나 (크기·수정 시각이 같으면 다시 읽지 않는다) */
async function fileMatches(path: string, sha256: string): Promise<boolean> {
  const st = await stat(path).catch(() => null);
  if (!st?.isFile() || !st.size) return false;
  const stamp = `${st.size}:${st.mtimeMs}:${sha256}`;
  if (verified.get(path) === stamp) return true;
  const h = createHash('sha256');
  const ok = await pipeline(createReadStream(path), async function* (src) { for await (const c of src) h.update(c as Buffer); })
    .then(() => h.digest('hex') === sha256, () => false);
  if (ok) verified.set(path, stamp);
  else verified.delete(path);
  return ok;
}

/** 손글씨 모델이 이 PC 에 있고 검사값이 맞나. 틀린 파일이 있으면 kordoc 이 그 파일을 다시 받으려 한다 */
export const handwritingReady = (): Promise<boolean> => fileMatches(handwritingPath(), HANDWRITING_REC.sha256);

/** kordoc 의 기본 글자 읽기 모델(OCR_DET_MODEL·OCR_REC_MODEL·OCR_REC_DICT)과 같은 값. 설치본에 실려(models/ppocr) 처음 켤 때
 *  모델 캐시로 복사한다(system seedBundledModels). kordoc 을 올리면 시험(review66-ocr-base)이 kordoc 안의 값과 맞춰 본다 */
export const BASE_OCR = [
  { file: 'det.onnx', sha256: 'a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d' },
  { file: 'rec_korean.onnx', sha256: '92f0b7785e64fc9090106a241cf4c1eb97472824558272751b88a2a4476d3a08' },
  { file: 'rec_korean.yml', sha256: 'f757fa1c40e99edcf27e9cce879b93eb2a51fa46f5ef39095689b8c37dd75998' },
] as const;

/** 설치본에 실린 기본 모델 폴더 (번들: <sidecar>/dist/bundle.mjs → <sidecar>/models/ppocr · tsc·시험: core/ocr → ../../../models) */
function bundledOcrDirs(): string[] {
  const here = dirname(fileURLToPath(import.meta.url));
  return [join(here, '..', 'models', 'ppocr'), join(here, '..', '..', '..', 'models', 'ppocr')];
}

/** 모델 캐시의 기본 글자 읽기 모델을 맞춰 보고, 없거나 상한 파일은 설치본의 것으로 바꿔 넣는다(다 복사한 임시 이름을 바꿔 넣기).
 *  고치지 못한 파일 이름을 돌려준다. 상한 채로 kordoc 에 OCR 을 맡기면 kordoc 이 huggingface.co 에서 스스로 받아
 *  관문·통신 기록을 건너뛰었다(첫 실행 복사가 끊겨 잘린 파일은 앱이 다시 고치지 않았다, 66차) */
export async function ensureBaseOcr(): Promise<string[]> {
  const dir = join(modelCacheDir(), 'ppocr');
  const bad: string[] = [];
  for (const m of BASE_OCR) {
    const dst = join(dir, m.file);
    if (await fileMatches(dst, m.sha256)) continue;
    let fixed = false;
    for (const src of bundledOcrDirs().map((d) => join(d, m.file))) {
      if (src === dst || !(await fileMatches(src, m.sha256))) continue;
      const tmp = `${dst}.${process.pid}.${randomBytes(4).toString('hex')}.part`;
      try {
        await mkdir(dir, { recursive: true });
        await copyFile(src, tmp);
        await rename(tmp, dst);
        fixed = await fileMatches(dst, m.sha256);
      } catch {
        await rm(tmp, { force: true }).catch(() => undefined);
      }
      if (fixed) break;
    }
    if (!fixed) bad.push(m.file);
  }
  return bad;
}

/** 기본 모델을 고치지 못했을 때 (할 일까지) */
const baseBroken = (bad: string[]) =>
  `글자 읽기(OCR) 모델 파일(${bad.join(', ')})이 없거나 상해 글자를 읽지 않았습니다. 설정 › 엔진과 모델의 글자 읽기(OCR) 모델에서 `
  + `det.onnx·rec_korean.onnx·rec_korean.yml 이 든 폴더를 가져오거나, 앱을 다시 설치하세요.`;

type OcrOpts = Pick<ParseOptions, 'ocr' | 'ocrRec'>;

/** kordoc 에 OCR 을 맡기기 전에 꼭 거친다: 손글씨 모델이 없으면 kordoc 이 스스로 받지 않게 ocrRec 'printed' 로.
 *  끈 OCR·자동(undefined: kordoc 이 받지 않는다)·AI 로 읽기(함수)·이미 고른 ocrRec 는 그대로.
 *  기본 모델은 OCR 이 돌 수 있으면(켬·자동: kordoc 은 그림을 자동으로도 읽는다) 맞춰 보고 고친다. 고치지 못하면 켠 OCR 은
 *  할 일을 적어 멈추고, 자동은 OCR 을 끈다(kordoc 이 관문 밖에서 받지 않게) */
export async function gatedOcr<T extends OcrOpts>(o: T): Promise<T> {
  if (o.ocr === false || typeof o.ocr === 'function') return o;
  const bad = await ensureBaseOcr();
  if (bad.length) {
    if (o.ocr) throw new Error(baseBroken(bad));
    return { ...o, ocr: false };
  }
  if (!o.ocr || o.ocrRec !== undefined) return o;
  return (await handwritingReady()) ? o : { ...o, ocrRec: 'printed' };
}
