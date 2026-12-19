/** 66차: 모델 캐시의 기본 글자 읽기 모델(det.onnx·rec_korean.onnx·rec_korean.yml)이 잘렸거나 검사값이 틀리면 앱은 있기만 보고
 *  "준비됨"으로 두었고, kordoc 은 huggingface.co 에서 스스로 받아 관문·통신 기록을 건너뛰었다(첫 실행 복사가 끊겨 잘린 파일도
 *  앱이 다시 고치지 않았다). 설치본의 것으로 바꿔 넣고, 그것도 못 하면 켠 OCR 은 할 일을 적어 멈추고 자동은 OCR 을 끈다 */
import { beforeEach, describe, expect, it } from 'vitest';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

const BUNDLED = join(import.meta.dirname, '..', 'models', 'ppocr');
const cache = mkdtempSync(join(tmpdir(), 'kordoc-r66-ocrbase-'));
process.env.KORDOC_MODEL_CACHE = cache;
const dir = join(cache, 'ppocr');

const { BASE_OCR, ensureBaseOcr, gatedOcr } = await import('../src/core/ocr/models.js');
const { modelsStatus } = await import('../src/core/system/index.js');
const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');
const hasBundle = (() => { try { return BASE_OCR.every((m) => sha(join(BUNDLED, m.file)) === m.sha256); } catch { return false; } })();

describe.skipIf(!hasBundle)('기본 글자 읽기 모델 맞춰 보기', () => {
  beforeEach(() => {
    mkdirSync(dir, { recursive: true });
    for (const m of BASE_OCR) {
      rmSync(join(dir, m.file), { recursive: true, force: true });
      copyFileSync(join(BUNDLED, m.file), join(dir, m.file));
    }
  });

  it('잘린 파일은 설치본의 것으로 바꿔 넣고 임시 파일을 남기지 않는다', async () => {
    truncateSync(join(dir, 'det.onnx'), 4000);
    expect(await gatedOcr({ ocr: true })).toEqual({ ocr: true, ocrRec: 'printed' });
    expect(sha(join(dir, 'det.onnx'))).toBe(BASE_OCR[0].sha256);
    expect(readdirSync(dir).filter((f) => f.endsWith('.part'))).toEqual([]);
    expect((await modelsStatus()).ocr.ready).toBe(true);
  });

  it('바꿔 넣지 못하면 켠 OCR 은 할 일을 적어 멈추고, 자동은 OCR 을 끈다', async () => {
    // 그 자리에 폴더가 있어 바꿔 넣을 수 없다 (운영체제마다 같은 꼴로 실패하는 자리. 권한으로 막으면 Windows 는 폴더 쓰기를 못 막는다)
    rmSync(join(dir, 'rec_korean.onnx'));
    mkdirSync(join(dir, 'rec_korean.onnx'));
    writeFileSync(join(dir, 'rec_korean.onnx', 'x'), 'x');
    await expect(gatedOcr({ ocr: 'force' })).rejects.toThrow(/rec_korean\.onnx.*엔진과 모델.*가져오거나/);
    expect(await gatedOcr({ images: false } as never)).toEqual({ images: false, ocr: false });
    expect(await ensureBaseOcr()).toEqual(['rec_korean.onnx']);
    expect((await modelsStatus()).ocr.ready).toBe(false);
    // 끈 OCR·AI 로 읽기(함수)는 모델을 보지 않는다
    const provider = async () => '';
    for (const o of [{ ocr: false }, { ocr: provider }]) expect(await gatedOcr(o)).toBe(o);
  });

  it('잘린 모델로 그림을 읽어도 kordoc 이 밖에서 받지 않는다', async () => {
    truncateSync(join(dir, 'det.onnx'), 4000);
    const calls: string[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (u: unknown) => { calls.push(String((u as { url?: string })?.url ?? u)); throw new TypeError('fetch failed (시험: 막음)'); }) as typeof fetch;
    try {
      const sharp = createRequire(import.meta.url)('sharp') as typeof import('sharp');
      const png = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="120"><rect width="600" height="120" fill="#fff"/><text x="20" y="80" font-size="40">가온시 문서</text></svg>')).png().toBuffer();
      const { parseBytes } = await import('../src/core/converter/index.js');
      const r = await parseBytes(png, { ocr: true });
      expect(r.success).toBe(true);
    } finally {
      globalThis.fetch = real;
    }
    expect(calls).toEqual([]);
  }, 60_000);

  it('kordoc 안의 기본 모델 검사값과 같다: kordoc 을 올려 바뀌면 여기서 걸린다', () => {
    const dist = dirname(createRequire(import.meta.url).resolve('kordoc'));
    const text = readdirSync(dist).filter((f) => f.endsWith('.js')).map((f) => readFileSync(join(dist, f), 'utf-8')).join('\n');
    for (const [name, m] of [['OCR_DET_MODEL', BASE_OCR[0]], ['OCR_REC_MODEL', BASE_OCR[1]], ['OCR_REC_DICT', BASE_OCR[2]]] as const) {
      const spec = new RegExp(`var ${name} = \\{([^}]*)\\}`).exec(text)?.[1] ?? '';
      expect(spec, name).toContain(`filename: "${m.file}"`);
      expect(spec, name).toContain(`sha256: "${m.sha256}"`);
    }
  });
});
