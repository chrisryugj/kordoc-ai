/** kordoc 의 "넣지 못한 까닭"·"고칠 수 없는 까닭"이 화면·도구 결과에 그대로 실리던 나머지 길
 *  (1회차는 문서 편집의 edit_patch 만 옮겼다): 편집 화면의 "여기는 고칠 수 없습니다: …"(capabilities),
 *  서식 그대로 반영(patch_document·표기 고치기 lint_fix), 블록 고치기(patch_blocks).
 *  줄표·"(v1)"·"소스맵"·"structure: false"·"블록"·"셀" 이 사용자에게 보였다 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { markdownToHwpx, parse } from 'kordoc';
import { skipReason } from '../src/core/skip-reason.js';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

/** 화면에 보이면 안 되는 것: 줄표, 판 표시, 옵션·필드 이름, 내부 낱말 */
const INTERNAL = /[—–]|\(v\d+\)|structure|소스맵|매핑|블록|셀|cells|newText|borderFills|header/;

/** kordoc 배포본에 적힌 사유 문장 (reason: "…" 과 …_SKIP = "…") */
function kordocReasons(): string[] {
  const dist = dirname(createRequire(import.meta.url).resolve('kordoc'));
  const found = new Set<string>();
  for (const f of readdirSync(dist).filter((n) => n.endsWith('.js'))) {
    const src = readFileSync(join(dist, f), 'utf8');
    for (const m of src.matchAll(/(?:\breason: |_SKIP = )(["`])((?:(?!\1)[^\\\n])*)\1/g)) {
      if (/[가-힣]/.test(m[2])) found.add(m[2].replace(/\$\{[^}]*\}/g, 'image'));
    }
  }
  return [...found];
}

describe('kordoc 사유 → 화면 글', () => {
  it('kordoc 배포본의 사유 문장 어느 것에도 줄표·내부 낱말이 남지 않는다', () => {
    const reasons = kordocReasons();
    // 사유를 못 모으면 이 시험이 아무것도 보지 않는다 (kordoc 이 적는 꼴을 바꾼 때)
    expect(reasons.length).toBeGreaterThan(30);
    expect(reasons).toContain('강제 줄바꿈 문단의 각주·자동번호 — 수정 미지원');
    const left = reasons.map((r) => [r, skipReason(r)]).filter(([, shown]) => INTERNAL.test(shown));
    expect(left).toEqual([]);
  });

  it('모르는 사유도 줄표와 판 표시·옵션 이름을 걷는다', () => {
    expect(skipReason('새 블록 종류는 미지원 (v2) — 원본 유지')).toBe('새 문단 종류는 미지원: 원본 유지');
    expect(skipReason('셀 소스맵 매핑 실패 (structure: false)')).toBe('칸 문서에서 자리를 찾지 못함');
  });
});

describe('사유가 실리는 길', () => {
  let doc: string;
  beforeAll(async () => {
    const env = setupEnv();
    doc = join(env.work, '편집.hwpx');
    writeFileSync(doc, Buffer.from(await markdownToHwpx('# 제목\n\n첫 문단입니다.\n\n주소: 가온시 시청로 1<br>전화: 031-000-0000\n\n| 가 | 나 |\n| --- | --- |\n| 1 | 2 |\n\n끝 문단[^1]\n\n문의<br>총무과[^2]\n\n[^1]: 각주 글\n[^2]: 둘째 각주\n')));
  });

  it('문서 편집: 각주가 든 강제 줄바꿈 문단을 누르면 뜨는 "여기는 고칠 수 없습니다: …" 의 까닭', async () => {
    const r = await call('edit_open', { input_path: doc });
    const locked = (r.capabilities as Array<{ capability: string; reason?: string }>).filter((c) => c.capability === 'locked');
    expect(locked.length).toBeGreaterThan(0);
    expect(locked.map((c) => c.reason)).toContain('강제 줄바꿈(Shift+Enter)과 각주·자동 번호가 함께 든 문단');
    for (const c of r.capabilities as Array<{ reason?: string; cells?: Array<Array<{ reason?: string }>> }>) {
      for (const why of [c.reason, ...(c.cells ?? []).flat().map((x) => x.reason)]) if (why) expect(why).not.toMatch(INTERNAL);
    }
    await call('edit_close', { session_id: r.session_id });
  });

  it('문서 편집: 강제 줄바꿈 문단은 줄바꿈을 지키며 고친다', async () => {
    const r = await call('edit_open', { input_path: doc });
    const at = (r.blocks as Array<{ text?: string }>).findIndex((b) => b.text?.includes('시청로 1\n전화'));
    expect(r.capabilities[at].capability).not.toBe('locked');
    const p = await call('edit_patch', { session_id: r.session_id, edits: [{ blockIndex: at, newText: '주소: 가온시 시청로 2\n전화: 031-000-0001' }] });
    expect([p.applied, p.skipped]).toEqual([1, []]);
    expect(p.blocks[at].text).toBe('주소: 가온시 시청로 2\n전화: 031-000-0001');
    await call('edit_close', { session_id: r.session_id });
  });

  it('서식 그대로 반영(patch_document): 제목 수준만 바꾸고 각주를 지운 글을 주면', async () => {
    const md = (await parse(readFileSync(doc))).markdown;
    expect(md).toContain('끝 문단1) (주: 1) 각주 글)');
    const r = await call('patch_document', { path: doc, markdown: md.replace('# 제목', '## 제목').replace('끝 문단1) (주: 1) 각주 글)', '끝 문단을 고침') });
    const why = (r.skipped as Array<{ reason: string }>).map((s) => s.reason);
    expect(why).toContain('각주 번호는 여기서 지우지 못해 그대로 두었습니다. 각주는 한글 편집기에서 지우세요.');
    expect(why).toContain('글이 아니라 제목 수준·서식만 바뀐 곳은 넣지 못함');
    for (const w of why) expect(w).not.toMatch(INTERNAL);
  });

  it('블록 고치기(patch_blocks): 표에 글을 넣으면', async () => {
    const r = await call('patch_blocks', { input_path: doc, edits: [{ blockIndex: 3, newText: '표를 글로' }, { blockIndex: 2, newText: '한 줄로' }], include_doc: false });
    expect([r.applied, r.skipped.length]).toEqual([1, 1]);
    for (const s of r.skipped as Array<{ reason: string }>) expect(s.reason).not.toMatch(INTERNAL);
  });
});
