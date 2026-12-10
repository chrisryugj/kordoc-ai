/** 58차 리뷰: 효과 집계 기록 파일(usage.json)
 *  USAGE-SYNC 쓰기가 sync 없이 바꿔 넣어 정전 때 빈·잘린 파일이 남았다 → 임시 파일을 sync 한 뒤 바꿔 넣는다
 *  USAGE-BROKEN 끝이 잘린 파일에 1건 저장하면 깨진 파일을 남기지 않고 이 엔진 기록으로 덮어 누적 기록이 사라졌다
 *    → 받은 공문 목록처럼 .broken-시각 으로 옮기고 새로 시작, usage_report 의 broken 표지로 화면이 되살리기를 안내 */

import { describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './tmp-dirs.js';

const synced = vi.hoisted(() => ({ n: 0 }));
vi.mock('node:fs', async (orig) => {
  const real = await orig<typeof import('node:fs')>();
  return { ...real, fsyncSync: (fd: number) => { synced.n++; return real.fsyncSync(fd); } };
});

const fresh = async () => { vi.resetModules(); return import('../src/infra/usage.js'); };
const useData = () => { const data = tempDir('kordoc-r58-usage-'); process.env.KORDOC_AI_DATA_DIR = data; return data; };
const FULL = JSON.stringify({ version: 1, since: '2026-01-02T00:00:00.000Z', months: { '2026-11': { draft: 120, redact: 40 } } });

describe('58차: 효과 집계 기록 파일', () => {
  it('저장은 임시 파일을 sync 한 뒤 바꿔 넣는다', async () => {
    useData();
    const u = await fresh();
    synced.n = 0;
    u.recordUsage('ai_draft', {}, {});
    u.flushUsage();
    expect(synced.n).toBeGreaterThan(0);
  });

  it('끝이 잘린 파일에 1건 저장해도 깨진 파일을 옆에 남기고, 화면에 옮긴 파일과 틀린 곳을 알린다', async () => {
    const data = useData();
    const cut = FULL.slice(0, FULL.length - 10);
    fs.writeFileSync(join(data, 'usage.json'), cut);
    const u = await fresh();
    u.recordUsage('ai_draft', {}, {});
    u.flushUsage();
    const kept = fs.readdirSync(data).filter((n) => n.startsWith('usage.json.broken-'));
    expect(kept.length).toBe(1);
    expect(fs.readFileSync(join(data, kept[0]), 'utf-8')).toBe(cut);
    const saved = JSON.parse(fs.readFileSync(join(data, 'usage.json'), 'utf-8'));
    expect(saved.broken).toMatchObject({ file: join(data, kept[0]), at: expect.stringMatching(/번째 줄 \d+번째 칸 근처/) });
    const r = u.usageReport('all');
    expect(r.broken?.file).toBe(join(data, kept[0]));
    expect(r.items.find((i) => i.key === 'ai_draft')!.count).toBe(1);

    // 다른 엔진(MCP)이 저장해도 표지는 남는다
    const mcp = await fresh();
    mcp.recordUsage('ai_draft', {}, {});
    mcp.flushUsage();
    expect(JSON.parse(fs.readFileSync(join(data, 'usage.json'), 'utf-8')).broken?.file).toBe(join(data, kept[0]));

    // 안내 닫기: 표지를 빼고, 옮긴 파일은 그대로
    expect(u.usageDismissBroken()).toBe(true);
    expect(u.usageReport('all').broken).toBeUndefined();
    const after = JSON.parse(fs.readFileSync(join(data, 'usage.json'), 'utf-8'));
    expect(after.broken).toBeUndefined();
    expect(Object.values(after.months as Record<string, Record<string, number>>)[0].ai_draft).toBe(2);
    expect(fs.existsSync(join(data, kept[0]))).toBe(true);
    expect(u.usageDismissBroken()).toBe(false);
  });

  it('보기만 해도(효과 화면) 깨진 파일을 옆으로 옮기고 표지를 돌려준다, 빈 파일은 empty', async () => {
    const data = useData();
    fs.writeFileSync(join(data, 'usage.json'), '');
    const u = await fresh();
    const r = u.usageReport('month');
    expect(r.broken).toMatchObject({ empty: true });
    expect(fs.readdirSync(data).filter((n) => n.startsWith('usage.json.broken-')).length).toBe(1);
  });

  it('멀쩡한 파일은 그대로 합치고 표지가 없다', async () => {
    const data = useData();
    fs.writeFileSync(join(data, 'usage.json'), FULL);
    const u = await fresh();
    u.recordUsage('ai_draft', {}, {});
    u.flushUsage();
    const saved = JSON.parse(fs.readFileSync(join(data, 'usage.json'), 'utf-8'));
    expect(saved.months['2026-11']).toEqual({ draft: 120, redact: 40 });
    expect(saved.broken).toBeUndefined();
    expect(u.usageReport('all').broken).toBeUndefined();
    expect(fs.readdirSync(data).filter((n) => n.startsWith('usage.json.broken-'))).toEqual([]);
  });
});
