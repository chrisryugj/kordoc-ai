/** 54차 리뷰: 효과 집계 (한 프로세스에 usage 모듈을 두 벌 띄워 앱 엔진·MCP 엔진으로 쓴다)
 *  USAGE-STALE 효과 화면이 처음 읽은 기록만 보아 MCP 엔진이 그 뒤 저장한 건수가 안 보임
 *  USAGE-RESET-SINCE 기록 지우기 뒤 MCP 엔진이 한 번 저장하면 집계 시작일이 지우기 전 날짜로 돌아감
 *  USAGE-SHAPE months 가 빠진 usage.json 이면 효과 화면이 영어 TypeError, 그 뒤 건수가 안 쌓임
 *  USAGE-UNITS "처리 문서 N건"이 쪽·장·파일을 한데 더함 (스캔 300쪽 하나 = 300건) */

import { describe, it, expect, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './tmp-dirs.js';

const fresh = async () => { vi.resetModules(); return import('../src/infra/usage.js'); };
const disk = (data: string) => JSON.parse(readFileSync(join(data, 'usage.json'), 'utf-8')) as { since: string; months: Record<string, Record<string, number>> };
const draftOf = (r: { items: Array<{ key: string; count: number }> }) => r.items.find((i) => i.key === 'draft')!.count;
const useData = () => { const data = tempDir('kordoc-r54-usage-'); process.env.KORDOC_AI_DATA_DIR = data; return data; };

describe('54차: 효과 집계', () => {
  it('다른 엔진(MCP)이 저장한 건수가 앱 엔진의 효과 화면에 보인다 (아직 못 쓴 이 엔진 몫도 함께)', async () => {
    const data = useData();
    const app = await fresh();
    app.recordUsage('generate_hwpx', {}, {});
    app.flushUsage();
    expect(draftOf(app.usageReport('month'))).toBe(1);
    const mcp = await fresh();
    for (let i = 0; i < 5; i++) mcp.recordUsage('generate_hwpx', {}, {});
    mcp.flushUsage();
    expect(Object.values(disk(data).months)[0].draft).toBe(6);
    expect(draftOf(app.usageReport('month'))).toBe(6);
    // 이 엔진이 더하고 아직 저장하지 않은 몫은 두 번 세지 않고 한 번 얹는다
    app.recordUsage('generate_hwpx', {}, {});
    expect(draftOf(app.usageReport('month'))).toBe(7);
    expect(draftOf(app.usageReport('month'))).toBe(7);
    app.flushUsage();
    expect(Object.values(disk(data).months)[0].draft).toBe(7);
  });

  it('기록 지우기 뒤 지우기 전 기록을 들고 있던 MCP 엔진이 저장해도 집계 시작일이 지우기 전으로 돌아가지 않는다', async () => {
    const data = useData();
    writeFileSync(join(data, 'usage.json'), JSON.stringify({ version: 1, since: '2026-03-01T00:00:00.000Z', months: { '2026-03': { draft: 40 } } }));
    const app = await fresh();
    const mcp = await fresh();
    mcp.recordUsage('generate_hwpx', {}, {});
    mcp.flushUsage();
    await app.usageReset();
    app.flushUsage();
    const after = disk(data).since;
    expect(after > '2026-03-01').toBe(true);
    mcp.recordUsage('generate_hwpx', {}, {});
    mcp.flushUsage();
    expect(disk(data).since).toBe(after);
    const all = (await fresh()).usageReport('all');
    expect(all.total_count).toBe(1);
  });

  it('months 가 빠진 usage.json 이어도 효과 화면이 열리고 건수가 쌓인다', async () => {
    const data = useData();
    writeFileSync(join(data, 'usage.json'), JSON.stringify({ version: 1, since: '2026-11-01T00:00:00.000Z' }));
    const u = await fresh();
    expect(u.usageReport('month').total_count).toBe(0);
    u.recordUsage('generate_hwpx', {}, {});
    expect(draftOf(u.usageReport('month'))).toBe(1);
    u.flushUsage();
    const d = disk(data);
    expect(Object.values(d.months)[0].draft).toBe(1);
    expect(d.since).toBe('2026-11-01T00:00:00.000Z');
  });

  it('쪽·장·파일은 처리 건수에 더하지 않고 단위별로 따로 센다', async () => {
    useData();
    const u = await fresh();
    u.recordUsage('ocr', {}, { page_count: 300 });
    u.recordUsage('generate_hwpx', {}, {});
    u.recordUsage('collect_gather', {}, { submissions: 2 });
    const r = u.usageReport('month');
    u.flushUsage();
    expect(r.total_count).toBe(3);
    expect(r.unit_counts).toEqual([{ unit: '건', count: 3 }, { unit: '쪽', count: 300 }]);
  });
});
