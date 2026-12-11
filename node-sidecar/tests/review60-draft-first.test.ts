/** 60차 리뷰 M2: 초안 2단계(표기법 고쳐 쓰기)에서 멈추면 결과가 오지 않아, 화면에 다듬기 전 토큰 글(가림 ● 그대로·인사말·
 *  "2026. 10. 5." 가 "1. 5." 로 깨지는 날짜 줄)이 남고 그대로 한글 문서로 만들 수 있었다.
 *  엔진이 2단계 전에 다듬은 첫 초안(되돌리기·인사 걷기·날짜 줄 이스케이프)을 ai_replace 로 먼저 보낸다 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { join } from 'node:path';
import { startFakeOpenAi, lastUser, type ChatBody, type FakeServer } from './ai-fake-server.js';

const replaced = vi.hoisted(() => [] as string[]);
vi.mock('../src/infra/progress.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/infra/progress.js')>()),
  sendProgress: () => {},
  sendToken: () => {},
  sendReplace: (t: string) => { replaced.push(t); },
}));
// 2단계에서 사용자가 멈춘 것처럼
const stop = vi.hoisted(() => ({ ctrl: null as AbortController | null }));
vi.mock('../src/infra/llm/index.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/infra/llm/index.js')>();
  const ask = (o: Parameters<typeof real.ask>[0]) => {
    if (o.schema && stop.ctrl) { stop.ctrl.abort(); return Promise.reject(new DOMException('멈춤', 'AbortError')); }
    return real.ask(o);
  };
  return { ...real, ask };
});

import { updateSettings } from '../src/infra/config.js';
import { draftDocument } from '../src/core/ai/draft.js';
import { tempDir } from './tmp-dirs.js';

const dir = tempDir('kordoc-r60-draftfirst-');
process.env.KORDOC_AI_DATA_DIR = join(dir);

let fake: FakeServer;
let reply: (b: ChatBody) => string = () => '';
beforeAll(async () => {
  fake = await startFakeOpenAi({ reply: (b) => reply(b) });
  // 이름 끝 ":cloud" 모델은 외부 AI 로 보아 보낼 글을 가린다
  await updateSettings({ privacy: { offline: false }, ai: { provider: 'openai', redact_before_cloud: true, timeout_ms: 30000, openai: { base_url: `${fake.url}/v1`, model: 'fake-model:cloud', api_key: '' } } });
});
afterAll(async () => { await fake.close(); });

describe('60차 M2: 2단계 전에 다듬은 첫 초안을 화면에 보낸다', () => {
  it('고쳐 쓰는 동안 멈춰도 화면은 되돌린·인사를 걷은·날짜 줄을 지킨 첫 초안을 들고 있다', async () => {
    replaced.length = 0;
    let masked = '';
    reply = (b) => {
      // 보낸 글에서 가린 전화 꼴을 그대로 옮겨 쓴다 (외부 AI 가 쓰는 꼴)
      masked = /010-[^\s,.]*●[^\s,.]*/.exec(lastUser(b))?.[0] ?? '';
      return `# 체육대회 참가 회신\n\n2026. 10. 5.\n\n1. 관련: 총무과-1234(2026.3.5.)\n2. 귀 기관의 무궁한 발전을 기원합니다.\n3. 참가 인원을 회신합니다. 문의: ${masked}`;
    };
    stop.ctrl = new AbortController();
    try {
      await expect(draftDocument({ instruction: '체육대회 참가 회신 공문을 써 줘. 문의 전화는 010-2345-6789', preset: '기안문' }, stop.ctrl.signal)).rejects.toThrow(/멈춤/);
    } finally {
      stop.ctrl = null;
    }
    expect(masked).toContain('●');
    expect(replaced).toHaveLength(1);
    const first = replaced[0];
    expect(first).toContain('010-2345-6789');
    expect(first).not.toContain('●');
    expect(first).not.toContain('무궁한 발전');
    expect(first.split('\n')).toContain('2026\\. 10. 5.');
    expect(first).toContain('참가 인원을 회신합니다.');
  });

  it('고칠 표기법 오류가 없으면(2단계 없음) 따로 보내지 않는다', async () => {
    replaced.length = 0;
    reply = () => '# 체육대회 참가 회신\n\n1. 참가 인원을 회신합니다.';
    const r = await draftDocument({ instruction: '체육대회 참가 회신 공문을 써 줘', preset: '기안문' }, new AbortController().signal);
    expect(r.markdown).toContain('참가 인원을 회신합니다.');
    expect(replaced).toEqual([]);
  });
});
