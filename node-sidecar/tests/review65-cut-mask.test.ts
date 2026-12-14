/** 65차 리뷰: 글을 먼저 자르고 나중에 가려서, 반쪽이 된 주민등록번호·전화번호가 외부 AI 로 그대로 나갔다
 *  (문서 찾기 발췌, 편집기 AI 글 찾기·문맥, 문서 대화 조각, 도구 결과 자르기, 법령 인용 문장) */

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import init, { HwpDocument } from '@rhwp/core';
import * as ops from '../studio-plugin/kordoc-ai-ops.mjs';
import { createHwpSkill } from '../../src/lib/hwp-agent/tools';
import { AI_PLUGIN_FILES } from '../../scripts/rhwp-patches.mjs';
import { toMessages } from '../src/core/ai/agent-step.js';
import { loadDoc, selectPassages } from '../src/core/ai/docs.js';
import { citingSentence } from '../src/core/law/match.js';
import { findHits } from '../src/core/search/index.js';
import { maskForCloud } from '../src/infra/llm/index.js';

const require = createRequire(import.meta.url);
beforeAll(async () => {
  await init({ module_or_path: readFileSync(join(dirname(require.resolve('@rhwp/core')), 'rhwp_bg.wasm')) });
});

/** 가린 글에 남은 번호 조각: 주민 뒤 자리·전화 가운데 자리·전자우편 아이디·계좌 */
const left = (t: string) => [...maskForCloud(t).matchAll(/123456|234567|(?<!\d)1234(?!\d)|010-?\s?12|1234-5|gildong|hong@|110-123/g)].map((m) => m[0]);
const pads = Array.from({ length: 48 }, (_, n) => '가나다 '.repeat(20).slice(0, n));
const SECRETS = ['900101-1234567', '900101 - 1234567', '010-1234-5678', '010 1234 5678', '(02) 1234-5678', 'hong.gildong@korea.kr', '900101 | - | 1234567', '010 | 1234 | 5678'];

describe('문서 찾기 발췌', () => {
  it('찾은 낱말 앞뒤 어느 자리에서 잘려도 번호 조각이 남지 않는다', () => {
    for (const s of SECRETS) for (const pad of pads) {
      for (const text of [`이서준 ${pad}${s} 끝 ${'나머지 글 '.repeat(20)}`, `${'앞 글 '.repeat(20)} ${s} ${pad}이서준`]) {
        const out = findHits([{ text }], '이서준', 5)[0].excerpt;
        expect(left(out), `${s} / ${out}`).toEqual([]);
      }
    }
  });

  it('번호 일부로 찾아도, 주소 가운데나 이름표와 계좌 사이에서 잘려도 가려진다', () => {
    const row = '| 박하늘 | 총무과 | 900101-1234567 | 010-1234-5678 |';
    for (const h of findHits([{ text: `${row}\n${row}\n${row}` }], '010', 9)) expect(left(h.excerpt)).toEqual([]);
    for (const pad of pads) {
      expect(maskForCloud(findHits([{ text: `신청인 주소는 가온시 한빛로 117, 101동 1004호 ${pad}이서준` }], '이서준', 1)[0].excerpt)).not.toMatch(/117|1004/);
      expect(left(findHits([{ text: `환급 계좌번호 110-123-456789 이며 ${pad}이서준` }], '이서준', 1)[0].excerpt)).toEqual([]);
    }
  });

  it('번호가 없는 글은 종전대로 앞뒤 40자', () => {
    const text = `${'가'.repeat(60)}이서준${'나'.repeat(60)}`;
    expect(findHits([{ text }], '이서준', 1)[0].excerpt).toBe(`…${'가'.repeat(40)}이서준${'나'.repeat(40)}…`);
  });
});

/** 문단들로 만든 문서의 편집기 AI 도구 */
async function open(lines: string[]) {
  const doc = HwpDocument.createEmpty();
  doc.createBlankDocument();
  lines.forEach((t, i) => {
    if (i > 0) doc.splitParagraph(0, i - 1, doc.getParagraphLength(0, i - 1));
    doc.insertText(0, i, 0, t);
  });
  const bridge = new Proxy({}, { get: (_t, m: string) => async (a: unknown) => (ops as unknown as Record<string, (d: unknown, a: unknown) => unknown>)[m](doc, a ?? {}) });
  const h = createHwpSkill({ bridge: bridge as never });
  await h.refreshContext();
  return { context: h.skill.buildContext!(), find: async (text: string) => (await h.skill.executeTool({ id: 'x', name: 'find_text', input: { text } })).output };
}

describe('편집기 AI', () => {
  it('find_text: 앞뒤 글이 번호 가운데서 잘리거나 [ ] 가 번호를 가르지 않는다', async () => {
    const d = await open(['신청인의 주민등록번호: 900101-1234567 입니다', '담당자 홍가상 010-1234-5678 로 연락', '홍가상 / 가나다라마 hong.gildong@korea.kr 으로 보냄']);
    for (const q of ['주민등록번호', '010-', '1234', '홍가상', '로 연락', '입니다', '보냄', '@']) expect(left(await d.find(q)), q).toEqual([]);
    // 번호가 아닌 글은 찾은 글만 [ ] 로
    expect(await d.find('담당자')).toContain('[담당자] 홍가상');
  });

  it('find_text: 주소 가운데서 잘리거나 [ ] 가 주소를 가르지 않는다', async () => {
    const d = await open(['신청인 주소는 가온시 한빛구 자양로 117, 101동 1004호 홍가상 귀하', '홍가상 (가온시 한빛구 중앙동 12-3 2층) 으로 보냄', '가온시 한빛구 도로 정비 3건']);
    for (const q of ['한빛구', '자양로', '1004호', '홍가상', '귀하', '보냄', '중앙동', '주소는']) expect(maskForCloud(await d.find(q)), q).not.toMatch(/117|1004|12-3/);
    expect(await d.find('정비')).toContain('한빛구 도로 [정비] 3건');
  });

  it('문맥: 문단 앞 160자가 번호 가운데서 끝나지 않는다', async () => {
    const lines = Array.from({ length: 24 }, (_, n) => `${'가'.repeat(139 + n)} 연락처 010-1234-5678 로 문의 바랍니다. ${'나'.repeat(40)}`);
    const { context } = await open(lines);
    expect(context).toContain('…(전체 ');
    expect(left(context)).toEqual([]);
  });

  it('자르기 파일도 스튜디오에 같이 싣는다', () => {
    for (const f of AI_PLUGIN_FILES) {
      const src = readFileSync(new URL(`../studio-plugin/${f}`, import.meta.url), 'utf-8');
      for (const m of src.matchAll(/from '\.\/([^']+)'/g)) expect(AI_PLUGIN_FILES).toContain(m[1]);
    }
  });
});

describe('AI 에 싣는 조각', () => {
  const doc = async (name: string, text: string) => {
    const p = join(mkdtempSync(join(tmpdir(), 'kordoc-cut65-')), name);
    writeFileSync(p, text);
    return loadDoc(p, new AbortController().signal);
  };

  it('1,400자 넘는 한 줄을 나눈 조각 경계가 번호를 가르지 않고, 이으면 원문이다', async () => {
    for (let n = 0; n < 24; n++) {
      const line = `${'가'.repeat(675 + n)} 주민등록번호 900101-1234567 ${'나'.repeat(660)} 010 1234 5678 ${'다'.repeat(300)}`;
      const d = await doc(`회의록${n}.md`, line);
      expect(d.passages.length).toBeGreaterThan(1);
      expect(d.passages.map((p) => p.text).join('')).toBe(line);
      for (const p of d.passages) expect(left(p.text)).toEqual([]);
      expect(left(selectPassages(d.passages.slice(0, 1), '', 0).selected[0].text)).toEqual([]);
    }
  });

  it('긴 명부를 나눈 둘째 조각부터도 열 머리를 되풀이해 전화 열을 가린다', async () => {
    const rows = Array.from({ length: 60 }, (_, i) => `| 직원${i} | 가온시 총무과 서무팀 | 10${String(23456700 + i)} |`);
    for (const head of ['| 성명 | 부서 | 연락처 |\n| --- | --- | --- |', '| 직원 명부 |  |  |\n| --- | --- | --- |\n| 성명 | 부서 | 연락처 |']) {
      const d = await doc('명부.md', `${head}\n${rows.join('\n')}`);
      expect(d.passages.length).toBeGreaterThan(2);
      const sent = maskForCloud(d.passages.map((p, i) => `[${i + 1}] (명부.md)\n${p.text}`).join('\n\n'));
      expect(sent.match(/10234567\d\d/g) ?? []).toEqual([]);
      // 줄은 하나도 빠지거나 겹치지 않는다
      expect(d.passages.flatMap((p) => p.text.match(/직원\d+/g) ?? [])).toEqual(rows.map((_, i) => `직원${i}`));
    }
  });

  it('도구 결과 자르기: 빈칸으로 띄운 번호 가운데서도 자르지 않는다', () => {
    for (let n = 0; n < 14; n++) {
      const output = `${'가 '.repeat(490)}${'나'.repeat(n + 6)} 010 1234 5678 900101 - 1234567 ${'다'.repeat(400)}`;
      const body = toMessages([{ role: 'tool', results: [{ id: 'a', name: 'x', output }] }], 1000)[0].content.split('\n(결과가 길어')[0];
      expect(left(body)).toEqual([]);
    }
  });

  it('법령 인용 문장 240자', () => {
    for (let n = 0; n < 20; n++) {
      const text = `「가온법」 제3조에 따라 ${'가'.repeat(200 + n)} 주민등록번호 900101-1234567 을 적는다 ${'나'.repeat(80)}`;
      expect(left(citingSentence(text, 0, 10))).toEqual([]);
    }
  });
});
