/** PDF 저장: 본문이 가리키는 그림 이름을 임시 폴더의 파일 이름으로 바꾼다 */
import { describe, it, expect } from 'vitest';
import { renderHtml } from 'kordoc';
import { linkImages } from '../src/core/export/index.js';

const names = new Map([['image_001.png', 'image_1.png'], ['image_002.wmf', 'image_2.svg']]);

describe('linkImages', () => {
  it('문단의 그림과 병합 표 칸의 그림을 함께 바꾼다 (칸의 그림은 깨진 표시로 찍혔다)', () => {
    const md = linkImages('![image](image_001.png)\n\n<table>\n<tr><td colspan="2">서명 <img src="image_002.wmf" alt="image"></td></tr>\n</table>', names);
    expect(md).toContain('![image](image_1.png)');
    expect(md).toContain('<img src="image_2.svg" alt="image">');
    // 엔진이 칸의 그림을 글자가 아니라 태그로 둔다
    expect(renderHtml(md)).toContain('<td colspan="2">서명 <img src="image_2.svg" alt="image"></td>');
  });
  it('뽑지 않은 그림과 링크는 그대로 둔다', () => {
    const md = '![사진](https://a.kr/x.png) [글](image_001.png) <img src="image_009.png" alt="image">';
    expect(linkImages(md, names)).toBe(md);
  });
});
