/** 65차 리뷰: "가려서 채워 줘" 라고 해도 서식 칸과 이어 물은 대화 답에 원래 주민등록번호가 들어갔다 (가짜 외부 AI 서버) */

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: () => {}, sendToken: () => {} }));

import { startFakeOpenAi, type FakeServer } from './ai-fake-server.js';
import { reload, updateSettings } from '../src/infra/config.js';
import { chatWithDocs } from '../src/core/ai/chat.js';
import { suggestFill } from '../src/core/ai/fill.js';

let fake: FakeServer;
let reply = '';
let path = '';
const sig = () => new AbortController().signal;

beforeAll(async () => {
  const data = mkdtempSync(join(tmpdir(), 'kordoc-review65-keep-'));
  path = join(data, '민원.md');
  writeFileSync(path, '# 민원 접수\n\n신청인 홍길동\n\n주민등록번호 900101-1234567\n\n연락처 010-1234-5678\n');
  writeFileSync(join(data, 'settings.json'), JSON.stringify({ convert: { ocr: 'off', output_dir: data } }));
  process.env.KORDOC_AI_DATA_DIR = data;
  reload();
  fake = await startFakeOpenAi({ reply: () => reply });
  await updateSettings({ privacy: { offline: false }, ai: { provider: 'openai', redact_before_cloud: true, timeout_ms: 30000, openai: { base_url: `${fake.url}/v1`, model: 'fake-model:cloud', api_key: '' } } });
});
afterAll(async () => { await fake?.close(); });

describe('가리라는 말이 있으면 되돌리지 않는다', () => {
  it('서식 칸 채우기: 지시나 메모에 가리라고 적은 때만', async () => {
    reply = JSON.stringify({ 신청인: '홍길동', 연락처: '010-●●●●-5678', 주민등록번호: '900101-●●●●●●●' });
    const go = (p: { instruction?: string; note?: string }) => suggestFill({ fields: ['신청인', '연락처', '주민등록번호'], references: [path], ...p }, sig());
    const want = { 신청인: '홍길동', 연락처: '010-●●●●-5678', 주민등록번호: '900101-●●●●●●●' };
    expect((await go({ instruction: '공개용 접수 대장이니 주민번호와 전화번호는 가려서 채워 줘' })).values).toEqual(want);
    expect((await go({ note: '전화번호는 가려 줘' })).values).toEqual(want);
    expect((await go({ instruction: '접수 대장' })).values).toEqual({ 신청인: '홍길동', 연락처: '010-1234-5678', 주민등록번호: '900101-1234567' });
  });

  it('서식 칸 채우기: 가리라고 해도 내 기관 연락처는 되돌린다 ("공개용 공고문" 의 문의처가 ● 로 들어갔다)', async () => {
    await updateSettings({ org: { name: '가온시', phone: '02-450-1234' } });
    const go = (out: string, references?: string[]) => { reply = JSON.stringify({ 문의처: out }); return suggestFill({ fields: ['문의처'], references, instruction: '누리집 공개용 공고문' }, sig()); };
    expect((await go('02-●●●-1234')).values).toEqual({ 문의처: '02-450-1234' });
    // 같은 모양으로 가려진 다른 번호가 문서에 있으면 누구 것인지 모르니 둔다
    const other = `${path}.2.md`;
    writeFileSync(other, '신청인 홍길동 02-777-1234');
    expect((await go('02-●●●-1234', [other])).values).toEqual({ 문의처: '02-●●●-1234' });
  });

  it('문서와 대화: 가려 요약한 뒤 "더 짧게" 라고 이어 물은 답도', async () => {
    reply = '신청인 연락처는 010-●●●●-5678 입니다 [1].';
    const history = [{ role: 'user' as const, content: '게시판에 올릴 거라 개인정보를 가려서 요약해 줘' }, { role: 'assistant' as const, content: reply }];
    expect((await chatWithDocs({ paths: [path], question: '한 문장으로 더 짧게 해 줘', history }, sig())).answer).toContain('010-●●●●-5678');
    expect((await chatWithDocs({ paths: [path], question: '담당자 연락처가 뭐야?', history }, sig())).answer).toContain('010-1234-5678');
  });
});
