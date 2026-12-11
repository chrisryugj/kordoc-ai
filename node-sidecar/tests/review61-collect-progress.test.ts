/** 61차 L: 문서 수합의 AI 뽑기 진행이 99 → 0 → 100 으로 오갔다 (AI 뽑기가 제 문서 수로 0/n 부터 다시 냈다).
 *  엔진이 내는 진행 비율은 늘기만 한다. 가짜 OpenAI 호환 서버로 (밖으로 나가는 통신 없음) */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { copyFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx } from 'kordoc';
import { startFakeOpenAi, type FakeServer } from './ai-fake-server.js';
import { tempDir } from './tmp-dirs.js';

const dir = tempDir('kordoc-r61-gather-progress-');
process.env.KORDOC_AI_DATA_DIR = dir;

import { updateSettings } from '../src/infra/config.js';
import { collectGather } from '../src/core/collect/gather.js';
import { muteNotifications, progressSink } from '../src/infra/progress.js';
import type { ProgressData } from '../src/types/index.js';

const SAMPLE = (d: string) => join(__dirname, '..', 'samples', '취합', `교육수요조사서_${d}.hwpx`);
let fake: FakeServer;
let paths: string[];

beforeAll(async () => {
  muteNotifications();
  fake = await startFakeOpenAi({ reply: () => JSON.stringify({ 부서명: '교통행정과', 담당자: '', 내선번호: '1901', '희망 교육과정': '안전운전 교육', '희망 인원': '4명', '희망 시기': '11월', '건의 사항': '' }) });
  await updateSettings({ ai: { provider: 'openai', openai: { base_url: `${fake.url}/v1`, model: 'test-model' } }, privacy: { offline: false }, convert: { output_dir: dir } });
  paths = ['총무과', '기획예산과'].map((d) => { const to = join(dir, `${d}.hwpx`); copyFileSync(SAMPLE(d), to); return to; });
  for (const d of ['교통행정과', '도로과']) {
    const other = join(dir, `${d}_의견.hwpx`);
    writeFileSync(other, Buffer.from(await markdownToHwpx(`# 교육 수요 의견\n\n${d}는 안전운전 교육을 11월에 4명 희망합니다. 문의 내선 1901.`)));
    paths.push(other);
  }
});
afterAll(async () => { await fake.close(); });

describe('61차: 수합 진행은 늘기만 한다', () => {
  it('서식이 다른 문서를 AI 로 뽑는 동안에도 진행 비율이 줄지 않는다', async () => {
    const seen: ProgressData[] = [];
    const r = await progressSink.run((d) => seen.push(d), () => collectGather({ paths, roster: ['총무과', '기획예산과', '교통행정과', '도로과'], use_ai: true }, new AbortController().signal));
    expect(r.by_kind.ai).toBe(2);
    const ratios = seen.filter((d) => d.total > 0).map((d) => d.current / d.total);
    for (let i = 1; i < ratios.length; i++) expect(ratios[i], `${i}번째 알림: ${seen.map((d) => `${d.current}/${d.total}`).join(' ')}`).toBeGreaterThanOrEqual(ratios[i - 1]);
    // AI 뽑기의 문서별 진행은 글로 붙는다
    expect(seen.some((d) => /AI로 뽑는 중 · .*에서 뽑는 중 \(2\/2\)/.test(d.message))).toBe(true);
    expect(ratios.at(-1)).toBe(1);
  }, 60_000);
});
