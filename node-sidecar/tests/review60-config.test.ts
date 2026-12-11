/** 60차 리뷰: 설정 시험 격리
 *  KORDOC_AI_DATA_DIR 로 임시 데이터 폴더를 준 실행(시험·개발 중계·게이트)도 실제 홈의 v1 설정
 *  (~/AppData/Roaming/com.kordoc-ai.app/config/settings.yaml)을 읽어 "v1 설정 이관"을 기록하고 그 출력 폴더·키로 돌았다(키 지우기는 그 파일을 고쳐 썼다).
 *  → 다른 데이터 폴더를 준 실행은 그 폴더의 config/settings.yaml 만 본다. 앱(Tauri 가 OS 기본 앱 데이터 폴더를 넘김)과 MCP 엔진(넘기지 않음)은 예전 자리 그대로
 *  (홈은 가짜 임시 폴더로 바꿔 실제 홈은 건드리지 않는다) */

import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './tmp-dirs.js';

const home = vi.hoisted(() => ({ dir: '' }));
vi.mock('node:os', async (orig) => {
  const real = await orig<typeof import('node:os')>();
  return { ...real, homedir: () => home.dir || real.homedir() };
});

const KEYS = ['APPDATA', 'XDG_CONFIG_HOME', 'KORDOC_AI_DATA_DIR', 'KORDOC_AI_POLICY'] as const;
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
const V1 = 'convert:\n  output_dir: /옛/출력\n';
/** 가짜 홈의 v1 자리 (v1 은 APPDATA 가 없으면 홈 아래 AppData/Roaming 을 썼다. 맥에서도 그랬다) */
const homeV1 = () => join(home.dir, 'AppData', 'Roaming', 'com.kordoc-ai.app', 'config', 'settings.yaml');
const put = (file: string, text: string) => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, text); };
const fresh = async () => { vi.resetModules(); return import('../src/infra/config.js'); };

beforeEach(() => {
  home.dir = tempDir('kordoc-r60-home-');
  for (const k of KEYS) delete process.env[k];
  // 기관 정책은 없는 파일로 (이 PC 의 정책 파일을 보지 않게)
  process.env.KORDOC_AI_POLICY = join(home.dir, 'policy.json');
  put(homeV1(), V1);
});
afterEach(() => {
  for (const k of KEYS) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  home.dir = '';
});

describe('60차: 데이터 폴더를 따로 준 실행의 v1 설정', () => {
  it('다른 데이터 폴더를 주면 홈의 v1 설정을 읽지 않는다 (이관 기록도 없음)', async () => {
    process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-r60-data-');
    const c = await fresh();
    const { logger } = await import('../src/infra/logger.js');
    const info = vi.spyOn(logger, 'info');
    expect(c.reload().convert.output_dir).not.toBe('/옛/출력');
    expect(info.mock.calls.flat().join('\n')).not.toContain('v1 설정 이관');
    expect(readFileSync(homeV1(), 'utf-8')).toBe(V1);
  });

  it('그 데이터 폴더의 config/settings.yaml 은 옮긴다 (실사용 Windows 와 같은 짜임)', async () => {
    const data = tempDir('kordoc-r60-data-');
    process.env.KORDOC_AI_DATA_DIR = data;
    put(join(data, 'config', 'settings.yaml'), 'convert:\n  output_dir: /데이터/출력\n');
    const c = await fresh();
    expect(c.reload().convert.output_dir).toBe('/데이터/출력');
  });

  it('데이터 폴더를 주지 않은 실행(MCP 엔진)과 OS 기본 앱 데이터 폴더를 준 실행(앱)은 예전처럼 홈의 v1 을 옮긴다', async () => {
    const c = await fresh();
    expect(c.reload().convert.output_dir).toBe('/옛/출력');
    // 앱: Tauri 가 넘기는 자리 = 데이터 폴더를 주지 않았을 때의 자리. 다른 가짜 홈에서 (설정 파일이 없는 첫 실행)
    const appDir = c.dataDir();
    home.dir = tempDir('kordoc-r60-home-');
    put(homeV1(), V1);
    process.env.KORDOC_AI_DATA_DIR = c.dataDir();
    expect(process.env.KORDOC_AI_DATA_DIR).not.toBe(appDir);
    const app = await fresh();
    expect(app.reload().convert.output_dir).toBe('/옛/출력');
  });
});
