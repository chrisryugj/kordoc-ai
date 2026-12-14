/** 65차 리뷰: 편집기 AI 가 앞부분만 받은 긴 문단을 통째로 고쳐 쓰면 뒷문장이 말없이 사라졌다 (실제 rhwp 문서 + 실제 도구) */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import init, { HwpDocument } from '@rhwp/core';
import * as ops from '../studio-plugin/kordoc-ai-ops.mjs';
import { createHwpSkill, SYSTEM } from '../../src/lib/hwp-agent/tools';
import { fitMessages, toMessages } from '../src/core/ai/agent-step.js';

const require = createRequire(import.meta.url);
beforeAll(async () => {
  await init({ module_or_path: readFileSync(join(dirname(require.resolve('@rhwp/core')), 'rhwp_bg.wasm')) });
});

/** 12항짜리 긴 문단 (593자) */
const LONG = Array.from({ length: 12 }, (_, i) => `제${i + 1}항 지원금 ${i + 1}00만 원은 대상 여부를 확인한 뒤 기한 안에 신청인 계좌로 지급한다.`).join(' ');

/** 문단들로 만든 문서와 그 문서를 고치는 편집기 AI 도구 (플러그인처럼 거절은 { error } 로) */
async function open(lines: string[]) {
  const doc = HwpDocument.createEmpty();
  doc.createBlankDocument();
  lines.forEach((t, i) => {
    if (i > 0) doc.splitParagraph(0, i - 1, doc.getParagraphLength(0, i - 1));
    doc.insertText(0, i, 0, t);
  });
  const bridge = new Proxy({}, {
    get: (_t, m: string) => async (a: unknown) => {
      try { return (ops as unknown as Record<string, (d: unknown, a: unknown) => unknown>)[m](doc, a ?? {}); } catch (e) {
        if (e instanceof ops.OpError) return { error: e.message };
        throw e;
      }
    },
  });
  const h = createHwpSkill({ bridge: bridge as never });
  await h.refreshContext();
  const run = (name: string, input: Record<string, unknown>) => h.skill.executeTool({ id: 'x', name, input });
  const para = (i: number) => doc.getTextRange(0, i, 0, doc.getParagraphLength(0, i));
  /** 모델이 본 글에서 문단 줄 하나 ("[0.0] …" 의 글) */
  const line = (out: string, id: string) => out.split('\n').find((l) => l.startsWith(`[${id}] `))?.slice(id.length + 3) ?? '';
  return { h, run, para, line };
}

describe('앞부분만 본 문단은 통째로 고쳐 쓰지 않는다', () => {
  it('문맥(앞 160자)만 보고 고쳐 쓴 340자 문단은 거절하고 글을 그대로 둔다', async () => {
    const d = await open(['제목', LONG.slice(0, 340)]);
    const seen = d.line(d.h.skill.buildContext!(), '0.1');
    expect(seen).toContain('(전체 340자)');
    const r = await d.run('rewrite_paragraph', { id: '0.1', text: seen.replace(/…\(전체.*$/, '').replaceAll('확인한 뒤', '확인하고') });
    expect(r.isError).toBe(true);
    expect(r.output).toContain('from=1');
    expect(d.para(1)).toBe(LONG.slice(0, 340));
  });

  it('read_document 는 본문 문단을 끝까지 싣고, 그것을 다듬어 쓰면 된다 (593자 → 392자로 잘리던 것)', async () => {
    const d = await open([LONG]);
    const seen = d.line((await d.run('read_document', {})).output, '0.0');
    expect(seen).toBe(LONG);
    const r = await d.run('rewrite_paragraph', { id: '0.0', text: seen.replaceAll('확인한 뒤', '확인하고'), end: seen.slice(-60) });
    expect(r.isError).toBeUndefined();
    expect(d.para(0)).toBe(LONG.replaceAll('확인한 뒤', '확인하고'));
  });

  it('끝까지 본 문단은 end 에 끝 글을 적으면 훨씬 짧게도 줄인다. 되풀이되는 끝맺음이나 틀린 끝은 받지 않는다', async () => {
    const d = await open([LONG]);
    // "…신청인 계좌로 지급한다." 는 항마다 나와 끝까지 봤다는 근거가 못 된다 (앞부분에서도 베낄 수 있다)
    for (const end of ['신청인 계좌로 지급한다.', '제9항 지원금', '', undefined]) {
      const r = await d.run('rewrite_paragraph', { id: '0.0', text: '지원금은 확인 뒤 지급한다.', ...(end === undefined ? {} : { end }) });
      expect(r, String(end)).toMatchObject({ isError: true, output: expect.stringContaining('read_document') });
    }
    expect(d.para(0)).toBe(LONG);
    const ok = await d.run('rewrite_paragraph', { id: '0.0', text: '지원금은 확인 뒤 지급한다.', end: LONG.slice(-60) });
    expect(ok.isError).toBeUndefined();
    expect(d.para(0)).toBe('지원금은 확인 뒤 지급한다.');
  });

  it.each([
    ['띄어 쓴 문장이 되풀이되는 끝', `앞부분 ${'지 원 금 은 확 인 한 뒤 신 청 인 계 좌 로 바 로 지 급 한 다 . '.repeat(8).trim()}`],
    ['끝에 빈칸이 긴 문단', `${'가나다라마바사 '.repeat(25)}끝맺음 글${' '.repeat(60)}`],
  ])('거절이 알려 준 글자 수만큼 end 에 적으면 된다: %s', async (_n, text) => {
    const d = await open([text]);
    const r = await d.run('rewrite_paragraph', { id: '0.0', text: '새 글', end: [...text].slice(-30).join('') });
    const n = Number(/마지막 (\d+)자/.exec(r.output)?.[1]);
    expect((await d.run('rewrite_paragraph', { id: '0.0', text: '새 글', end: [...text].slice(-n).join('') })).isError).toBeUndefined();
    expect(d.para(0)).toBe('새 글');
  });

  it('문맥에 다 실린 짧은 문단(160자까지)은 종전대로 바로 고쳐 쓴다', async () => {
    const d = await open(['제목', LONG.slice(0, 160)]);
    expect(d.line(d.h.skill.buildContext!(), '0.1')).toBe(LONG.slice(0, 160));
    expect((await d.run('rewrite_paragraph', { id: '0.1', text: '새 글' })).isError).toBeUndefined();
    expect(d.para(1)).toBe('새 글');
    expect(SYSTEM).toContain('(전체 N자)');
    // 문맥이 싣는 글자 수와 연산의 막이 기준은 같은 값
    const read = (p: string) => readFileSync(join(__dirname, p), 'utf-8');
    expect(/SEEN_CHARS = (\d+)/.exec(read('../studio-plugin/kordoc-ai-ops.mjs'))?.[1]).toBe(/CONTEXT_CHARS = (\d+)/.exec(read('../../src/lib/hwp-agent/tools.ts'))?.[1]);
  });
});

describe('맥락에 맞춰 자를 때 짧은 문단이 반쪽으로 실리지 않는다', () => {
  // 실린 줄은 모두 온전한 줄이어야 한다: 반쪽 문단은 160자 막이에 안 걸려 본 만큼으로 고쳐 쓰면 뒤가 사라진다
  const lines = Array.from({ length: 60 }, (_, i) => `[0.${i}] ${i}번째 문단은 사업 추진 근거와 일정을 설명하는 글입니다. `.padEnd(120, '가'));
  const whole = (text: string) => text.split('\n').filter((l) => l.startsWith('[0.')).every((l) => lines.includes(l));

  it('read_document 결과', () => {
    const output = `(문단 60개 가운데 0부터 끝까지)\n${lines.join('\n')}`;
    for (const cap of [1_000, 1_436, 3_333]) {
      const m = toMessages([{ role: 'user', text: '읽어' }, { role: 'assistant', text: '', calls: [] }, { role: 'tool', results: [{ id: 'a', name: 'read_document', output }] }], cap);
      expect(m[2].content).toContain('자만 실었습니다');
      expect(whole(m[2].content), String(cap)).toBe(true);
    }
  });

  it('요청에 붙인 문서 문맥', () => {
    for (const budget of [2_000, 2_777, 4_444]) {
      const m = fitMessages([{ role: 'user', text: '둘째 문단을 다듬어 줘', context: `문서 (문단 60개):\n${lines.join('\n')}` }], budget);
      expect(m[0].content).toContain('여기까지만 실었습니다');
      expect(m[0].content.length).toBeLessThanOrEqual(budget);
      expect(whole(m[0].content), String(budget)).toBe(true);
    }
  });
});
