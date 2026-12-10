/** 54차 리뷰: 받은 공문 목록
 *  INBOX-SAMEPATH id 가 경로 해시라, 같은 자리(늘 같은 이름으로 내려받는 폴더)에 다른 공문을 덮어 받아 넣으면 앞 공문 줄(끝냄·메모·접수일)이
 *    목록과 접수대장에서 통째로 사라졌다 → 문서번호(없으면 내용 지문)가 다르면 앞 줄을 두고 새 줄을 다른 id 로 더한다
 *  INBOX-BROKEN 깨진(잘린·0바이트) inbox.json 은 옆으로 옮기고 빈 목록만 돌려줘, 받은 공문·상태·메모가 말없이 사라진 것으로 보였다
 *    → 설정 파일처럼 broken 표지를 돌려주고 안내를 닫을 때까지 남긴다
 *  INBOX-SHAPE requests 가 빠진 줄의 상태를 바꾸면 영어 TypeError 로 실패했다 → 읽을 때 꼴을 맞춘다 */

import { describe, it, expect, vi } from 'vitest';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx } from 'kordoc';
import { call, sample, setupEnv } from './doc-helpers.js';
import { inboxId } from '../src/core/inbox/index.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const A = sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx');
const B_MD = '가온도\n\n수신  가온시장\n(경유)\n제목  2027년 업무계획 제출 요청\n\n1. 2027년 업무계획을 12. 24.(목)까지 제출하여 주시기 바랍니다.  끝.\n\n가온도지사\n\n시행 기획담당관-777 (2026. 12. 9.)  접수';
/** 문서번호(시행 줄) 없는 합성 공문 */
const noNumber = (body: string) => ['가온도', '수신 가온시장', '(경유)', '제목 자료 제출 요청', body, '가온도지사'].join('\n\n');

type Item = { id: string; path: string; doc_number?: string; title?: string; status: string; note?: string; added_at: string; due?: string; requests: unknown[] };
const list = async (): Promise<Item[]> => (await call('inbox_list')).items;

describe('INBOX-SAMEPATH 같은 자리에 다른 공문을 덮어 받으면', () => {
  it('앞 공문 줄(끝냄·메모·접수일)은 그대로 두고 새 공문은 새 줄로, 같은 공문을 다시 넣으면 그 줄만 갱신', async () => {
    const env = setupEnv();
    const p = join(env.work, '공문.hwpx');
    copyFileSync(A, p);
    const first: Item = (await call('inbox_add', { paths: [p] })).items[0];
    expect(first.id).toBe(inboxId(p));
    await call('inbox_update', { id: first.id, status: 'done', note: '체육회 명단 12. 5. 회신함' });

    writeFileSync(p, Buffer.from(await markdownToHwpx(B_MD)));
    const second: Item = (await call('inbox_add', { paths: [p] })).items[0];
    expect(second.id).not.toBe(first.id);
    expect(second).toMatchObject({ doc_number: expect.stringContaining('기획담당관-777'), status: 'todo', due: '2026-12-24' });
    expect(second.note).toBeUndefined();

    const rows = await list();
    expect(rows).toHaveLength(2);
    expect(rows.find((x) => x.id === first.id)).toMatchObject({ doc_number: first.doc_number, status: 'done', note: '체육회 명단 12. 5. 회신함', added_at: first.added_at });

    // 같은 공문(B)을 다시 넣으면 B 줄만 갱신 (줄이 늘지 않는다)
    await call('inbox_update', { id: second.id, note: 'B 메모' });
    const again: Item = (await call('inbox_add', { paths: [p] })).items[0];
    expect(again).toMatchObject({ id: second.id, note: 'B 메모', added_at: second.added_at });
    // 앞 공문(A)을 같은 자리에 다시 받아 넣으면 A 줄로 돌아간다 (끝냄·메모 그대로)
    copyFileSync(A, p);
    expect((await call('inbox_add', { paths: [p] })).items[0]).toMatchObject({ id: first.id, status: 'done', note: '체육회 명단 12. 5. 회신함' });
    expect(await list()).toHaveLength(2);

    // 접수대장에도 두 줄
    expect((await call('inbox_export', { output_path: join(env.out, '접수대장.xlsx') })).count).toBe(2);
  }, 60_000);

  it('문서번호 없는 공문은 읽은 글의 지문으로 가른다', async () => {
    const env = setupEnv();
    const p = join(env.work, '받은 공문.txt');
    writeFileSync(p, noNumber('1. 명단을 12. 18.(금)까지 제출하여 주시기 바랍니다.'));
    const first: Item = (await call('inbox_add', { paths: [p] })).items[0];
    expect(first.doc_number).toBeUndefined();
    await call('inbox_update', { id: first.id, status: 'done' });
    // 같은 글을 다시 넣으면 같은 줄
    expect((await call('inbox_add', { paths: [p] })).items[0]).toMatchObject({ id: first.id, status: 'done' });
    // 제목이 같아도 글이 다르면(새 공문) 새 줄
    writeFileSync(p, noNumber('1. 결과를 12. 30.(수)까지 보고하여 주시기 바랍니다.'));
    const next: Item = (await call('inbox_add', { paths: [p] })).items[0];
    expect(next).toMatchObject({ status: 'todo', due: '2026-12-30' });
    expect(next.id).not.toBe(first.id);
    expect((await list()).map((x) => x.status).sort()).toEqual(['done', 'todo']);
    // 화면으로는 지문이 나가지 않는다
    expect(next).not.toHaveProperty('fp');
  }, 60_000);
});

describe('INBOX-BROKEN 깨진 목록 파일', () => {
  const item = (id: string) => ({
    id, path: `/가온시/받은공문/${id}.hwpx`, name: `${id}.hwpx`, added_at: '2026-12-01T00:00:00.000Z', status: 'todo',
    title: `공문 ${id}`, requests: [{ text: '자료 제출', due: '2026-12-20' }], note: '과장님께 보고함',
  });

  it('잘린 파일: 옆으로 옮기고 표지(옮긴 파일)를 돌려준다. 공문을 넣어도 안내를 닫을 때까지 남는다', async () => {
    const env = setupEnv();
    const inbox = join(env.data, 'inbox.json');
    writeFileSync(inbox, JSON.stringify({ version: 1, items: [item('a'), item('b')] }, null, 2).slice(0, 180));
    const r = await call('inbox_list');
    expect(r.items).toEqual([]);
    expect(r.broken.file).toMatch(/inbox\.json\.broken-\d+$/);
    expect(r.broken.empty).toBeUndefined();
    expect(readFileSync(r.broken.file, 'utf-8')).toContain('"id": "a"');
    expect(existsSync(inbox)).toBe(false);
    // 다시 읽어도(옮긴 뒤 저장 전) 같은 표지
    expect((await call('inbox_list')).broken).toEqual(r.broken);

    const p = join(env.work, '공문.hwpx');
    copyFileSync(A, p);
    await call('inbox_add', { paths: [p] });
    const after = await call('inbox_list');
    expect(after.items).toHaveLength(1);
    expect(after.broken).toEqual(r.broken);
    expect(JSON.parse(readFileSync(inbox, 'utf-8')).broken).toEqual(r.broken);

    expect(await call('inbox_dismiss_broken')).toBe(true);
    expect(await call('inbox_dismiss_broken')).toBe(false);
    const closed = await call('inbox_list');
    expect(closed).not.toHaveProperty('broken');
    expect(closed.items).toHaveLength(1);
    // 깨진 파일은 그대로 남는다
    expect(existsSync(r.broken.file)).toBe(true);
  }, 60_000);

  it('0바이트 파일(정전): 되살릴 내용이 없다는 표지', async () => {
    const env = setupEnv();
    writeFileSync(join(env.data, 'inbox.json'), '');
    const r = await call('inbox_list');
    expect(r.items).toEqual([]);
    expect(r.broken).toMatchObject({ file: expect.stringMatching(/inbox\.json\.broken-/), empty: true });
  });

  it('JSON 은 맞지만 목록 꼴이 아니면(items 없음) 깨진 것으로 옮긴다: 다음 저장이 덮어쓰지 않게', async () => {
    const env = setupEnv();
    writeFileSync(join(env.data, 'inbox.json'), '{"version":1,"list":[]}');
    const r = await call('inbox_list');
    expect(readFileSync(r.broken.file, 'utf-8')).toBe('{"version":1,"list":[]}');
  });

  it('다른 엔진(MCP)이 옮겨 두고 아직 새로 저장하지 않았어도 알린다', async () => {
    const env = setupEnv();
    writeFileSync(join(env.data, 'inbox.json.broken-1796872162753'), '{"version":1,"items":[{"id":"a"');
    expect((await call('inbox_list')).broken).toMatchObject({ file: join(env.data, 'inbox.json.broken-1796872162753') });
  });

  it('잠깐 못 읽은 것(폴더로 막힘 등)은 깨진 것이 아니다: 옮기지 않고 할 일을 알린다', async () => {
    const env = setupEnv();
    const inbox = join(env.data, 'inbox.json');
    writeFileSync(inbox, JSON.stringify({ version: 1, items: [item('a')] }));
    renameSync(inbox, `${inbox}.aside`);
    // 같은 이름의 폴더: 읽기가 EISDIR 로 실패
    mkdirSync(inbox);
    await expect(call('inbox_list')).rejects.toThrow(/읽지 못했습니다.*다시 시도하세요/);
    rmdirSync(inbox);
    renameSync(`${inbox}.aside`, inbox);
    expect(readdirSync(env.data).filter((f) => f.includes('.broken-'))).toEqual([]);
    expect((await call('inbox_list')).items).toHaveLength(1);
  });
});

describe('INBOX-SHAPE 꼴이 틀린 줄도 읽고 고친다', () => {
  it('requests·added_at·status 가 빠지거나 틀린 줄: 목록·상태 바꾸기·접수대장이 된다', async () => {
    const env = setupEnv();
    writeFileSync(join(env.data, 'inbox.json'), JSON.stringify({
      version: 1,
      items: [
        { id: 'a', path: '/가온시/받은공문/a.hwpx', name: 'a.hwpx', added_at: '2026-12-01T00:00:00.000Z', status: 'todo', title: '공문 a' },
        { id: 'b', path: '/가온시/받은공문/b.hwpx', status: 'zzz', title: 7, requests: [null, { text: '자료 제출', due: 3 }, { text: '명단 회신', due: '2026-12-20' }] },
      ],
    }));
    const rows = await list();
    expect(rows.map((x) => x.id).sort()).toEqual(['a', 'b']);
    expect(rows.find((x) => x.id === 'b')).toMatchObject({ name: 'b.hwpx', added_at: '', status: 'todo', requests: [{ text: '자료 제출' }, { text: '명단 회신', due: '2026-12-20' }] });
    expect(rows.find((x) => x.id === 'b')).not.toHaveProperty('title');
    expect((await call('inbox_update', { id: 'a', status: 'done' })).status).toBe('done');
    expect((await call('inbox_update', { id: 'b', note: '확인' })).note).toBe('확인');
    expect((await call('inbox_export', { output_path: join(env.out, '대장.xlsx') })).count).toBe(2);
  });
});
