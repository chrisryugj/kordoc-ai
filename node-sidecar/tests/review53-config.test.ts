/** 53차 리뷰 설정 저장·이관·기관 배포 설정 (앱 데이터·정책·v1 설정은 임시 폴더)
 *  C1 v1 오프라인 모드였던 사용자도 이관 뒤 외부 AI(Gemini)로 켜졌고, 기관 정책 기본값의 AI 공급자를 이관 값이 가렸다
 *  C2 MCP 엔진(암호 키 없음)은 암호화된 법제처 아이디를 못 풀어 법령 점검이 늘 "아이디를 넣으세요"로 끝났다
 *  C3 깨진 settings.json 이 알림 없이 기본값으로 열려 폐쇄망 모드가 풀렸고, 저장은 디스크에 내리지 않고(fsync) 바꿔 넣었다.
 *     그 표지도 지출조서 서식 학습 같은 내부 저장 한 번에 사용자가 보기 전에 사라졌다
 *  C4 설정 칸 값의 타입을 보지 않아 결재선이 글자·문서번호 앞부분이 null 이면 서식 칸 채우기·기안문 결문이 TypeError
 *  C5 기관이 고정한 api_key 가 사용자가 바꾼 새 주소로 갔다
 *  C6 키 없는 실행에서 파일에 남은 평문 법제처 아이디 하나로 상관없는 저장까지 실패했다 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: () => {} }));

import { DEFAULT_SETTINGS, getSettings, maskSecrets, reload, updateSettings } from '../src/infra/config.js';
import { resetSecretKey, seal } from '../src/infra/secret-box.js';
import { logger } from '../src/infra/logger.js';
import { orgAutofill, orgDocFoot } from '../src/core/template/org.js';
import { lawCheck, lawTest, NOTE_NO_OC } from '../src/core/law/index.js';
import { RpcRouter } from '../src/rpc/router.js';
import { registerSystem } from '../src/rpc/methods/system.js';
import type { Settings } from '../src/types/index.js';
import { tempDir } from './tmp-dirs.js';

let base = '';
let data = '';
// update_settings 는 폐쇄망 환경 표지(KORDOC_OFFLINE)를 맞춘다: 다른 시험에 남지 않게 되돌린다
const saved = { APPDATA: process.env.APPDATA, KORDOC_AI_POLICY: process.env.KORDOC_AI_POLICY, KORDOC_AI_DATA_DIR: process.env.KORDOC_AI_DATA_DIR, KORDOC_OFFLINE: process.env.KORDOC_OFFLINE };
const router = new RpcRouter();
registerSystem(router);
/** 화면이 부르는 길(RPC)로 */
const rpcCall = async (method: string, params: Record<string, unknown>): Promise<Settings> => {
  const r = await router.dispatch(method, params, 1);
  if (r.error) throw new Error(r.error.message);
  return r.result as Settings;
};
/** 이관 저장(저장 줄: 임시 파일 sync 뒤 바꿔 넣기)이 끝나 settings.json 이 생길 때까지. 100ms 만 쉬었더니 sync 가 느린 윈도 CI 러너에서 파일이 아직 없었다 */
const settle = async () => {
  const end = Date.now() + 10_000;
  while (!existsSync(file()) && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
};
const file = () => join(data, 'settings.json');
const userFile = () => JSON.parse(readFileSync(file(), 'utf-8'));
const writeUser = (u: unknown) => writeFileSync(file(), typeof u === 'string' ? u : JSON.stringify(u));
const useKey = (k?: string) => { if (k) process.env.KORDOC_SECRET_KEY = k; else delete process.env.KORDOC_SECRET_KEY; resetSecretKey(); };
const newKey = () => randomBytes(32).toString('base64');
const writePolicy = (p: unknown) => {
  const f = join(base, 'policy.json');
  writeFileSync(f, JSON.stringify(p));
  process.env.KORDOC_AI_POLICY = f;
};
/** 데이터 폴더를 따로 준 실행의 v1 자리는 그 폴더의 config/settings.yaml (실제 홈의 v1 은 보지 않는다) */
const writeV1 = (yaml: string) => {
  const dir = join(data, 'config');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'settings.yaml'), yaml);
};
/** 파일 손잡이(FileHandle)의 원형: 저장이 sync 를 부르는지·늦어지면 어떻게 되는지 본다 */
const handleProto = async () => {
  const fh = await open(join(base, 'probe'), 'w');
  const proto = Object.getPrototypeOf(fh) as { sync: () => Promise<void> };
  await fh.close();
  return proto;
};

beforeEach(() => {
  base = tempDir('kordoc-r53-config-');
  data = join(base, 'appdata');
  mkdirSync(data, { recursive: true });
  process.env.KORDOC_AI_DATA_DIR = data;
  process.env.APPDATA = join(base, 'roaming'); // 실제 %APPDATA% 를 보지 않게
  delete process.env.KORDOC_AI_POLICY;
  useKey();
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  useKey();
  vi.restoreAllMocks();
});

describe('C1 v1 설정 이관', () => {
  it('v1 오프라인 모드(mode: offline)였으면 키만 옮기고 외부 AI 를 켜지 않는다', async () => {
    writeV1('gemini:\n  model: gemini-3-flash-preview\n  api_key: "AIza-v1-offline"\n  mode: offline\nconvert:\n  output_dir: ""\n  ocr_fallback: true\n');
    const s = reload();
    await settle();
    expect(s.ai.provider).toBe('none');
    expect(s.ai.gemini.api_key).toBe('AIza-v1-offline');
    expect(userFile().ai.provider).toBeUndefined();
  });

  it('v1 온라인 모드는 예전처럼 Gemini 로 켠다', async () => {
    writeV1('gemini:\n  api_key: "AIza-v1-online"\n  mode: online\n');
    const s = reload();
    await settle();
    expect(s.ai.provider).toBe('gemini');
  });

  it('기관 정책 기본값이 AI 공급자를 정했으면 이관 값으로 가리지 않는다 (키는 옮김)', async () => {
    writePolicy({ version: 1, defaults: { ai: { provider: 'openai', openai: { base_url: 'http://10.0.0.5:8000/v1' } } } });
    writeV1('gemini:\n  api_key: "AIza-v1-online"\n  mode: online\n');
    const s = reload();
    await settle();
    expect(s.ai.provider).toBe('openai');
    expect(s.ai.gemini.api_key).toBe('AIza-v1-online');
    expect(userFile().ai.provider).toBeUndefined();
  });
});

describe('C2 암호화한 법제처 아이디를 못 푸는 엔진', () => {
  const TEXT = '「민법」 제750조에 따라 손해를 배상한다.';
  const saveOcWithKey = async () => {
    useKey(newKey());
    reload();
    await updateSettings({ law: { oc: 'gaon-law' } });
    expect(readFileSync(file(), 'utf-8')).not.toContain('gaon-law');
  };

  it('MCP 엔진(암호 키 없음)은 "아이디를 넣으세요" 대신 앱의 결재 전 점검에서 하라고 알린다', async () => {
    await saveOcWithKey();
    useKey(); // AI 프로그램이 띄운 MCP 엔진은 KORDOC_SECRET_KEY 를 받지 못한다
    reload();
    process.argv.push('--mcp');
    try {
      const r = await lawCheck({ text: TEXT });
      expect(r.checked).toBe(false);
      expect(r.note).not.toBe(NOTE_NO_OC);
      expect(r.note).toMatch(/KorDoc AI 앱을 열어 결재 전 점검에서 하세요\.$/);
    } finally {
      process.argv.splice(process.argv.lastIndexOf('--mcp'), 1);
    }
  });

  it('앱 엔진이 키를 못 받은 실행이면 앱을 다시 켜라고, 키가 바뀌었으면 아이디를 다시 넣으라고 알린다', async () => {
    await saveOcWithKey();
    useKey();
    reload();
    expect((await lawTest()).error).toMatch(/앱을 끝냈다 다시 켜세요\.$/);
    useKey(newKey());
    reload();
    expect((await lawTest()).error).toMatch(/아이디를 다시 넣고 저장하세요\.$/);
  });

  it('아이디를 넣지 않았으면 안내는 그대로', async () => {
    reload();
    expect((await lawCheck({ text: TEXT })).note).toBe(NOTE_NO_OC);
    expect((await lawTest()).error).toMatch(/넣고 저장한 뒤 시험하세요/);
  });
});

describe('C3 깨진 settings.json', () => {
  // 4번째 줄 끝의 쉼표가 틀림
  const BROKEN = '{\n  "version": 2,\n  "privacy": { "offline": true },\n  "org": { "name": "가온시", },\n  "ai": { "provider": "openai" }\n}';
  const keptFiles = () => readdirSync(data).filter((n) => n.startsWith('settings.json.broken-'));

  it('옆에 남기고 화면에 표지(옮긴 파일·틀린 곳)를 주며, 깨진 파일의 폐쇄망 모드는 그대로 켠다', () => {
    writeUser(BROKEN);
    const s = reload();
    expect(keptFiles()).toHaveLength(1);
    expect(s.broken).toEqual({ file: join(data, keptFiles()[0]), at: expect.stringMatching(/^4번째 줄 \d+번째 칸 근처$/), offline: true });
    expect(s.privacy.offline).toBe(true);
    expect(maskSecrets(s).broken?.file).toBe(join(data, keptFiles()[0]));
  });

  it('다음 실행(다른 엔진)에도 사용자가 저장하기 전까지 표지와 폐쇄망 모드가 남고, 사용자가 저장하면 표지만 사라진다', async () => {
    writeV1('gemini:\n  api_key: "AIza-v1"\n');
    writeUser(BROKEN);
    reload();
    const again = reload(); // settings.json 없음: 다른 엔진·다음 실행이 보는 모습
    expect(again.broken?.offline).toBe(true);
    expect(again.privacy.offline).toBe(true);
    expect(again.ai.provider).toBe('none'); // v1 키로 외부 AI 를 켜지 않는다
    const next = await updateSettings({ org: { dept: '총무과' } }, { byUser: true });
    expect(next.broken).toBeUndefined();
    expect(userFile().privacy).toEqual({ offline: true }); // 지킨 폐쇄망 모드는 새 파일에도
    expect(reload().broken).toBeUndefined();
    expect(keptFiles()).toHaveLength(1); // 깨진 파일은 그대로
  });

  it('지출조서 서식 학습 같은 내부 저장과 화면의 빈 다시 읽기({})는 표지를 남기고, 다음 실행에도 남는다', async () => {
    writeUser(BROKEN);
    reload();
    // 서식 학습이 부르는 내부 저장 (core/receipt/template.ts)
    const after = await updateSettings({ receipt: { template_name: '가온 지출조서' } });
    expect(after.broken?.offline).toBe(true);
    // 학습 뒤 화면이 설정을 다시 받으려고 보내는 빈 저장 (ReceiptTemplate saveSettings({}))
    const shown = await rpcCall('update_settings', { settings: {} });
    expect(shown.broken?.file).toBe(join(data, keptFiles()[0]));
    expect(userFile().broken?.file).toBe(join(data, keptFiles()[0]));
    const again = reload(); // 다음 실행: settings.json 이 새로 생겼어도 표지는 남는다
    expect(again.broken).toEqual({ file: join(data, keptFiles()[0]), at: expect.stringMatching(/^4번째 줄/), offline: true });
    expect(again.privacy.offline).toBe(true);
    expect(again.receipt.template_name).toBe('가온 지출조서');
  });

  it('화면에서 값을 넣어 저장하거나 안내를 닫으면 표지를 지운다 (파일에서도)', async () => {
    writeUser(BROKEN);
    reload();
    await updateSettings({ receipt: { template_name: '학습' } }); // 내부 저장으로 표지가 파일에 적힌 뒤
    const saved = await rpcCall('update_settings', { settings: { org: { dept: '총무과' } } });
    expect(saved.broken).toBeUndefined();
    expect(userFile().broken).toBeUndefined();
    expect(reload().broken).toBeUndefined();

    writeUser(BROKEN);
    expect(reload().broken).toBeTruthy();
    await updateSettings({ receipt: { template_name: '학습' } });
    const closed = await rpcCall('update_settings', { settings: {}, dismiss_broken: true });
    expect(closed.broken).toBeUndefined();
    expect(userFile().broken).toBeUndefined();
    expect(reload().broken).toBeUndefined();
  });

  it('settings.json 에 손으로 넣은 틀린 꼴의 표지는 버린다', () => {
    writeUser({ version: 2, broken: { file: 3 } });
    expect(reload().broken).toBeUndefined();
  });

  it('빈 파일(예전 판에서 쓰다 전원이 나감)도 표지를 준다 (되살릴 내용이 없다고 표시)', () => {
    writeUser('');
    const s = reload();
    expect(s.broken).toEqual({ file: join(data, keptFiles()[0]), empty: true });
    expect(s.privacy.offline).toBe(false);
  });

  it('기관 배포 설정이 있으면 깨진 파일과 상관없이 정책의 폐쇄망·AI 값을 쓴다', () => {
    writePolicy({ version: 1, defaults: { ai: { provider: 'openai' } }, locked: { privacy: { offline: true } } });
    writeUser('{ "privacy": { "offline": false }, "ai": ');
    const s = reload();
    expect(s.broken).toBeTruthy();
    expect(s.privacy.offline).toBe(true);
    expect(s.ai.provider).toBe('openai');
  });

  it('저장은 임시 파일을 디스크에 내린(sync) 뒤에 바꿔 넣는다 (정전 때 빈 settings.json 이 남지 않게)', async () => {
    reload();
    await updateSettings({ org: { dept: '처음부서' } });
    const proto = await handleProto();
    const orig = proto.sync;
    const seen: string[] = [];
    vi.spyOn(proto, 'sync').mockImplementation(function (this: unknown) {
      seen.push(readFileSync(file(), 'utf-8'));
      return orig.call(this);
    });
    await updateSettings({ org: { dept: '나중부서' } });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0]).toContain('처음부서'); // 바꿔 넣기 전
    expect(userFile().org.dept).toBe('나중부서');
  });
});

describe('C4 설정 칸 값의 형식', () => {
  it('타입이 틀린 칸은 읽을 때 기본값으로 바꾸고 경고를 남긴다 (폐쇄망 모드 자리는 켬으로)', () => {
    const warn = vi.spyOn(logger, 'warn');
    writeUser({
      version: 2,
      org: { name: '가온시', approval_line: '담당, 팀장, 과장', doc_number_prefix: null, phone: 3100000000 },
      receipt: { columns: [null] },
      impact: { baselines: { draft: '30', review: 12 } },
      privacy: { offline: 'true' },
    });
    const s = reload();
    expect(s.org.name).toBe('가온시');
    expect(s.org.approval_line).toEqual([]);
    expect(s.org.doc_number_prefix).toBe('');
    expect(s.org.phone).toBe('');
    expect(s.receipt.columns).toEqual([]);
    expect(s.impact.baselines).toEqual({ review: 12 });
    expect(s.privacy.offline).toBe(true);
    const logged = warn.mock.calls.map((c) => String(c[0])).join('\n');
    for (const p of ['org.approval_line', 'org.doc_number_prefix', 'org.phone', 'receipt.columns', 'impact.baselines.draft', 'privacy.offline']) expect(logged).toContain(p);
  });

  it('같은 파일로 서식 칸 채우기·기안문 결문이 TypeError 로 실패하지 않는다', () => {
    writeUser({ version: 2, org: { name: '가온시', dept: '총무과', approval_line: '담당, 팀장, 과장', doc_number_prefix: null } });
    reload();
    expect(() => orgAutofill(['검토자', '문서번호'])).not.toThrow();
    expect(() => orgDocFoot()).not.toThrow();
  });

  it('맞는 꼴은 그대로 둔다', () => {
    const columns = [{ header: '일자', field: 'date', by: 'rule' }];
    writeUser({ version: 2, org: { approval_line: ['담당', '팀장'] }, receipt: { columns }, impact: { baselines: { draft: 30 } } });
    const s = reload();
    expect(s.org.approval_line).toEqual(['담당', '팀장']);
    expect(s.receipt.columns).toEqual(columns);
    expect(s.impact.baselines).toEqual({ draft: 30 });
  });

  it('화면·RPC 가 보낸 틀린 타입도 저장하지 않는다', async () => {
    reload();
    await updateSettings({ org: { name: '가온시', approval_line: '담당' as never } });
    expect(userFile().org).toEqual({ name: '가온시' });
  });
});

describe('C5 기관이 고정한 AI 서버 키', () => {
  it('키를 고정하고 주소는 기본값으로만 준 정책: 주소도 정책 값으로 고정해 기관 키가 다른 주소로 가지 않는다', async () => {
    writePolicy({ version: 1, defaults: { ai: { provider: 'openai', openai: { base_url: 'http://10.0.0.5:8000/v1' } } }, locked: { ai: { openai: { api_key: 'org-internal-key' } } } });
    reload();
    const shown = maskSecrets(getSettings());
    expect(shown.policy?.locked).toEqual(expect.arrayContaining(['ai.openai.api_key', 'ai.openai.base_url']));
    const s = await updateSettings({ ai: { openai: { ...shown.ai.openai, base_url: 'https://ai.example.com/v1' } } });
    expect(s.ai.openai.base_url).toBe('http://10.0.0.5:8000/v1');
    expect(s.ai.openai.api_key).toBe('org-internal-key');
    expect(userFile().ai?.openai?.base_url).toBeUndefined();
  });

  it('손으로 고친 settings.json 의 다른 주소도 쓰지 않는다 (정책에 주소가 없으면 기본 주소)', () => {
    writePolicy({ version: 1, locked: { ai: { local: { api_key: 'org-local-key' } } } });
    writeUser({ version: 2, ai: { local: { base_url: 'https://other.example.com/v1' } } });
    const s = reload();
    expect(s.ai.local.base_url).toBe(DEFAULT_SETTINGS.ai.local.base_url);
    expect(s.ai.local.api_key).toBe('org-local-key');
  });

  it('정책이 주소까지 고정했으면 그 값 그대로, 키를 고정하지 않았으면 주소는 사용자가 바꾼다', async () => {
    writePolicy({ version: 1, locked: { ai: { openai: { api_key: 'k', base_url: 'http://10.0.0.9/v1' } } } });
    let s = reload();
    expect(s.ai.openai.base_url).toBe('http://10.0.0.9/v1');
    expect(s.policy?.locked.filter((p) => p === 'ai.openai.base_url')).toHaveLength(1);
    writePolicy({ version: 1, defaults: { ai: { openai: { base_url: 'http://10.0.0.5:8000/v1' } } } });
    reload();
    s = await updateSettings({ ai: { openai: { base_url: 'https://ai.example.com/v1' } } });
    expect(s.ai.openai.base_url).toBe('https://ai.example.com/v1');
  });
});

describe('C6 암호화해 쓰던 PC 에서 키를 못 받은 실행', () => {
  const mixed = () => {
    useKey(newKey());
    const sealed = seal('sk-ant-OLD');
    useKey();
    writeUser({ version: 2, ai: { anthropic: { api_key: sealed } }, law: { oc: 'gaon-law' } });
    reload();
    return sealed;
  };

  it('파일에 남은 평문 법제처 아이디가 있어도 상관없는 저장은 된다 (암호문·평문은 그대로)', async () => {
    const sealed = mixed();
    await expect(updateSettings({ org: { dept: '자치행정과' } })).resolves.toBeTruthy();
    const f = userFile();
    expect(f.org.dept).toBe('자치행정과');
    expect(f.ai.anthropic.api_key).toBe(sealed);
    expect(f.law.oc).toBe('gaon-law');
  });

  it('새로 넣은 비밀 값은 여전히 평문으로 쓰지 않는다', async () => {
    mixed();
    await expect(updateSettings({ law: { oc: 'new-law' } })).rejects.toThrow(/안전하게 저장할 수 없습니다/);
    expect(userFile().law.oc).toBe('gaon-law');
  });
});

describe('65차 암호 키를 못 받은 실행에서 AI 서버 주소를 바꿀 때', () => {
  const key = newKey();
  const start = () => {
    useKey(key);
    const sealed = seal('GAON-INTERNAL-KEY');
    useKey();
    writeUser({ version: 2, ai: { openai: { base_url: 'http://10.10.1.20:8000/v1', api_key: sealed, model: 'm' } } });
    reload();
    expect(getSettings().ai.openai.api_key).toBe('');
    return sealed;
  };
  const nextRun = () => { useKey(key); reload(); return getSettings().ai.openai; };

  it.each([
    ['주소만 보냄', { base_url: 'https://llm.example.com/v1' }],
    ['화면처럼 빈 키 칸까지 보냄', { base_url: 'https://llm.example.com/v1', api_key: '', model: 'm' }],
  ])('%s: 못 푼 옛 키를 남기지 않는다 (다음 실행에 옛 서버의 키가 새 주소로 나갔다)', async (_, openai) => {
    start();
    await updateSettings({ ai: { openai } });
    expect(nextRun()).toMatchObject({ base_url: 'https://llm.example.com/v1', api_key: '' });
  });

  it('주소가 그대로면 못 푼 키를 지키고, 저장에 실패하면 잃지 않는다', async () => {
    const sealed = start();
    await updateSettings({ ai: { openai: { base_url: 'http://10.10.1.20:8000/v1/', api_key: '', model: 'n' } } });
    expect(userFile().ai.openai.api_key).toBe(sealed);
    // 평문으로 쓸 수 없어 실패하는 저장
    await expect(updateSettings({ ai: { openai: { base_url: 'https://llm.example.com/v1' } }, law: { oc: 'new-law' } })).rejects.toThrow(/안전하게 저장할 수 없습니다/);
    await updateSettings({ org: { dept: '총무과' } });
    expect(nextRun()).toMatchObject({ base_url: 'http://10.10.1.20:8000/v1/', api_key: 'GAON-INTERNAL-KEY' });
  });
});

describe('읽을 때 하는 암호화 저장도 저장 줄에 선다', () => {
  it('평문 키를 암호화해 다시 쓰는 저장이 늦어도, 바로 뒤의 사용자 저장이 파일에 남는다', async () => {
    writeUser({ version: 2, ai: { anthropic: { api_key: 'sk-plain' } } });
    useKey(newKey());
    const proto = await handleProto();
    const orig = proto.sync;
    let first = true;
    vi.spyOn(proto, 'sync').mockImplementation(async function (this: unknown) {
      if (first) { first = false; await new Promise((r) => setTimeout(r, 300)); }
      return orig.call(this);
    });
    reload();
    await updateSettings({ org: { dept: '총무과' } });
    await settle();
    const f = userFile();
    expect(f.org.dept).toBe('총무과');
    expect(f.ai.anthropic.api_key).toMatch(/^enc:v1:/);
    expect(existsSync(file())).toBe(true);
  });
});
