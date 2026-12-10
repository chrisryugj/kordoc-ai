/** 57차 리뷰 L9: 화면이 원본 이름에 뒷말을 붙여 지은 저장 경로(비교 화면 "긴 이름 신구대조표.md")는 outputFile 의
 *  output_path 길에서 이름 한도(fitFileName)를 거치지 않아, 긴 한글 이름이 255바이트를 넘어 저장이 실패했다 */

import { describe, it, expect } from 'vitest';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { compareDocs } from '../src/core/comparator/index.js';
import { outputFile } from '../src/core/output/index.js';
import { tempDir } from './tmp-dirs.js';

const dir = tempDir('kordoc-r57-longname-');
process.env.KORDOC_AI_DATA_DIR = join(dir, 'appdata');
mkdirSync(join(dir, 'appdata'), { recursive: true });
/** 원본 이름 80자(240바이트): ".hwpx" 를 붙여도 파일 이름 한도(255바이트) 안이다 */
const LONG = '가온시디지털행정혁신추진계획보고'.repeat(5);

describe('저장 창 없이 화면이 지은 긴 이름', () => {
  it('outputFile(output_path) 도 이름 한도에 맞춘다 (확장자·뒷말은 남긴다)', () => {
    const p = outputFile({ output_path: join(dir, `${LONG.repeat(2)} 신구대조표.hwpx`), name: 'x.hwpx' });
    expect(Buffer.byteLength(basename(p))).toBeLessThanOrEqual(240);
    expect(basename(p).endsWith('신구대조표.hwpx')).toBe(true);
  });

  it('비교 화면 저장(긴 원본 이름 + " 신구대조표")이 실패하지 않는다', async () => {
    const samples = join(__dirname, '..', 'samples');
    const old = join(dir, `${LONG}.hwpx`);
    copyFileSync(join(samples, '4-보고서_디지털 행정 혁신 추진계획.hwpx'), old);
    const out = join(dir, `${LONG} 신구대조표.md`);
    expect(Buffer.byteLength(basename(out))).toBeGreaterThan(255);
    const r = await compareDocs({ old_path: old, new_path: join(samples, '2-결재전점검_연습.hwpx'), export: 'md', output_path: out });
    expect(existsSync(r.output_path!)).toBe(true);
    // 맥(APFS)은 바이트가 아니라 글자 수로 재서 259바이트도 쓰지만, 바이트로 재는 공유 폴더(NAS)·리눅스는 255바이트에서 실패한다
    expect(Buffer.byteLength(basename(r.output_path!))).toBeLessThanOrEqual(240);
    expect(basename(r.output_path!).endsWith('신구대조표.md')).toBe(true);
  }, 60_000);
});
