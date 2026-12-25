/** 44차 리뷰: 개인정보 가리기 · 외부 AI 자동 가림·되돌리기
 *  다른 말로 시킨 가리기 · 다른 사람 주소 되돌리기 · 되돌리지 못한 ● 알림 · 줄바꿈으로 끊긴 번호 · 남길 것 부분 일치 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { markdownToHwpx } from 'kordoc';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: () => {}, sendToken: () => {} }));

import { startFakeOpenAi, type ChatBody, type FakeServer } from './ai-fake-server.js';
import { reload, updateSettings } from '../src/infra/config.js';
import { ANSWER_TOO_LONG, ask, maskTable, restoreWith } from '../src/infra/llm/index.js';
import { rewriteText } from '../src/core/ai/rewrite.js';
import { asksToMaskText } from '../src/core/ai/agent-step.js';
import { redactForCloud } from '../src/core/redact/rules.js';
import { swapper } from '../src/core/redact/preview.js';
import { keepMatcher, redact } from '../src/core/redact/index.js';
import { budget } from './cpu-time.js';

let fake: FakeServer;
let reply: (b: ChatBody) => string = () => '';
const sent = (b: ChatBody) => b.messages.filter((m) => m.role === 'user').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');
const sig = () => new AbortController().signal;

beforeAll(async () => {
  const data = mkdtempSync(join(tmpdir(), 'kordoc-redact44-'));
  writeFileSync(join(data, 'settings.json'), JSON.stringify({ convert: { ocr: 'off' } }));
  process.env.KORDOC_AI_DATA_DIR = data;
  reload();
  fake = await startFakeOpenAi({ reply: (b) => reply(b) });
  // 이름 끝 ":cloud" 모델은 외부 AI 로 보아 가리기가 켜진다
  await updateSettings({ privacy: { offline: false }, ai: { provider: 'openai', redact_before_cloud: true, timeout_ms: 20000, openai: { base_url: `${fake.url}/v1`, model: 'fake-model:cloud', api_key: '' } } });
});
afterAll(async () => { await fake?.close(); });

describe('44차: 가리라는 지시', () => {
  it.each(['개인정보는 가명처리해서 다시 써 줘', '연락처와 주민번호는 비공개 처리해서 다듬어 줘', '개인정보 블라인드 처리해 줘', '주민번호 뒷자리는 ●●●●●●● 로 바꿔 줘',
    '전화번호 가운데 자리는 별표 처리해서 공개용으로 다듬어 줘', '개인정보는 빼고 공개용으로 다듬어 줘', '공개 게시판에 올릴 거라 가려서 요약해 줘'])('%s', (t) => {
    expect(asksToMaskText(t)).toBe(true);
  });
  it('법령 별표·가리키는 말은 가리라는 말이 아니다', () => {
    expect(asksToMaskText('별표 1 서식의 번호 체계에 맞춰 다듬어 줘')).toBe(false);
    expect(asksToMaskText('이 번호가 가리키는 조문을 알려 줘')).toBe(false);
  });
  it('가명처리 지시면 고쳐 쓴 글에 원래 번호를 되돌려 넣지 않는다', async () => {
    reply = (b) => { const u = sent(b); const i = u.indexOf('[원문]\n'); return i >= 0 ? u.slice(i + 5) : u; };
    const r = await rewriteText({ text: '신청인 연락처 010-2345-6789', mode: 'custom', instruction: '개인정보는 가명처리해서 다시 써 줘' }, sig());
    expect(r.text).not.toContain('2345');
  });
});

describe('44차: 되돌리기', () => {
  it('긴 가림 덩이의 앞부분을 짧은 주소로 되돌리지 않는다 (빈칸·쉼표 너머 ● 도 같은 덩이)', () => {
    expect(restoreWith([['●●● ●●', '달빛로 56']], '갑의 주소는 가온시 ●●● ●● ●●●● ●●●●● 입니다.')).toBe('갑의 주소는 가온시 ●●● ●● ●●●● ●●●●● 입니다.');
    expect(restoreWith([['●●● ●●', '달빛로 56']], '병의 주소는 가온시 ●●● ●● 입니다.')).toBe('병의 주소는 가온시 달빛로 56 입니다.');
  });
  it('끝 네 자리가 같은 전화 둘처럼 되돌리지 못한 ● 가 남으면 고쳐 쓰기가 알린다', async () => {
    reply = (b) => { const u = sent(b); const i = u.indexOf('[원문]\n'); return i >= 0 ? u.slice(i + 5) : u; };
    const text = '담당 연락처는 010-2345-6789 이고, 신청인 연락처는 010-9876-6789 입니다.';
    // 앞 낱말(담당·신청인)이 그대로 남은 답은 둘 다 제 번호로 되돌아간다
    const kept = await rewriteText({ text, mode: 'polish' }, sig());
    expect(kept.text).toBe(text);
    expect(kept.note ?? '').not.toMatch(/되돌리지 못했습니다/);
    // 누구의 번호인지 알 수 없게 고쳐 쓴 답은 ● 로 두고 알린다
    reply = () => '연락처는 010-●●●●-6789 입니다.';
    const r = await rewriteText({ text, mode: 'polish' }, sig());
    expect(r.text).toContain('●');
    expect(r.note).toMatch(/되돌리지 못했습니다/);
  });
  it('모델이 가린 꼴을 조금 바꿔 옮기면(앞자리를 뺌) 되돌리지 못함으로 본다', async () => {
    reply = () => '끝자리 ●●●●-6789 인 번호';
    const r = await ask({ messages: [{ role: 'user', content: '연락처 010-2345-6789' }], signal: sig(), stream: false });
    expect(r.unresolved(r.restore(r.text))).toBe(true);
  });
});

describe('44차: 보낼 글 가리기', () => {
  it('강제 줄바꿈으로 끊긴 번호도 가려 보낸다 (목록 줄은 앞 줄에 붙이지 않는다)', () => {
    const t = redactForCloud('주민등록번호 900101-\n1234568\n연락처 010-2345-\n6789\n예산 1,000\n- 세부 항목').text;
    expect(t).not.toMatch(/1234568|2345/);
    expect(t).toContain('1,000\n- 세부 항목');
  });
  it('maskTable 은 끊긴 번호를 붙인 글로 만든다', () => {
    expect(maskTable('연락처 010-2345-\n6789').map(([, o]) => o)).toEqual(['010-2345-6789']);
  });
});

describe('44차: 남길 것', () => {
  it('남길 글 안에 낱말째 든 것만 남긴다', () => {
    const keep = keepMatcher(['김민수', '가온시 시청로 123', 'gaon.office@example.go.kr', '가온시청 031-123-4567']);
    expect(keep('김민')).toBe(false);
    expect(keep('시청로 1')).toBe(false);
    expect(keep('office@example.go.kr')).toBe(false);
    expect(keep('031-123-4567')).toBe(true);
    expect(keep('김민수')).toBe(true);
  });
  it('원문 자리를 주면 남길 글이 덮는 자리의 짧게 잡힌 주소는 남긴다', () => {
    const text = '기관 주소: 가온시 시청로 123 / 이웃 주소: 가온시 시청로 1';
    const keep = keepMatcher(['가온시 시청로 123']);
    expect(keep('시청로 1', text, text.indexOf('시청로 1'))).toBe(true);
    expect(keep('시청로 1', text, text.lastIndexOf('시청로 1'))).toBe(false);
  });
});

describe('44차: 가린 사본 쓰기', () => {
  it('숨긴 임시 이름에서 손질을 마치고 최종 이름으로 바꾼다 (임시 파일이 남지 않는다)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kordoc-redact44-out-'));
    const src = join(dir, '명부.hwpx');
    writeFileSync(src, Buffer.from(await markdownToHwpx('# 명부\n\n신청인 연락처 010-2345-6789, 주소 가온시 행복로 12, 101동 202호')));
    const r = await redact({ path: src, rules: ['phone', 'address'], suffix: '공개용', output_dir: dir }, sig());
    expect(r.output_path).toBe(join(dir, '명부_공개용.hwpx'));
    expect(readdirSync(dir).filter((f) => f.startsWith('.kordoc-redact-'))).toEqual([]);
  }, 60_000);
});

describe('44차: 미리보기 글 바꾸기', () => {
  it('긴 후보가 도중에 달라지면 마지막으로 맞은 앞부분만 가린다', () => {
    const swap = swapper([['주소', '이전'], ['주소지', '끝'], ['주소', ''], ['주소지명', '가림'], ['가림', '다른 글'], ['가', '무시']]);
    expect(swap('주소값주소지값주소지명가')).toBe('값끝값가림가');
    expect(swapper([['A&B', 'C&D']], (s) => s.replaceAll('&', '&amp;'))('A&amp;B')).toBe('C&amp;D');
  });
  it('긴 원문부터 한 번 훑어 바꾸고, 주소 1만 곳도 금방 끝난다', () => {
    expect(swapper([['시청로 1', '●●● ●'], ['시청로 123', '●●● ●●●']])('시청로 123 / 시청로 1')).toBe('●●● ●●● / ●●● ●');
    const pairs = Array.from({ length: 10_000 }, (_, i) => [`가온시 행복로 ${i}번길 ${i % 97}`, '●'.repeat(8)] as const);
    const text = pairs.map(([o]) => `주소 ${o}\n`).join('');
    const t0 = Date.now();
    const out = swapper(pairs)(text);
    expect(Date.now() - t0).toBeLessThan(budget(2000));
    expect(out).not.toMatch(/행복로/);
  });
});

describe('44차: 받는 글자 상한', () => {
  it('answerChars 를 주면 기본 상한(4.9만 자)을 넘는 긴 답도 받는다 (편집기 AI 큰 칸 채우기)', async () => {
    reply = () => '가'.repeat(60_000);
    await expect(ask({ messages: [{ role: 'user', content: '채워 줘' }], signal: sig(), stream: false })).rejects.toThrow(ANSWER_TOO_LONG);
    expect((await ask({ messages: [{ role: 'user', content: '채워 줘' }], signal: sig(), stream: false, answerChars: 240_000 })).text.length).toBe(60_000);
  });
});
