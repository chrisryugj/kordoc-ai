/** 기관 배포 설정의 목록 칸은 설정 저장과 같은 규칙으로 받는다 (97차 k37)
 *
 * 문서(docs/deploy-policy.md)는 org.holidays 를 "100개까지"라고 적었는데 정책 읽기(pick)는 개수·항목 길이를 보지 않았다.
 * 101개가 그대로 설정에 실리면 화면이 내 기관 정보 구획을 통째로 저장할 때 "더 쉬는 날은 100개까지" 로 거절돼,
 * 사용자가 이름·전화 한 칸도 저장하지 못했다(고정한 칸이어도 같다: 상한 검사가 고정 칸 거르기보다 먼저 돈다).
 * 지출조서 칸 대응(receipt.columns)은 거꾸로 틀린 꼴(글자 목록)을 받고 맞는 꼴({ header, field })을 버렸다.
 */

import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reload, updateSettings } from '../src/infra/config.js';

const root = mkdtempSync(join(tmpdir(), 'kordoc-k37-lists-'));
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
const writePolicy = (p: unknown) => writeFileSync(policyPath, JSON.stringify(p));
const days = (k: number) => Array.from({ length: k }, (_, i) => `2027-01-${String((i % 28) + 1).padStart(2, '0')} 휴무 ${i}`);

describe('정책의 목록 칸', () => {
  for (const set of ['defaults', 'locked'] as const) {
    it(`${set} 의 더 쉬는 날 101개: 그 값만 버리고 알리며, 사용자는 내 기관 정보를 저장할 수 있다`, async () => {
      writePolicy({ version: 1, [set]: { org: { name: '가온시', holidays: days(101) } } });
      const s = reload();
      expect(s.org.holidays).toEqual([]);
      expect(s.org.name).toBe('가온시');
      expect(s.policy?.problems?.join('\n')).toMatch(/org\.holidays: .*100개까지/);
      // 화면은 구획을 통째로 보낸다 (OrgSection saveSettings({ org }))
      const saved = await updateSettings({ org: { ...s.org, person: '홍가상' } }, { byUser: true });
      expect(saved.org.person).toBe('홍가상');
    });
  }

  it('100개까지는 받는다. 200자를 넘는 항목·글자 아닌 항목이 있으면 그 목록만 버린다', () => {
    writePolicy({ version: 1, defaults: { org: { holidays: days(100), approval_line: ['담당', '가'.repeat(201)] } } });
    let s = reload();
    expect(s.org.holidays.length).toBe(100);
    expect(s.org.approval_line).toEqual([]);
    expect(s.policy?.problems?.length).toBe(1);
    writePolicy({ version: 1, defaults: { org: { approval_line: ['담당', 3] } } });
    s = reload();
    expect(s.org.approval_line).toEqual([]);
    expect(s.policy?.problems?.[0]).toContain('글자 목록이 아님');
  });

  it('지출조서 칸 대응은 { header, field } 목록만 받는다', async () => {
    writePolicy({ version: 1, defaults: { receipt: { columns: ['일자', '금액'] } } });
    let s = reload();
    expect(s.receipt.columns).toEqual([]);
    expect(s.policy?.problems?.length).toBe(1);
    const columns = [{ header: '지출일자', field: 'date' }, { header: '금액', field: 'amount' }];
    writePolicy({ version: 1, defaults: { receipt: { template_name: '가온시 지출조서', columns } } });
    s = reload();
    expect(s.policy?.problems ?? []).toEqual([]);
    expect(s.receipt.columns).toEqual(columns);
    // 받은 값은 설정 저장의 검사도 지난다
    await expect(updateSettings({ receipt: { ...s.receipt } }, { byUser: true })).resolves.toBeTruthy();
  });
});
