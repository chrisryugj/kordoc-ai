/** 97차 k31: NSIS 설치 훅(PREINSTALL)이 켜져 있는 앱을 닫기 전에 엔진부터 껐다.
 *  Tauri NSIS 템플릿의 설치 구역은 `NSIS_HOOK_PREINSTALL` → `CheckIfAppIsRunning`(켜진 앱 닫기) → 파일 복사 차례다.
 *  앱은 창을 닫아도 알림 영역에 남으므로 새 판 설치 파일을 돌릴 때 대개 켜져 있고, 엔진이 죽으면 화면이 3초 안에 다시 켠다
 *  (src/lib/engine-restarts.ts: 첫 다시 켜기는 바로). 그래서 훅이 끈 엔진이 앱을 닫기 전에 되살아나, 앱이 닫힌 직후 파일 복사가
 *  잠긴 `node\node.exe` 를 만났다("Error opening file for writing"). 제거 훅(PREUNINSTALL)은 앞 회차에 앱 닫기를 먼저 하게 고쳤다:
 *  옛 판을 지우지 않고 덮는 설치(같은 판 다시 설치·"제거하지 않음"·조용한 설치)는 제거 훅을 거치지 않아 설치 훅 차례가 그대로 드러난다.
 *  Windows 없이 훅 글의 차례를 읽어 흉내 낸다 (review64-installer-menu 꼴). 실제 Windows 동작은 확인 못 함 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const nsh = readFileSync(join(__dirname, '..', '..', 'src-tauri', 'windows', 'hooks.nsh'), 'utf8').replace(/\r\n/g, '\n');

/** hooks.nsh 의 매크로 몸 (주석 줄은 뗀다) */
function body(name: string): string[] {
  for (const m of nsh.matchAll(/!macro (\S+)([\s\S]*?)!macroend/g)) {
    if (m[1] === name) return m[2].split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith(';'));
  }
  throw new Error(`${name} 없음`);
}
/** !insertmacro 를 이 파일의 매크로 몸으로 편다 (템플릿 매크로는 둔다) */
function expand(lines: string[]): string[] {
  return lines.flatMap((l) => {
    const m = /^!insertmacro (\S+)/.exec(l);
    return m && nsh.includes(`!macro ${m[1]}`) ? expand(body(m[1])) : [l];
  });
}

/** 훅 → 템플릿의 앱 닫기 → 파일 복사를 차례로 돌린 뒤, 복사를 시작할 때 이 설치의 엔진(node.exe)이 살아 있는가.
 *  앱이 켜져 있는 동안 엔진이 죽으면 앱이 다시 켠다. 앱이 닫히면 엔진은 주인을 잃어 곧 끝나지만 그 전에 복사가 시작된다:
 *  엔진을 확실히 끄는 것은 앱이 닫힌 뒤의 엔진 끄기뿐이다 */
function engineAliveAtCopy(hook: string): boolean {
  let app = true;
  let engine = true;
  let stoppedAfterAppClosed = false;
  const steps = [...expand(body(hook)), '!insertmacro CheckIfAppIsRunning "$INSTDIR\\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"'];
  for (const line of steps) {
    if (line.startsWith('!insertmacro CheckIfAppIsRunning')) {
      app = false;
    } else if (line.includes('powershell.exe') && line.includes('-EncodedCommand')) {
      engine = app; // 앱이 켜져 있으면 곧 다시 켠다
      if (!app) stoppedAfterAppClosed = true;
    }
  }
  return engine && !stoppedAfterAppClosed;
}

describe('97차 k31: 설치·제거 훅은 앱을 닫은 뒤에 엔진을 끈다', () => {
  it('설치 훅: 앱 닫기가 엔진 끄기보다 먼저다', () => {
    const lines = expand(body('NSIS_HOOK_PREINSTALL'));
    const close = lines.findIndex((l) => l.startsWith('!insertmacro CheckIfAppIsRunning'));
    const stop = lines.findIndex((l) => l.includes('-EncodedCommand'));
    expect(stop).toBeGreaterThan(-1);
    expect(close, '설치 훅에 앱 닫기가 없다').toBeGreaterThan(-1);
    expect(close).toBeLessThan(stop);
    // 템플릿 매크로를 템플릿과 같은 인자로 부른다
    expect(lines[close]).toBe('!insertmacro CheckIfAppIsRunning "$INSTDIR\\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"');
    expect(engineAliveAtCopy('NSIS_HOOK_PREINSTALL')).toBe(false);
  });

  it('제거 훅도 같은 차례다 (앞 회차 고침 그대로)', () => {
    const lines = expand(body('NSIS_HOOK_PREUNINSTALL'));
    expect(lines.findIndex((l) => l.startsWith('!insertmacro CheckIfAppIsRunning'))).toBeLessThan(lines.findIndex((l) => l.includes('-EncodedCommand')));
    expect(engineAliveAtCopy('NSIS_HOOK_PREUNINSTALL')).toBe(false);
  });

  it('대조: 엔진부터 끄는 차례면 복사할 때 엔진이 살아 있다', () => {
    // 흉내가 옛 차례를 잡는지: 엔진 끄기만 있는 훅
    expect(body('KORDOC_STOP_ENGINES').some((l) => l.includes('-EncodedCommand'))).toBe(true);
    expect(engineAliveAtCopy('KORDOC_STOP_ENGINES')).toBe(true);
  });
});
