/** 47차 리뷰 시험 공용: 앱 데이터·출력 폴더를 임시 폴더 아래로 (실제 문서 폴더·앱 데이터에 쓰지 않게) */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { reload } from '../src/infra/config.js';

export const R47 = join(tmpdir(), 'kordoc-r47');
export const SRC = join(__dirname, '..', 'src');

export function r47Env(tag: string) {
  mkdirSync(join(R47, 'runs'), { recursive: true });
  const base = mkdtempSync(join(R47, 'runs', `${tag}-`));
  const out = join(base, 'out');
  const data = join(base, 'appdata');
  const work = join(base, 'work');
  for (const d of [out, data, work]) mkdirSync(d, { recursive: true });
  writeFileSync(join(data, 'settings.json'), JSON.stringify({ convert: { output_dir: out, ocr: 'off' }, org: { name: '가온시', dept: '총무과', person: '김가온', phone: '031-000-0000' } }));
  process.env.KORDOC_AI_DATA_DIR = data;
  reload();
  return { base, out, data, work };
}
