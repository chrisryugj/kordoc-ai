/** 46차 리뷰 시험 공용: 앱 데이터·출력 폴더를 임시 폴더로 (설정 출력 폴더도 그 안: 실제 문서 폴더에 쓰지 않게) */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reload } from '../src/infra/config.js';

export const RECEIPTS = join(__dirname, 'fixtures', 'receipts');

export function scratchEnv(tag: string) {
  const base = mkdtempSync(join(tmpdir(), `kordoc-r46-${tag}-`));
  const out = join(base, 'out');
  const data = join(base, 'appdata');
  const work = join(base, 'src');
  for (const d of [out, data, work]) mkdirSync(d, { recursive: true });
  writeFileSync(join(data, 'settings.json'), JSON.stringify({ convert: { output_dir: out, ocr: 'off' }, org: { name: '가온시', dept: '총무과', person: '김가온' } }));
  process.env.KORDOC_AI_DATA_DIR = data;
  reload();
  return { base, out, data, work };
}
