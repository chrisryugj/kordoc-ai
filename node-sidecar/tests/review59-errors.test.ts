/** 59차 M6: 네트워크 드라이브·할당량에서 나는 파일 오류가 영어 원문과 전체 경로째 화면에 나갔다 */

import { describe, expect, it } from 'vitest';
import { toUserError } from '../src/core/errors.js';

/** 파일 이름을 뺀 글에 영어 낱말(네 글자 이상)이 있는가 */
const english = (s: string) => /[A-Za-z]{4,}/.test(s.replace(/[^\s()]+\.(hwpx?|pdf)/g, ''));
const fsErr = (code: string, syscall = 'write', path = 'Z:\\공유\\보고서.hwpx') =>
  Object.assign(new Error(`${code}: something, ${syscall} '${path}'`), { code, syscall, path, errno: -1 });
const shown = (e: unknown) => (toUserError(e) as Error).message;

describe('59차: 파일 오류는 할 일을 적은 한국어로, 파일 이름만', () => {
  it.each(['EIO', 'ETIMEDOUT', 'ECONNRESET', 'EDQUOT', 'UNKNOWN', 'EXDEV', 'ENOTSUP', 'EMFILE', 'ENFILE', 'ESTALE', 'EHOSTDOWN', 'ENXIO'])('%s', (code) => {
    const msg = shown(fsErr(code));
    expect(english(msg), msg).toBe(false);
    expect(msg).not.toContain('Z:\\공유');
    expect(msg).toContain('(보고서.hwpx)');
    expect(msg).toMatch(/세요\./);
  });

  it('할당량은 할당량이라 알린다', () => {
    expect(shown(fsErr('EDQUOT'))).toMatch(/할당량/);
  });

  it('파일 경로 없는 소켓 오류(AI·법령 서버)는 네트워크 드라이브 안내로 바꾸지 않는다', () => {
    const sock = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET', syscall: 'read' });
    expect(shown(sock)).not.toMatch(/네트워크 드라이브/);
  });

  it('파일과 상관없는 코드(엔진 표지)는 그대로', () => {
    const e = Object.assign(new Error('3쪽에 아주 큰 그림'), { code: 'PDF_PAGE_TOO_HEAVY' });
    expect(shown(e)).toBe('3쪽에 아주 큰 그림');
  });
});
