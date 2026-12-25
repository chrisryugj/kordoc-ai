/** 97차 k27: 법령 점검의 전체 시간.
 *  받지 못함이 잇달아 두 번이면 그 갈래를 더 묻지 않는 규칙은 "느리지만 실패하지 않는 서버"에는 걸리지 않는다.
 *  요청마다 9초(시간 초과 10초 바로 아래)씩 걸리는 법제처에 인용 40개 문서를 물으면 요청 80번(법령 상한 30개 × 검색·조문,
 *  그 당시 판 10개 × 검색·조문), 약 12분이었다(1/10 축척 실측: 요청마다 0.9초 → 72.8초).
 *  법제처에 묻는 시간이 상한(3분)을 넘으면 남은 인용은 "확인하지 못함"으로 두고 끝낸다 */
import { describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { tempDir } from './tmp-dirs.js';
import { budget } from './cpu-time.js';

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-r97f-law-');
const { updateSettings } = await import('../src/infra/config.js');
const { lawCheck } = await import('../src/core/law/index.js');

/** 요청마다 delay 만큼 걸려 답하는 가짜 법제처. 묻는 이름의 법령이 늘 있고, 문서 날짜에는 다른 판이 시행 중이었다 */
async function slowDrf(delay: number) {
  let requests = 0;
  const row = (name: string, mst: string, ef: string, state: string) => ({ 법령명한글: name, 법령약칭명: '', 법령일련번호: mst, 법령ID: `L${name.replace(/\D/g, '')}`, 현행연혁코드: state, 시행일자: ef });
  const art = (txt: string) => ({ 법령: { 조문: { 조문단위: [{ 조문번호: '5', 조문여부: '조문', 조문내용: `제5조(신고) ${txt}`, 조문제목: '신고' }] } } });
  const srv = createServer((req, res) => {
    requests++;
    const u = new URL(req.url!, 'http://x');
    const p = u.searchParams;
    const json = (v: unknown) => setTimeout(() => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); }, delay);
    if (u.pathname.endsWith('lawSearch.do')) {
      const name = p.get('query') || `가온 ${(p.get('LID') ?? '').replace(/\D/g, '')}번 시험법`;
      const no = name.replace(/\D/g, '');
      const now = row(name, `N${no}`, '20261201', '현행');
      return json({ LawSearch: { law: p.get('target') === 'law' ? [now] : [row(name, `H${no}`, '20250101', '연혁')] } });
    }
    return json(art(p.get('target') === 'eflaw' ? '사업자는 매년 1회 신고하여야 한다.' : '사업자는 매년 2회 신고하여야 한다.'));
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${(srv.address() as { port: number }).port}/DRF/`, count: () => requests, close: () => new Promise((r) => srv.close(r)) };
}

/** 법령 n개를 조문까지 인용한 문서. from 을 달리해 시험마다 다른 법령을 묻는다(조회 캐시가 앞 시험의 답을 돌려주지 않게) */
const doc = (n: number, from = 1) => `${Array.from({ length: n }, (_, i) => `${i + 1}. 「가온 ${from + i}번 시험법」 제5조에 따라 사업자는 매년 1회 신고하여야 합니다.`).join('\n')}\n`;

describe('법제처가 느리게 답할 때', () => {
  // 축척 실측용: LAW_PROBE=1 이면 법령 40개 문서를 요청마다 0.9초(실제 9초의 1/10)로 끝까지 묻는다
  it.runIf(process.env.LAW_PROBE)('실측: 상한 없이 끝까지 묻는 시간', async () => {
    const drf = await slowDrf(900);
    try {
      await updateSettings({ law: { oc: 'test-oc' }, privacy: { offline: false } } as never);
      const t = Date.now();
      const r = await lawCheck({ text: doc(40, 1000), as_of: '2026-08-01', ai: false }, undefined, { base: drf.base, today: '2026-12-20', budgetMs: 1e9 } as never);
      process.stderr.write(`[probe] 요청 ${drf.count()}번, ${((Date.now() - t) / 1000).toFixed(1)}초, 확인 못 함 ${r.unchecked}/${r.citations.length}\n`);
    } finally { await drf.close(); }
  }, 600_000);

  it('묻는 시간이 상한을 넘으면 남은 인용은 확인하지 못함으로 두고 끝낸다', async () => {
    const drf = await slowDrf(150);
    try {
      await updateSettings({ law: { oc: 'test-oc' }, privacy: { offline: false } } as never);
      const t = Date.now();
      const r = await lawCheck({ text: doc(12, 2000), as_of: '2026-08-01', ai: false }, undefined, { base: drf.base, today: '2026-12-20', budgetMs: 1200 });
      const took = Date.now() - t;
      // 상한 없이는 요청 44번(법령 12개 × 검색·조문, 그 당시 판 10개 × 검색·조문), 요청마다 0.15초 + 간격 0.15초로 13초
      expect(took).toBeLessThan(budget(1200 + 5 * 150 + 1500));
      expect(drf.count()).toBeLessThan(20);
      expect(r.citations).toHaveLength(12);
      // 상한 전에 물은 법령은 대조한 그대로
      expect(r.citations[0].status).toBe('ok');
      expect(r.citations[0].changed_since?.kind).toBe('amended');
      expect(r.unchecked).toBeGreaterThanOrEqual(8);
      expect(r.citations[11].status).toBe('unchecked');
      expect(r.note).toMatch(/법제처 응답이 느려.*잠시 뒤 다시/);
      expect(r.note).not.toMatch(/인터넷 연결을 확인/);
      expect(r.checks?.skipped.join('\n')).toMatch(/응답이 느려/);
    } finally { await drf.close(); }
  }, 60_000);

  it('제때 답하는 법제처에는 걸리지 않는다', async () => {
    const drf = await slowDrf(0);
    try {
      await updateSettings({ law: { oc: 'test-oc' }, privacy: { offline: false } } as never);
      const r = await lawCheck({ text: doc(12, 3000), as_of: '2026-08-01', ai: false }, undefined, { base: drf.base, today: '2026-12-20' });
      expect(r.unchecked).toBe(0);
      expect(r.note ?? '').not.toMatch(/느려/);
    } finally { await drf.close(); }
  }, 60_000);
});
