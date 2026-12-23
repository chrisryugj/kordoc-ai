/** 97차 k30: "쪽을 그림으로 저장"의 `<이름>_그림` 폴더는 빈 이름을 고른 뒤(uniquePath) 따로 만들었다(mkdir recursive: 있어도 성공).
 *  그 틈에 다른 엔진(앱 엔진과 MCP 엔진, 본창과 카드 창)이 같은 이름을 만들면 두 작업이 한 폴더에 같은 이름의 그림을 쓰고,
 *  한쪽이 멈추면 폴더째 지워 다른 쪽 그림까지 사라진다 → 만들면서 잡는다(claimDir: 있으면 "(2)") */
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { tempDir } from './tmp-dirs.js';

/** 다른 엔진 흉내: 우리 엔진이 `_그림` 폴더를 만들려는 바로 그때 같은 이름 폴더를 먼저 만들고 제 그림을 써 둔다 (한 번만) */
const other = vi.hoisted(() => ({ made: '' }));
vi.mock('node:fs', async (orig) => {
  const real = await orig<typeof import('node:fs')>();
  const mkdirSync = ((...a: Parameters<typeof real.mkdirSync>) => {
    const p = String(a[0]);
    if (!other.made && p.endsWith('_그림')) {
      other.made = p;
      real.mkdirSync(p, { recursive: true });
      real.writeFileSync(`${p}/다른 엔진의 그림.png`, 'x');
    }
    return real.mkdirSync(...a);
  }) as typeof real.mkdirSync;
  return { ...real, mkdirSync, default: { ...real, mkdirSync } };
});
vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<object>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));
process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-r97k30-img-');
const { pdfToImages } = await import('../src/core/pdf-pages/index.js');

describe('97차 k30: 쪽을 그림으로 저장의 폴더', () => {
  it('고른 이름을 다른 엔진이 먼저 만들면 그 폴더에 쓰지 않고 새 폴더를 잡는다', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([200, 200]);
    const src = join(tempDir('kordoc-r97k30-imgsrc-'), '안내문.pdf');
    writeFileSync(src, await doc.save());
    const out = tempDir('kordoc-r97k30-imgout-');
    const r = await pdfToImages({ path: src, dpi: 72, format: 'png', output_dir: out });
    expect(other.made).toBe(join(out, '안내문_그림'));
    // 종전: 다른 엔진의 폴더에 같이 썼다
    expect(r.output_dir).not.toBe(other.made);
    expect(basename(r.output_dir)).toBe('안내문_그림 (2)');
    expect(readdirSync(r.output_dir)).toEqual(['안내문_01.png']);
    // 다른 엔진의 폴더는 그대로
    expect(readdirSync(other.made)).toEqual(['다른 엔진의 그림.png']);
    expect(existsSync(r.files[0])).toBe(true);
  }, 60_000);
});
