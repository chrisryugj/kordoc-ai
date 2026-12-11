/** 49차 리뷰: 외부 AI 가림 되돌리기(이웃한 가린 값)·구독 프로그램 시간 상한·보내다 끊긴 로그인·v1 평문 키 다시 지우기
 *  구독 프로그램은 가짜(tests/fixtures/fake-*.mjs)로만. 앱 데이터·정책·v1 설정은 임시 폴더 */

import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from './tmp-dirs.js';

vi.setConfig({ testTimeout: 60_000 });
// 대답 토큰 알림을 시험 출력에 쓰지 않게
vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: () => {}, sendToken: () => {} }));

import { DEFAULT_REDACT_RULES } from 'kordoc';
import { redactForCloud } from '../src/core/redact/rules.js';
import { ask, maskTable, restoreWith } from '../src/infra/llm/index.js';
import { reload, updateSettings } from '../src/infra/config.js';
import { aiStatus } from '../src/core/ai/status.js';
import { createClaudeCodeProvider } from '../src/infra/llm/claude-code.js';
import { createCodexProvider, forgetCodexSafety } from '../src/infra/llm/codex.js';
import { SubscriptionError } from '../src/infra/llm/subscription/errors.js';
import { forgetLogins, lastLogin } from '../src/infra/llm/subscription/login.js';
import { runProgram, type Program, type SpawnFn } from '../src/infra/llm/subscription/program.js';
import { RpcRouter } from '../src/rpc/router.js';
import { registerAi } from '../src/rpc/methods/ai.js';

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-r49-sub-data-');
const work = tempDir('kordoc-r49-sub-');
// 가짜 프로그램은 사본으로 띄운다 (레포의 fixtures 폴더에 무엇도 쓰지 않게)
const fixture = (name: string) => {
  const to = join(work, name);
  if (!existsSync(to)) copyFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), to);
  return to;
};
const usePolicy = (ai: Record<string, unknown>) => {
  const file = join(work, `policy-${Date.now()}.json`);
  writeFileSync(file, JSON.stringify({ version: 1, defaults: { ai } }));
  process.env.KORDOC_AI_POLICY = file;
  reload();
};
afterAll(() => { delete process.env.KORDOC_AI_POLICY; reload(); });

const RULES = [...DEFAULT_REDACT_RULES, 'address' as const];
const masked = (s: string) => redactForCloud(s, { rules: RULES }).text;
/** 답이 보낸 가린 글을 그대로 옮겨 왔을 때 되돌린 글 */
const roundTrip = (src: string) => restoreWith(maskTable(src), masked(src));

describe('A. 가린 값 바로 뒤(빈칸·쉼표·괄호만 사이)에 온 다른 가린 값도 되돌린다', () => {
  it('주민번호 뒤 ", " 로 이어진 전화', () => {
    const src = '신청인 900101-1234568, 010-1234-5678 입니다';
    expect(maskTable(src).map(([m]) => m)).toContain('010-●●●●-5678');
    expect(roundTrip(src)).toBe(src);
  });

  it('"(주소, 전화)" 꼴의 전화', () => {
    const src = '민원인(서울특별시 광진구 자양로 117, 010-1234-5678)이 신청함';
    expect(roundTrip(src)).toBe(src);
  });

  it('● 글머리표 바로 뒤의 전화', () => {
    const src = '연락처\n● 010-1234-5678\n● 02-450-7114';
    expect(roundTrip(src)).toBe(src);
  });

  it('바로 뒤에 가린 계좌가 이어진 전화', () => {
    const src = '연락처·계좌 010-1234-5678, 123456-01-234567';
    expect(masked(src)).toContain('●●●●●●-●●-234567');
    expect(roundTrip(src)).toBe(src);
  });

  it('긴 가림 덩이의 앞부분은 여전히 다른 사람 주소로 바꾸지 않는다 (44차)', () => {
    expect(restoreWith([['●●● ●●', '달빛로 56']], '갑의 주소는 가온시 ●●● ●● ●●●● ●●●●● 입니다.')).toBe('갑의 주소는 가온시 ●●● ●● ●●●● ●●●●● 입니다.');
    expect(restoreWith([['●●● ●●', '달빛로 56']], '병의 주소는 가온시 ●●● ●● 입니다.')).toBe('병의 주소는 가온시 달빛로 56 입니다.');
  });

  it('ask() 끝까지: 가짜 Claude Code 가 받은 가린 글을 그대로 답하면 원래 글로 돌아오고 남은 ● 가 없다', async () => {
    usePolicy({ claude_code: { cli_path: fixture('fake-claude-echo.mjs') } });
    await updateSettings({ privacy: { offline: false }, ai: { provider: 'claude-code', allow_subscription: true, redact_before_cloud: true, timeout_ms: 10_000, claude_code: { model: '' } } });
    forgetLogins();
    const src = '민원인(서울특별시 광진구 자양로 117, 010-1234-5678)';
    const r = await ask({ messages: [{ role: 'user', content: src }], signal: new AbortController().signal, stream: false });
    expect(r.redacted).toBeGreaterThan(0);
    expect(r.text).toContain('●');
    const back = r.restore(r.text);
    expect(back).toBe(src);
    expect(r.unresolved(back)).toBe(false);
  });
});

describe('B. 부른 쪽이 건 시간 상한은 "취소"가 아니라 시간 초과로 알린다', () => {
  it('runProgram: AbortSignal.timeout 으로 끝나면 SubscriptionError(timeout), 사용자 멈춤은 그대로 AbortError', async () => {
    const slow = fixture('fake-codex-slow.mjs');
    const prog: Program = { provider: 'codex', command: process.execPath, lead: [slow], entry: slow };
    const e = await runProgram(prog, ['update'], { signal: AbortSignal.any([new AbortController().signal, AbortSignal.timeout(400)]), idleMs: 30_000 }).then(() => null, (x) => x);
    expect(e).toBeInstanceOf(SubscriptionError);
    expect((e as SubscriptionError).kind).toBe('timeout');
    expect((e as Error).message).not.toMatch(/0초/);
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 300);
    const stop = await runProgram(prog, ['update'], { signal: ac.signal, idleMs: 30_000 }).then(() => null, (x) => x);
    expect((stop as Error).name).toBe('AbortError');
  });

  it('ai_subscription_models(codex) 가 30초 안에 목록을 못 받으면 "Request cancelled" 가 아니라 할 일이 든 한국어', async () => {
    usePolicy({ codex: { cli_path: fixture('fake-codex-slow.mjs') } });
    await updateSettings({ privacy: { offline: false }, ai: { provider: 'codex', allow_subscription: true } });
    const router = new RpcRouter();
    registerAi(router);
    const r = await router.dispatch('ai_subscription_models', { provider: 'codex' }, 1);
    expect(r.error?.message).not.toBe('Request cancelled');
    expect(r.error?.message).toMatch(/모델 목록.*다시/);
  });
});

describe('C. 보내다 "로그인 안 됨"으로 끝나면 로그인됨 기억을 버린다', () => {
  const LOG = join(work, 'c-fake.jsonl');
  const prog = (provider: 'claude-code' | 'codex', file: string, env: Record<string, string>): Program =>
    ({ provider, command: process.execPath, lead: [fileURLToPath(new URL(`./fixtures/${file}`, import.meta.url))], entry: file, env: { ...env, FAKE_LOG: LOG } });
  const runs = () => (existsSync(LOG) ? readFileSync(LOG, 'utf-8').trim().split('\n').map((l) => JSON.parse(l)).filter((e) => e.kind === 'run') : []);
  const req = () => ({ messages: [{ role: 'user' as const, content: '가온시 민원 처리 현황 요약' }], signal: new AbortController().signal });
  const spawnFn = ((c: string, a: string[], o: Parameters<typeof spawn>[2]) => spawn(c, a, o)) as unknown as SpawnFn;
  beforeEach(() => { writeFileSync(LOG, ''); forgetLogins(); forgetCodexSafety(); });

  it('Claude: 상태 확인은 로그인됨인데 질문이 signed-out 이면 마지막 확인이 signed-out 이 되고 화면의 "AI 연결됨"이 꺼진다', async () => {
    await updateSettings({ privacy: { offline: false }, ai: { provider: 'claude-code', allow_subscription: true } });
    const p = createClaudeCodeProvider({ model: '', cli_path: '' }, 10_000, { find: async () => prog('claude-code', 'fake-claude.mjs', { FAKE_CLAUDE_MODE: 'auth' }), spawn: spawnFn });
    const e = await p.chat(req()).then(() => null, (x) => x);
    expect(e?.kind).toBe('signed-out');
    expect(lastLogin('claude-code')?.state).toBe('signed-out');
    expect(aiStatus().configured).toBe(false);
  });

  it('Claude: 그다음 요청(1분 안)은 로그인을 다시 확인한다', async () => {
    const p = createClaudeCodeProvider({ model: '', cli_path: '' }, 10_000, { find: async () => prog('claude-code', 'fake-claude.mjs', { FAKE_CLAUDE_MODE: 'auth' }), spawn: spawnFn });
    await p.chat(req()).catch(() => {});
    const before = runs().filter((r) => r.args[0] === 'auth').length;
    await p.chat(req()).catch(() => {});
    expect(runs().filter((r) => r.args[0] === 'auth').length).toBe(before + 1);
  });

  it('Codex: 질문이 401(signed-out)이면 마지막 확인이 ready 로 남지 않는다', async () => {
    const p = createCodexProvider({ model: '', cli_path: '' }, 10_000, { find: async () => prog('codex', 'fake-codex.mjs', { FAKE_CODEX_MODE: 'signedout' }), spawn: spawnFn });
    const e = await p.chat(req()).then(() => null, (x) => x);
    expect(e?.kind).toBe('signed-out');
    expect(lastLogin('codex')?.state).toBe('signed-out');
  });
});

describe('D. v1 평문 키를 처음 이관 때 못 지웠으면 다음 실행에서 다시 지운다', () => {
  const root = tempDir('kordoc-r49-v1-');
  const appdata = join(root, 'Roaming');
  const data = join(root, 'data');
  // 데이터 폴더를 따로 준 실행의 v1 자리는 그 폴더의 config/settings.yaml (실제 홈의 v1 은 보지 않는다)
  const v1dir = join(data, 'config');
  const v1 = join(v1dir, 'settings.yaml');
  const KEY = 'AIzaSy-r49-가온시-plain-key';
  const prev = { appdata: process.env.APPDATA, data: process.env.KORDOC_AI_DATA_DIR };
  afterAll(() => {
    try { chmodSync(v1dir, 0o755); } catch { /* 이미 됨 */ }
    if (prev.appdata === undefined) delete process.env.APPDATA; else process.env.APPDATA = prev.appdata;
    process.env.KORDOC_AI_DATA_DIR = prev.data;
    reload();
  });
  const until = async (ok: () => boolean, ms = 5000) => { const t = Date.now(); while (!ok() && Date.now() - t < ms) await new Promise((r) => setTimeout(r, 50)); };

  // 폴더 쓰기 막기는 POSIX 권한으로 흉내 낸다 (Windows 는 폴더 읽기 전용 표시가 쓰기를 막지 않는다)
  it.skipIf(process.platform === 'win32')('이관 때 v1 폴더에 쓸 수 없어 못 지운 키를, 설정 파일에 옮겨 쓴 키와 같으면 다음 읽기에서 지운다', async () => {
    delete process.env.KORDOC_AI_POLICY;
    mkdirSync(v1dir, { recursive: true });
    mkdirSync(data, { recursive: true });
    writeFileSync(v1, `gemini:\n  api_key: ${KEY}\nconvert:\n  output_dir: ${join(root, 'out')}\n`);
    process.env.APPDATA = appdata;
    process.env.KORDOC_AI_DATA_DIR = data;
    chmodSync(v1dir, 0o555);
    reload();
    await until(() => existsSync(join(data, 'settings.json')));
    await new Promise((r) => setTimeout(r, 300));
    expect(readFileSync(join(data, 'settings.json'), 'utf-8')).toContain(KEY);
    expect(readFileSync(v1, 'utf-8')).toContain(KEY); // 첫 지우기는 실패

    chmodSync(v1dir, 0o755); // 다음 실행: 이제 쓸 수 있다
    reload();
    await until(() => !readFileSync(v1, 'utf-8').includes(KEY));
    expect(readFileSync(v1, 'utf-8')).not.toContain(KEY);
    expect(readFileSync(v1, 'utf-8')).toContain('output_dir'); // 키만 지운다
  });
});
