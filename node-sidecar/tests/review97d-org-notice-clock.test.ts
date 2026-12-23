/** 97차(4): 우리 기관 문서 모음의 "목록 파일이 깨져 새로 시작했습니다" 알림이 목록을 되살리거나 다시 저장한 뒤에도 남았다.
 *  알림을 옮겨 둔 파일 이름의 시각(엔진 시계 Date.now)과 목록 파일의 수정 시각(파일 시스템 시계)으로 견주었는데 두 시계는 같지 않다:
 *  - 백업에서 되살린 목록은 수정 시각이 옛날 그대로다(탐색기 복사·백업 프로그램은 수정 시각을 지킨다)
 *  - 앱 데이터가 파일 서버(옮겨 둔 AppData)에 있으면 수정 시각은 서버 시계라, 서버가 늦은 만큼 다시 넣어 저장해도 알림이 남는다
 *  - Windows 는 파일 시각을 시계 눈금(약 16ms)으로 찍어, 옮긴 직후 쓴 목록이 옮긴 시각보다 앞설 수 있다(CI 51375805927 의 org-corpus 시험)
 *  수정 시각은 utimesSync 로 흉내 낸다 */

import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, renameSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { markdownToHwpx } from 'kordoc';
import { call, setupEnv } from './doc-helpers.js';

const report = (title: string) => `# ${title}\n\n> ${title}을 보고하고자 함\n\n## 추진 배경\n\n□ 시민 불편 해소 필요\n  ㅇ 관련 민원 해마다 늘어남\n\n## 추진 계획\n\n□ 추진 일정: 2026. 11.\n\n※ 소요 예산은 기정 예산으로 집행함\n`;

let env: ReturnType<typeof setupEnv>;
let idx: string;
/** 문서 하나가 든 멀쩡한 목록 (시험마다 이것으로 시작한다: 앞 시험이 실패해도 뒤 시험이 따라 깨지지 않게) */
let good: string;
const doc = async (name: string, title: string) => {
  const p = join(env.work, name);
  writeFileSync(p, Buffer.from(await markdownToHwpx(report(title), { gongmun: { preset: 'report' } })));
  return p;
};
const list = () => call<{ docs: Array<{ id: string }>; notice?: string }>('org_corpus_list');
/** 옮겨 둔 파일 이름에 적힌 시각 가운데 가장 늦은 것 */
const movedAt = () => Math.max(...readdirSync(dirname(idx)).filter((f) => f.startsWith('index.json.broken-')).map((f) => Number(f.slice('index.json.broken-'.length))));
const setMtime = (ms: number) => utimesSync(idx, new Date(ms), new Date(ms));

beforeAll(async () => {
  env = setupEnv();
  idx = join(env.data, 'org-corpus', 'index.json');
  await call('org_corpus_add', { paths: [await doc('보고1.hwpx', '민원 처리 개선 보고')] });
  good = readFileSync(idx, 'utf8');
});
beforeEach(() => writeFileSync(idx, good));

describe('97차(4): 문서 모음 깨짐 알림은 시계를 견주지 않는다', () => {
  it('백업에서 되살린 목록(수정 시각이 옛날)이면 알리지 않는다', async () => {
    writeFileSync(idx, good.slice(0, 20));
    const broken = await list();
    expect(broken.docs).toEqual([]);
    expect(broken.notice).toMatch(/깨져/);
    // 어제 백업한 목록을 제자리에 되살린다 (복사는 수정 시각을 그대로 둔다)
    writeFileSync(idx, good);
    setMtime(Date.now() - 24 * 60 * 60 * 1000);
    const back = await list();
    expect(back.docs).toHaveLength(1);
    expect(back.notice, '목록을 되살렸는데 "깨져 새로 시작했습니다. 문서를 다시 넣으세요" 가 남았다').toBeUndefined();
  });

  it('파일 서버 시계가 늦어도 다시 넣어 저장하면 알림이 사라진다', async () => {
    writeFileSync(idx, '{"version":1}');
    expect((await list()).notice).toMatch(/깨져/);
    const r = await call<{ added: number; corpus: { notice?: string } }>('org_corpus_add', { paths: [await doc('보고2.hwpx', '누리집 개편 결과 보고')] });
    expect(r.added).toBe(1);
    // 저장한 목록의 수정 시각은 서버 시계: 엔진 시계(옮긴 시각)보다 5분 늦다
    setMtime(movedAt() - 5 * 60 * 1000);
    const v = await list();
    expect(v.docs).toHaveLength(1);
    expect(v.notice, '다시 넣어 저장했는데 알림이 남았다').toBeUndefined();
  });

  it('옮긴 직후 같은 시계 눈금에 쓴 목록도 알리지 않는다 (Windows: 파일 시각이 엔진 시계보다 한 눈금까지 늦다)', async () => {
    // 다른 엔진(MCP)이 깨진 목록을 옮겼다
    const at = Date.now();
    renameSync(idx, `${idx}.broken-${at}`);
    expect((await list()).notice).toMatch(/깨져/);
    writeFileSync(idx, good);
    setMtime(at - 10);
    expect((await list()).notice).toBeUndefined();
  });

  it('옮겨 둔 뒤 저장 전까지는 어느 엔진이 옮겼든 알린다', async () => {
    renameSync(idx, `${idx}.broken-${Date.now()}`);
    expect((await list()).notice).toMatch(/깨져/);
    expect((await list()).notice).toMatch(/깨져/);
  });
});
