/** 글자 읽기 실행기(onnxruntime)의 사용 통계를 켜지 않는다 (101차 k03)
 *
 *  맥판 onnxruntime 은 기본으로 사용 통계를 Microsoft 로 보내고, 프로세스의 실제 환경 변수로만 끌 수 있다. kordoc 이 글자를 읽기 전에 그 값을
 *  넣지만 작업자 스레드의 process.env 는 사본이라 네이티브 모듈에는 효과가 없다: 엔진을 켜고 3MB 넘는 스캔 PDF 를 먼저 읽으면(작업자가 읽는다)
 *  통계 저장소와 기기 번호 파일이 사용자 폴더에 생겼다. 엔진 묶음을 임시 홈 폴더로 띄우고 바깥 통신은 막은 채 그 파일이 생기는지 본다 */

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import { expect, it } from 'vitest';

const BUNDLE = join(import.meta.dirname, '..', 'dist', 'bundle.mjs');
const LINE = '가온시 총무과 회의 자료';

/** 글자층 없는 한 쪽 PDF. 작업자가 읽는 크기(3MB)를 붙임 파일로 넘긴다 */
async function scan(file: string) {
  const png = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="400"><rect width="1200" height="400" fill="#fff"/><text x="80" y="220" font-size="64" font-family="Apple SD Gothic Neo">${LINE}</text></svg>`)).png().toBuffer();
  const doc = await PDFDocument.create();
  doc.addPage([600, 200]).drawImage(await doc.embedPng(png), { x: 0, y: 0, width: 600, height: 200 });
  await doc.attach(randomBytes(3.2 * 1024 * 1024), 'a.bin', { mimeType: 'application/octet-stream' });
  writeFileSync(file, await doc.save());
}

it.skipIf(process.platform !== 'darwin' || !existsSync(BUNDLE))('엔진을 켜고 큰 스캔 PDF 를 먼저 읽어도 통계 저장소가 생기지 않는다', { timeout: 120_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), 'ort-statistics-')), file = join(home, 'scan.pdf');
  try {
    await scan(file);
    const engine = spawn('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)(deny network-outbound (remote ip))', process.execPath, BUNDLE], {
      env: { PATH: process.env.PATH, HOME: home, TMPDIR: home, KORDOC_AI_DATA_DIR: join(home, 'data') }, stdio: ['pipe', 'pipe', 'ignore'],
    });
    const ended = new Promise((done) => { engine.once('close', done); });
    let out = '';
    const answer = new Promise<{ result?: { content: string }; error?: unknown }>((done) => {
      engine.stdout.on('data', (d) => {
        out += d;
        const line = out.split('\n').slice(0, -1).find((l) => l.includes('"id":7'));
        if (line) done(JSON.parse(line));
      });
      engine.once('close', () => done({ error: '답하기 전에 끝남' }));
    });
    engine.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'convert', params: { path: file, ocr: 'force', save: false, images: false } })}\n`);
    expect((await answer).result?.content.replace(/\s/g, '')).toContain(LINE.replace(/\s/g, ''));
    engine.stdin.end();
    await ended;
    expect(existsSync(join(home, 'Library', 'Application Support', 'Microsoft'))).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
