/** 62차 리뷰: 받은 공문 넣기
 *  L1 문서번호 없는 같은 공문을 "공문 (1).txt" 로 다시 받아 넣으면 두 줄이 생기고 효과 집계에 두 번 들어갔다 → 읽은 글 지문으로 같은 공문
 *  L2 깨진 png 에 "그림 파일을 넣으세요" 안내, 이진 내용 .txt 를 공문으로 받았다 → 손상 안내, 이진 글은 거절 */

import { describe, it, expect, vi } from 'vitest';
import { copyFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import iconv from 'iconv-lite';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const TEXT = ['가온시 체육회', '수신 각 시군 체육회장', '제목 선수 명단 제출', '1. 선수 명단을 12. 20.(일)까지 제출하여 주시기 바랍니다. 끝.', '가온시체육회장'].join('\n');

describe('L1 문서번호 없는 같은 공문을 다른 이름으로 다시 넣기', () => {
  it('"공문 (1).txt" 는 새 줄을 만들지 않고 added 0 (효과 집계도 한 번)', async () => {
    const env = setupEnv();
    const a = join(env.work, '공문.txt');
    const b = join(env.work, '공문 (1).txt');
    writeFileSync(a, TEXT);
    copyFileSync(a, b);
    const r1 = await call('inbox_add', { paths: [a] });
    const r2 = await call('inbox_add', { paths: [b] });
    expect(r1.items[0].doc_number).toBeUndefined();
    expect([r1.added, r2.added]).toEqual([1, 0]);
    expect(r2.items[0].id).toBe(r1.items[0].id);
    expect((await call('inbox_list')).items).toHaveLength(1);
  });

  it('글이 다른 공문은 따로 넣는다', async () => {
    const env = setupEnv();
    const a = join(env.work, '공문.txt');
    const b = join(env.work, '공문 (1).txt');
    writeFileSync(a, TEXT);
    writeFileSync(b, TEXT.replace('12. 20.(일)', '12. 22.(화)'));
    await call('inbox_add', { paths: [a] });
    expect((await call('inbox_add', { paths: [b] })).added).toBe(1);
    expect((await call('inbox_list')).items).toHaveLength(2);
  });
});

describe('L2 깨진 그림·이진 글 파일', () => {
  it('깨진 png 는 손상 안내, 이진 내용 .txt 는 글 파일이 아니라고 거절', async () => {
    const env = setupEnv();
    const png = join(env.work, '쓰레기.png');
    const bin = join(env.work, '이진.txt');
    writeFileSync(png, Buffer.from('not an image at all'.repeat(50)));
    writeFileSync(bin, Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 37) % 256)));
    const r = await call('inbox_add', { paths: [png, bin] });
    expect(r.items).toEqual([]);
    const err = Object.fromEntries(r.failed.map((f: { path: string; error: string }) => [f.path, f.error]));
    expect(err[png]).toBe('그림 파일이 손상됐거나 그림이 아닌 파일입니다. 원본 그림을 다시 받거나 다시 찍거나 스캔해 넣으세요.');
    expect(err[bin]).toMatch(/^글 파일이 아닙니다/);
  });

  it('보통 글 파일(UTF-8 탭·CP949 한글)은 그대로 받는다', async () => {
    const env = setupEnv();
    const utf8 = join(env.work, '공문.txt');
    const cp949 = join(env.work, '공문_완성형.txt');
    writeFileSync(utf8, TEXT.replace('1. ', '1.\t'));
    writeFileSync(cp949, iconv.encode(TEXT.replace('12. 20.', '12. 21.'), 'cp949'));
    const r = await call('inbox_add', { paths: [utf8, cp949] });
    expect(r.failed).toEqual([]);
    expect(r.items.map((x: { title?: string }) => x.title)).toEqual(['선수 명단 제출', '선수 명단 제출']);
  });
});
