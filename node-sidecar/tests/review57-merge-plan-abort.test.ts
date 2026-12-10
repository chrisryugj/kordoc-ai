/** 57차 리뷰 L2: 명부 짝 맞추기(mail_merge_plan)는 멈춤 신호를 받지 않아, 화면이 다시 부르면(기관 정보 켜기를 바꿈)
 *  앞 것이 끝까지 돌았다(열 60개·12.7MB 양식에서 한 번에 수십 초). 열마다 멈춤을 본다 */

import { describe, it, expect } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx } from 'kordoc';
import { mailMergePlan } from '../src/core/template/index.js';
import { tempDir } from './tmp-dirs.js';

const dir = tempDir('kordoc-r57-planabort-');
process.env.KORDOC_AI_DATA_DIR = join(dir, 'appdata');
mkdirSync(join(dir, 'appdata'), { recursive: true });

async function setup() {
  const tpl = join(dir, '신청서.hwpx');
  writeFileSync(tpl, Buffer.from(await markdownToHwpx('# 가온시 신청서\n\n| 성명 | 부서 | 직위 | 연락처 |\n| --- | --- | --- | --- |\n| | | | |\n')));
  const data = join(dir, '명부.csv');
  writeFileSync(data, '성명,부서,직위,연락처\n가온이,민원과,주무관,02-123-4567\n');
  return { template_path: tpl, data_path: data, org: false };
}

describe('mail_merge_plan 멈추기', () => {
  it('멈춤 신호가 오면 짝 맞추기를 끝까지 하지 않는다', async () => {
    const p = await setup();
    const ac = new AbortController();
    ac.abort();
    await expect(mailMergePlan(p, ac.signal)).rejects.toThrow(/abort/i);
  }, 60_000);

  it('신호가 없거나 멈추지 않으면 그대로 짝을 낸다', async () => {
    const p = await setup();
    const plan = await mailMergePlan(p, new AbortController().signal);
    expect(plan.rows).toBe(1);
    expect(plan.columns.map((c) => c.name)).toEqual(['성명', '부서', '직위', '연락처']);
  }, 60_000);
});
