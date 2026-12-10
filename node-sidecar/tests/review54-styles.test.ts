/** 54차 리뷰 남은 것: 저장한 서식 목록(styles/index.json)이 깨지거나(쓰다 끊김·0바이트) 없어지면 보기는 말없이 빈 목록,
 *  다음 저장이 새 목록을 만들어 저장해 둔 서식이 모두 사라졌다 (서식 JSON 은 목록 안에만 있었다)
 *  → 서식마다 같은 줄을 styles/<id>.json 에도 남기고, 목록이 깨지거나 없으면 그것으로 다시 세운다. 예전 판이 저장한 서식에도 기록을 남긴다 */

import { describe, it, expect } from 'vitest';
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setupEnv } from './doc-helpers.js';
import { styleDelete, styleList, styleSave } from '../src/core/style/index.js';

const format = {
  version: 1, margins: { top: 15, bottom: 15, left: 20, right: 20 }, body: { font: '', pt: 15, line_spacing: 160 },
  numbering: { markers: [] }, levels: [], title: { kind: 'none' }, paper: { size: 'A4' },
};
const names = async () => (await styleList()).styles.map((s) => s.name).sort();

describe('저장한 서식 목록이 깨지거나 없어져도 서식이 사라지지 않는다', () => {
  it('쓰다 끊긴 목록: 보기·다음 저장 뒤에도 앞서 저장한 서식이 그대로, 깨진 파일은 옆에 남는다', async () => {
    const env = setupEnv();
    const styles = join(env.data, 'styles');
    const a = await styleSave({ name: '가온시 보고서', format });
    await styleSave({ name: '가온시 기안문', format });
    expect(readdirSync(styles).filter((f) => /^[0-9a-f]{8}\.json$/.test(f))).toHaveLength(2);
    const index = join(styles, 'index.json');
    writeFileSync(index, readFileSync(index, 'utf-8').slice(0, 70));
    expect(await names()).toEqual(['가온시 기안문', '가온시 보고서']);
    expect(readdirSync(styles).some((f) => f.startsWith('index.json.broken-'))).toBe(true);
    await styleSave({ name: '가온시 보도자료', format });
    expect(await names()).toEqual(['가온시 기안문', '가온시 보고서', '가온시 보도자료']);
    // 지우면 기록도 지운다 (다시 세울 때 되살아나지 않게)
    expect(await styleDelete(a.id)).toBe(true);
    expect(existsSync(join(styles, `${a.id}.json`))).toBe(false);
    unlinkSync(index);
    expect(await names()).toEqual(['가온시 기안문', '가온시 보도자료']);
  });

  it('0바이트 목록(정전)도 기록으로 다시 세운다. 같은 이름으로 다시 저장하면 앞 기록은 지운다', async () => {
    const env = setupEnv();
    const styles = join(env.data, 'styles');
    const first = await styleSave({ name: '가온시 계획서', format });
    const second = await styleSave({ name: '가온시 계획서', format });
    expect(existsSync(join(styles, `${first.id}.json`))).toBe(false);
    writeFileSync(join(styles, 'index.json'), '');
    const list = (await styleList()).styles;
    expect(list.map((s) => s.id)).toEqual([second.id]);
    expect(list[0].format).toEqual(format);
  });

  it('예전 판이 저장한 서식(기록 없음)도 목록을 한 번 읽으면 기록이 생겨, 그 뒤 목록이 깨져도 남는다', async () => {
    const env = setupEnv();
    const styles = join(env.data, 'styles');
    mkdirSync(styles, { recursive: true });
    const old = { id: 'abcd1234', name: '예전 서식', summary: '', created_at: '2026-10-01T00:00:00.000Z', format };
    writeFileSync(join(styles, 'index.json'), JSON.stringify({ version: 1, styles: [old] }));
    expect(await names()).toEqual(['예전 서식']);
    expect(JSON.parse(readFileSync(join(styles, 'abcd1234.json'), 'utf-8'))).toEqual(old);
    writeFileSync(join(styles, 'index.json'), '{"version":1,"styles":[{"id":"abcd');
    expect(await names()).toEqual(['예전 서식']);
  });
});
