/** 65차: 허용 폴더(MCP 폴더 제한) 안인지를 경로 글자로만 견주면, 맥의 자모 갈라진(NFD) 폴더 이름을 AI 가 완성형(NFC)으로 적거나
 *  제한 폴더가 링크일 때 같은 폴더를 밖으로 본다: 다른 판을 모두 빼고 옛 파일을 최종본이라고 답했고, 결과도 엉뚱한 하위 폴더로 갔다 */

import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, realpathSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { call, setupEnv } from './doc-helpers.js';
import { confineOutputs, outputDir } from '../src/core/output/index.js';
import { insideReal } from '../src/infra/pathGuard.js';

let env: ReturnType<typeof setupEnv>;
let nfd = '';
let nfc = '';
let link = '';
beforeAll(async () => {
  env = setupEnv();
  const base = realpathSync.native(env.work);
  nfd = join(base, '업무'.normalize('NFD'));
  nfc = join(base, '업무'.normalize('NFC'));
  mkdirSync(nfd);
  link = join(base, 'link');
  if (process.platform !== 'win32') symlinkSync(nfd, link);
  const g = await call('generate_hwpx', { markdown: '# 축제 운영 계획\n\n1. 행사 일시와 장소, 예산을 정함\n\n2. 참가 부서는 총무과와 문화과', preset: 'report' });
  const { readFileSync } = await import('node:fs');
  [['축제 계획.hwpx', 48], ['축제 계획_수정.hwpx', 24], ['축제 계획_최종.hwpx', 1]].forEach(([name, h]) => {
    const p = join(nfd, name as string);
    writeFileSync(p, readFileSync(g.output_path));
    const t = new Date(Date.now() - (h as number) * 3_600_000);
    utimesSync(p, t, t);
  });
});
afterEach(() => confineOutputs(null));
const names = async (path: string, root?: string) => {
  const r = await call('find_versions', { path, ...(root ? { root } : {}) });
  return { n: r.versions.length, latest: basename(r.latest).normalize('NFC') };
};
const all = { n: 3, latest: '축제 계획_최종.hwpx' };

describe('판 찾기의 폴더 제한', () => {
  it.runIf(process.platform === 'darwin')('제한과 파일 경로의 한글 조합 방식이 달라도 같은 폴더의 판을 모두 견준다', async () => {
    expect(await names(join(nfc, '축제 계획.hwpx'))).toEqual(all);
    expect(await names(join(nfc, '축제 계획.hwpx'), nfd)).toEqual(all);
    expect(await names(join(nfd, '축제 계획.hwpx'), nfc)).toEqual(all);
  });

  it.skipIf(process.platform === 'win32')('제한 폴더를 링크로 정해도 같다', async () => {
    expect(await names(join(nfd, '축제 계획.hwpx'), link)).toEqual(all);
    expect(await names(join(link, '축제 계획.hwpx'), nfd)).toEqual(all);
  });
});

describe('결과 폴더 울타리', () => {
  it.runIf(process.platform === 'darwin')('조합 방식만 다른 안쪽 폴더는 그대로 쓴다', () => {
    confineOutputs(nfd);
    expect(outputDir({ output_dir: join(nfc, '결과') })).toBe(join(nfc, '결과'));
  });

  it.skipIf(process.platform === 'win32')('안에 있는 링크가 밖을 가리키면 밖에 쓰지 않는다', () => {
    const away = join(env.base, 'away');
    mkdirSync(away);
    symlinkSync(away, join(nfd, '바깥'));
    confineOutputs(nfd);
    for (const dir of [join(nfd, '바깥'), join(nfd, '바깥', '결과'), join(away, '바깥')]) {
      const out = outputDir({ output_dir: dir });
      expect(insideReal(out, nfd), out).toBe(true);
    }
  });
});
