/** 결재 전 점검: 같은 말을 띄어 쓴 곳과 붙여 쓴 곳이 섞인 것 (실문서 272건 가운데 32건) */
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { precheck } from '../src/core/gongmun/precheck.js';
import { spacingFindings } from '../src/core/gongmun/spacing.js';

const words = (t: string) => spacingFindings(t).map((f) => f.message.match(/^"([^"]+)"/)![1]);

describe('띄어쓰기 통일', () => {
  it('두 꼴이 두 번 이상씩 나오면 횟수와 함께 알리고, 적게 쓴 꼴의 자리를 준다', () => {
    const text = '시범 사업을 추진한다.\n시범 사업은 5월에 연다.\n시범 사업 예산\n시범사업의 대상\n| 시범사업 | 3개소 |';
    const [f, ...rest] = spacingFindings(text);
    expect(rest).toEqual([]);
    expect(f).toMatchObject({ rule: 'MIXED_SPACING', severity: 'info', line: 4, excerpt: '시범사업의' });
    expect(f.message).toBe('"시범 사업"(3곳)과 "시범사업"(2곳)을 섞어 썼습니다. 한 가지로 맞추세요.');
    expect(f.fix).toBeUndefined();
  });
  it('한 번뿐인 것, 한 가지로만 쓴 것, 줄·칸·쉼표를 넘는 것은 알리지 않는다', () => {
    expect(words('시범 사업 안내\n시범사업 대상\n시범사업 기간')).toEqual([]);
    expect(words('시범 사업 안내\n시범 사업 대상')).toEqual([]);
    expect(words('시범\n사업\n| 시범 | 사업 |\n시범, 사업\n시범사업 대상\n시범사업 기간')).toEqual([]);
  });
  it('조사만 다른 꼴은 한 번만, 많이 섞인 것부터 다섯 가지까지', () => {
    expect(words('기후 변화에 대응\n기후 변화에 적응\n기후변화에 대응\n기후변화에 적응')).toEqual(['기후 변화']);
    const many = ['관계 기관', '지원 사업', '안전 점검', '현장 확인', '예산 집행', '추진 계획'];
    const text = many.flatMap((w, i) => Array.from({ length: i + 2 }, () => `${w}\n${w.replace(' ', '')}`)).join('\n');
    expect(words(text)).toEqual(many.slice(1).reverse());
  });
  it('결재 전 점검에 들어가고, 알림 글에 사람 이름이 실리지 않는다', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kd-spacing-'));
    const path = join(dir, '계획.md');
    const text = '# 계획\n\n시범 사업 안내\n\n시범 사업 대상\n\n시범사업 기간\n\n시범사업 예산\n\n담당자 홍길동 주무관\n\n담당자 홍길동 주무관\n\n담당자 홍길동주무관\n\n담당자 홍길동주무관\n';
    // 가리지 않은 글에서는 이름이 든 것도 걸린다
    expect(words(text)).toContain('홍길동 주무관');
    await writeFile(path, text);
    const r = await precheck({ path });
    expect(r.checked).toContain('띄어쓰기 통일');
    const mixed = r.items.filter((f) => f.rule === 'MIXED_SPACING');
    expect(mixed.map((f) => f.message).join()).toContain('"시범 사업"(2곳)');
    expect(JSON.stringify(mixed)).not.toContain('홍길동 주무관"');
  }, 60_000);
});
