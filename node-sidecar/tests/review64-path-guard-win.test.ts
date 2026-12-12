/** 64차 리뷰 W5: Windows 확장 길이 경로(\\?\C:\…, 긴 경로를 여는 프로그램·끌어 놓기가 넘긴다)를 네트워크 경로(UNC)로 보고 거절했다.
 *  \\?\C:\ 는 이 PC 의 경로로(시스템 폴더 검사도 그대로), \\?\UNC\ 는 네트워크 경로로 본다. 경로 다루기를 Windows 것으로 바꿔 본다 */

import { describe, it, expect, vi } from 'vitest';

vi.mock('node:path', async () => {
  const p = await vi.importActual<typeof import('node:path')>('node:path');
  return { ...p.win32, win32: p.win32, posix: p.posix, default: p.win32 };
});

const { validatePath } = await import('../src/infra/pathGuard.js');

describe('W5: Windows 확장 길이 경로', () => {
  it('\\\\?\\C:\\ 는 이 PC 의 경로로 받는다', () => {
    expect(validatePath('\\\\?\\C:\\Users\\kim\\문서\\보고.hwpx')).toBe('C:\\Users\\kim\\문서\\보고.hwpx');
    expect(validatePath('\\\\?\\d:\\긴 폴더\\a.pdf')).toBe('d:\\긴 폴더\\a.pdf');
    expect(validatePath('//?/C:/Users/kim/a.hwp')).toBe('C:\\Users\\kim\\a.hwp');
  });

  it('\\\\?\\C:\\Windows 는 시스템 폴더로 막고, \\\\?\\UNC\\ 와 그 밖의 장치 경로는 막는다', () => {
    expect(() => validatePath('\\\\?\\C:\\Windows\\System32\\a.dll')).toThrow(/시스템 폴더/);
    for (const p of ['\\\\?\\UNC\\host\\share\\a.hwpx', '\\\\?\\unc\\host\\share\\a.hwpx', '\\\\host\\share\\a.hwpx', '\\\\.\\C:\\a.hwpx', '\\\\?\\Volume{1234}\\a.hwpx']) {
      expect(() => validatePath(p), p).toThrow(/UNC/);
    }
  });

  it('보통 Windows 경로는 그대로', () => {
    expect(validatePath('C:\\Users\\kim\\a.hwpx')).toBe('C:\\Users\\kim\\a.hwpx');
  });
});
