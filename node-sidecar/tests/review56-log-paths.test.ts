/** 56차 리뷰 L3: 엔진 로그(stderr)에 문서 전체 경로가 찍혔다.
 *  MCP 모드에서는 AI 프로그램이 엔진 stderr 를 자기 로그 파일에 남긴다: 폴더 이름(부서·사람 이름이 든 경로)이 남의 로그에 쌓인다.
 *  로그에는 파일 이름(basename)만 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { muteNotifications } from '../src/infra/progress.js';
import { formFill, formSchema } from '../src/core/fill/index.js';
import { ocr } from '../src/core/ocr/index.js';
import { mergeFiles } from '../src/core/merge/index.js';
import { editOpen, editSave, editClose } from '../src/core/edit/index.js';
import { sample } from './doc-helpers.js';
import { tempDir } from './tmp-dirs.js';

const base = tempDir('kordoc-r56-log-');
process.env.KORDOC_AI_DATA_DIR = join(base, 'appdata');
mkdirSync(join(base, 'appdata'), { recursive: true });
muteNotifications();
// 로그에 나오면 안 되는 폴더 이름
const SECRET = '총무과-김가온-인사자료';
const dir = join(base, SECRET);
mkdirSync(dir, { recursive: true });
const HWPX = join(dir, '양식.hwpx');
const PDF = join(dir, '공문.pdf');
copyFileSync(sample('3-민원서류_정보공개 청구서.hwpx'), HWPX);
copyFileSync(sample('1-받은공문_도민체육대회 참가 협조 요청.pdf'), PDF);
writeFileSync(join(dir, '깨진.pdf'), '%PDF-1.4 깨진 파일');
writeFileSync(join(dir, '깨진.hwpx'), 'PK 아님');

let logged = '';
let spy: ReturnType<typeof vi.spyOn>;
beforeAll(() => {
  spy = vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string | Uint8Array) => { logged += String(chunk); return true; }) as never);
});
afterAll(() => spy.mockRestore());

/** 일을 돌리고 그동안 찍힌 로그를 준다 (일의 성패는 보지 않는다) */
async function logsOf(work: () => Promise<unknown>): Promise<string> {
  logged = '';
  await work().catch(() => undefined);
  return logged;
}
function onlyNames(log: string, name: string) {
  expect(log).toContain(name);
  expect(log).not.toContain(SECRET);
}

describe('엔진 로그에는 파일 이름만', () => {
  const signal = new AbortController().signal;

  it('양식 칸 읽기·채우기', async () => {
    onlyNames(await logsOf(() => formSchema({ input_path: HWPX })), '양식.hwpx');
    onlyNames(await logsOf(() => formFill({ input_path: HWPX, values: { 성명: '김가온' }, output_path: join(dir, '채움.hwpx') })), '양식.hwpx');
  });

  it('글자 읽기(OCR): 시작·실패', async () => {
    onlyNames(await logsOf(() => ocr({ input_path: join(dir, '없는 스캔.pdf') }, signal)), '없는 스캔.pdf');
  });

  it('PDF 합치기: 못 읽은 파일·결과', async () => {
    const log = await logsOf(() => mergeFiles({ files: [PDF, join(dir, '깨진.pdf')], output_path: join(dir, '합본.pdf'), mode: 'native' }, signal));
    onlyNames(log, '깨진.pdf');
    expect(log).toContain('합본.pdf');
  });

  it('한글 합치기·글 합치기: 못 읽은 파일·결과', async () => {
    onlyNames(await logsOf(() => mergeFiles({ files: [HWPX, join(dir, '깨진.hwpx')], output_path: join(dir, '합본.hwpx'), mode: 'native' }, signal)), '깨진.hwpx');
    const log = await logsOf(() => mergeFiles({ files: [HWPX, join(dir, '없는 문서.hwpx')], output_path: join(dir, '합본.md') }, signal));
    onlyNames(log, '없는 문서.hwpx');
    expect(log).toContain('합본.md');
  });

  it('문서 편집 저장', async () => {
    const s = await editOpen({ input_path: HWPX, include_doc: false });
    try {
      onlyNames(await logsOf(() => editSave({ session_id: s.session_id, output_path: join(dir, '편집본.hwpx') })), '편집본.hwpx');
    } finally {
      await editClose({ session_id: s.session_id });
    }
  });
});
