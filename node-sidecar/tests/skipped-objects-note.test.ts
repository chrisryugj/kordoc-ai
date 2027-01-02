/** 글에 넣지 않은 차트·개체 알림(kordoc 4.26.45~)을 화면 문장으로 바꾼다.
 *  kordoc 문장은 "charts 옵션(--charts)을 켜면 …" 처럼 명령 옵션으로 안내하는데 앱에는 그 옵션이 없다 */

import { describe, it, expect } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx } from 'kordoc';
import { muteNotifications } from '../src/infra/progress.js';
import { convert, parseWarnings } from '../src/core/converter/index.js';
import { tempDir } from './tmp-dirs.js';

const dir = tempDir('kordoc-skipped-');
process.env.KORDOC_AI_DATA_DIR = join(dir, 'appdata');
mkdirSync(join(dir, 'appdata'), { recursive: true });
muteNotifications();

const shown = (code: string, message: string) => parseWarnings({ success: true, markdown: '', blocks: [], warnings: [{ code, message }] } as never);

describe('글에 넣지 않은 차트와 개체', () => {
  it('명령 옵션 대신 원본을 확인하라고 적는다', () => {
    expect(shown('SKIPPED_CHART', '문서에 든 차트 3개의 값은 결과에 없습니다. charts 옵션(--charts)을 켜면 표나 목록으로 냅니다'))
      .toEqual(['문서에 든 차트 3개의 값은 글로 옮기지 않았습니다. 필요한 값은 원본에서 확인하세요.']);
    expect(shown('SKIPPED_CHART', '문서에 든 차트 1개, SmartArt 2개, 엑셀 개체 1개의 값을 읽지 못했습니다. 원본에서 확인하세요'))
      .toEqual(['문서에 든 차트 1개, SmartArt 2개, 엑셀 개체 1개의 값은 글로 옮기지 않았습니다. 필요한 값은 원본에서 확인하세요.']);
    expect(shown('SKIPPED_OLE', 'OLE 개체 2개의 내용은 읽지 않았습니다(옛 한글 차트, 다른 프로그램의 그림·수식·표). 원본에서 확인하세요'))
      .toEqual(['다른 프로그램으로 만들어 넣은 개체 2개(그림·수식·표 등)는 글로 옮기지 못했습니다. 원본에서 확인하세요.']);
  });

  it('차트가 든 한글 문서를 글로 바꾸면 알린다', async () => {
    const path = join(dir, '차트.hwpx');
    writeFileSync(path, Buffer.from(await markdownToHwpx('# 차트 보고\n\n```chart\ntype: column\ncat: 가, 나\n건수: 1, 2\n```\n')));
    const r = await convert({ path, save: false });
    expect(r.warnings).toEqual(['문서에 든 차트 1개의 값은 글로 옮기지 않았습니다. 필요한 값은 원본에서 확인하세요.']);
  });
});
