/** 66차: 법령 점검
 *  M1 한 번 공포된 개정(법령일련번호 같음)이 시행일 둘로 나뉘면 현행 글을 그 당시 글로 써서 그 뒤 개정된 조문을 놓쳤다
 *  M2 조회 캐시를 받은 때부터 24시간 두어, 0시에 바뀐 현행판을 다음 날 옛 판으로 물었다 → 받은 날 자정까지만 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { tempDir } from './tmp-dirs.js';

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-r66-law-');
const { updateSettings } = await import('../src/infra/config.js');
const { lawCheck } = await import('../src/core/law/index.js');
const { cacheGet, cacheSet } = await import('../src/core/law/cache.js');

afterEach(() => { vi.useRealTimers(); });

describe('그 당시 조문', () => {
  it('같은 일련번호의 다른 시행일 판은 그 판의 글로 견준다', async () => {
    const row = (mst: string, ef: string, state: string) => ({ 법령명한글: '가온 단계시행 시험법', 법령약칭명: '', 법령일련번호: mst, 법령ID: 'L1', 현행연혁코드: state, 시행일자: ef });
    const art = (txt: string) => ({ 법령: { 조문: { 조문단위: [{ 조문번호: '5', 조문여부: '조문', 조문내용: `제5조(신고) ${txt}`, 조문제목: '신고' }] } } });
    const seen: string[] = [];
    const srv = createServer((req, res) => {
      const u = new URL(req.url!, 'http://x'); const p = u.searchParams; seen.push(`${u.pathname}?${[...p].filter(([k]) => k !== 'OC').map(([k, v]) => `${k}=${v}`).join('&')}`);
      const json = (v: unknown) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
      if (u.pathname.endsWith('lawSearch.do')) {
        const law = p.get('target') === 'law' ? [row('M1', '20261201', '현행')] : [row('M1', '20261201', '현행'), row('M1', '20260601', '연혁'), row('M0', '20250101', '연혁')];
        const until = /~(\d{8})$/.exec(p.get('efYd') ?? '')?.[1];
        return json({ LawSearch: { law: until ? law.filter((r) => r.시행일자 <= until) : law } });
      }
      if (p.get('target') === 'law') return json(art('사업자는 매년 1회 신고하고 전자적 방법으로 제출하여야 한다.')); // 2026-12-01 부터
      if (p.get('target') === 'eflaw' && p.get('MST') === 'M1' && p.get('efYd') === '20260601') return json(art('사업자는 매년 1회 신고하여야 한다.')); // 2026-06-01 판
      return json(art('옛 판'));
    });

    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}/DRF/`;
      await updateSettings({ law: { oc: 'test-oc' }, privacy: { offline: false } } as never);
      const r = await lawCheck({ text: '1. 「가온 단계시행 시험법」 제5조에 따라 사업자는 매년 1회 신고하여야 합니다.', as_of: '2026-08-01', ai: false }, undefined, { base, today: '2026-12-20' });
      expect(r.citations[0].changed_since?.kind).toBe('amended');
      expect(seen.some((q) => /target=eflaw&MST=M1&efYd=20260601/.test(q))).toBe(true);
    } finally {
      srv.close();
    }
  });
});

describe('조회 캐시', () => {
  it('받은 날 자정이 지나면 다시 묻는다', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 19, 23, 50));
    cacheSet('시험:자정', { mst: 'M1' });
    expect(cacheGet('시험:자정')).toEqual({ mst: 'M1' });
    vi.setSystemTime(new Date(2026, 11, 20, 0, 5));
    expect(cacheGet('시험:자정')).toBeUndefined();
  });
});
