/** 97차 k42: 기관 배포 설정이 받은 값을 화면이 그대로 다시 저장할 때 거절되는 칸이 있는지 설정의 모든 칸에서 훑는다.
 *
 * 화면은 구획을 통째로 저장한다(내 기관 정보 saveSettings({ org })). 정책 읽기(policy.ts pick)가 받은 값을 설정 저장
 * (config.ts updateSettings)이 거절하면, 고정한 칸이어도 그 구획의 다른 칸까지 저장하지 못한다(97차 k37 의 목록 칸이 그랬다).
 * 칸마다 경계값(빈 값·가장 긴 값·한 글자 넘는 값·가장 많은 항목·하나 넘는 항목·틀린 타입)을 defaults·locked 로 넣고,
 * 읽은 설정의 그 구획을 그대로 저장해 본다. 정책이 버린 값은 problems 에 그 칸이 적혀 있어야 한다 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_SETTINGS, reload, updateSettings } from '../src/infra/config.js';

const root = mkdtempSync(join(tmpdir(), 'kordoc-k42-policy-'));
let n = 0;
let policyPath = '';
beforeEach(() => {
  n += 1;
  process.env.KORDOC_AI_DATA_DIR = join(root, `data-${n}`);
  policyPath = join(root, `policy-${n}.json`);
  process.env.KORDOC_AI_POLICY = policyPath;
});
afterAll(() => {
  delete process.env.KORDOC_AI_POLICY;
  rmSync(root, { recursive: true, force: true });
});

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
/** 설정의 맨 끝 칸들 (자유 키 맵 impact.baselines 는 키 하나를 넣어 본다) */
function leaves(o: Obj, at: string[] = []): Array<{ path: string[]; sample: unknown }> {
  return Object.entries(o).flatMap(([k, v]) => {
    if (isObj(v)) return Object.keys(v).length ? leaves(v, [...at, k]) : [{ path: [...at, k, '공문 작성'], sample: 0 }];
    return [{ path: [...at, k], sample: v }];
  });
}
const nest = (path: string[], v: unknown): Obj => path.reduceRight<unknown>((acc, k) => ({ [k]: acc }), v) as Obj;
const at = (o: unknown, path: string[]): unknown => path.reduce<unknown>((acc, k) => (isObj(acc) ? acc[k] : undefined), o);

const TEXT = 4_096;
const ITEMS = 100;
const ITEM_TEXT = 200;
/** 칸마다 넣어 볼 값 [이름, 값] */
function candidates(path: string[], sample: unknown): Array<[string, unknown]> {
  const key = path.join('.');
  if (Array.isArray(sample)) {
    const item = (i: number, len = 4) => (key === 'receipt.columns' ? { header: `머리 ${i}`.padEnd(len, '가'), field: 'date' } : `항목 ${i}`.padEnd(len, '가'));
    return [
      ['빈 목록', []],
      [`${ITEMS}개`, Array.from({ length: ITEMS }, (_, i) => item(i))],
      [`${ITEMS + 1}개`, Array.from({ length: ITEMS + 1 }, (_, i) => item(i))],
      [`항목 ${ITEM_TEXT}자`, [item(0, ITEM_TEXT)]],
      [`항목 ${ITEM_TEXT + 1}자`, [item(0, ITEM_TEXT + 1)]],
      ['항목이 숫자', [3]],
      ['항목이 묶음', [{ a: 1 }]],
      ['목록 아닌 글', '담당'],
      ['null', null],
    ];
  }
  if (typeof sample === 'string') {
    return [
      ['빈 글', ''],
      [`${TEXT}자`, '가'.repeat(TEXT)],
      [`${TEXT + 1}자`, '가'.repeat(TEXT + 1)],
      ['앞뒤 빈칸', '  값  '],
      ['줄바꿈·제어 글자', '값\n둘째 줄\u0000'],
      ['절대 경로', process.platform === 'win32' ? 'C:\\정책\\값' : '/정책/값'],
      ['상대 경로', '정책/값'],
      ['네트워크 경로', '\\\\server\\share\\값'],
      ['주소', 'http://127.0.0.1:11434/v1'],
      ['숫자', 3],
      ['목록', ['값']],
      ['null', null],
    ];
  }
  if (typeof sample === 'number') {
    return [['0', 0], ['1', 1], ['음수', -1], ['소수', 1.5], ['1440', 1440], ['1441', 1441], ['100', 100], ['3600000', 3_600_000], ['3600001', 3_600_001], ['아주 큰 수', 1e300], ['글', '8192'], ['null', null]];
  }
  if (typeof sample === 'boolean') return [['true', true], ['false', false], ['글 "true"', 'true'], ['숫자 1', 1], ['null', null]];
  return [];
}

const ALL = leaves(DEFAULT_SETTINGS as unknown as Obj).filter((l) => l.path[0] !== 'version');

describe('정책이 받은 값을 화면이 구획째 다시 저장한다', () => {
  it('설정의 모든 구획을 훑는다 (구획이 늘면 이 시험이 같이 본다)', () => {
    expect([...new Set(ALL.map((l) => l.path[0]))].sort()).toEqual(['ai', 'convert', 'general', 'impact', 'law', 'org', 'privacy', 'receipt']);
    expect(ALL.length).toBeGreaterThan(40);
  });

  for (const set of ['defaults', 'locked'] as const) {
    it.each(ALL.map((l) => [l.path.join('.'), l] as const))(`${set} %s`, async (key, leaf) => {
      const failures: string[] = [];
      for (const [name, value] of candidates(leaf.path, leaf.sample)) {
        writeFileSync(policyPath, JSON.stringify({ version: 1, [set]: nest(leaf.path, value) }));
        const s = reload() as unknown as Obj & { policy?: { problems?: string[] } };
        const got = at(s, leaf.path);
        const problems = s.policy?.problems ?? [];
        const taken = JSON.stringify(got) === JSON.stringify(value);
        // 정책이 받지 않은 값(바꾸어 받은 것 포함)은 그 칸을 알린다. 받았으면 알릴 것이 없거나 참고 알림뿐이다
        if (!taken && typeof value === typeof leaf.sample && value !== null && !problems.some((p) => p.includes(key.split('.').slice(0, 2).join('.'))) && !(typeof value === 'string' && typeof got === 'string' && got === value.trim().toLowerCase())) {
          failures.push(`${name}: 정책 값이 설정에 실리지 않았는데 알림이 없다 (설정 ${JSON.stringify(got)?.slice(0, 60)})`);
        }
        // 화면이 그 구획을 통째로 저장한다
        const section = leaf.path[0];
        try {
          await updateSettings({ [section]: structuredClone(s[section]) } as never, { byUser: true });
        } catch (e) {
          failures.push(`${name}: 구획 저장이 거절됨: ${(e as Error).message.slice(0, 160)}`);
        }
      }
      expect(failures, `${set}.${key}`).toEqual([]);
    });
  }
});
