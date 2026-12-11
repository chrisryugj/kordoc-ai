/** 55차 리뷰 중간2·낮음4·낮음5: Windows 설치·제거 스크립트 (Windows 없이 스크립트 글을 그대로 읽어 흉내 낸다. 실제 Windows 동작은 확인 못 함)
 *  중간2 NSIS 진짜 제거(POSTUNINSTALL)가 메뉴 키를 표지(KorDocExe) 없이 지워 같은 사용자의 다른 설치(MSI)가 건 메뉴까지 지웠다
 *  낮음4 MSI 사용자 지정 동작 셋이 설치 폴더를 PowerShell 작은따옴표 글('[INSTALLDIR]')에 넣어, 폴더 이름에 ' 나 ’ 가 있으면 말없이 실패했다
 *  낮음5 MSI 메뉴 지우기가 불러온 다른 사용자 하이브의 표지 없는 키(kordoc:// 키 포함)까지 지웠다 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const WIN = join(__dirname, '..', '..', 'src-tauri', 'windows');
const nsh = readFileSync(join(WIN, 'hooks.nsh'), 'utf8').replace(/\r\n/g, '\n');
const wxs = readFileSync(join(WIN, 'fragments', 'kordoc-hooks.wxs'), 'utf8');

/** shell.rs exe_mark 와 같은 꼴: 경로(소문자) UTF-8 바이트의 16진수 */
const mark = (exe: string) => Buffer.from(exe.toLowerCase(), 'utf8').toString('hex');
const EXTS = ['.hwp', '.hwpx', '.hml', '.hwpml', '.pdf', '.docx', '.xls', '.xlsx', '.pptx', '.png', '.jpg', '.jpeg', '.webp'];
const MENU = [...EXTS.map((e) => `Software\\Classes\\SystemFileAssociations\\${e}\\shell\\KorDoc`), 'Software\\Classes\\Directory\\shell\\KorDoc', 'Software\\Classes\\Directory\\Background\\shell\\KorDoc'];

const NSIS_DIR = 'C:\\Users\\김가온\\AppData\\Local\\KorDoc AI';
const NSIS_EXE = `${NSIS_DIR}\\kordoc-ai.exe`;
const MSI_EXE = 'C:\\Program Files\\KorDoc AI\\kordoc-ai.exe';

/** NSIS 표지 스크립트가 해야 하는 일 (글은 아래 시험이 그대로 맞춰 본다) */
const MARK_SCRIPT = "$ProgressPreference='SilentlyContinue';$d=$env:KD_DIR;if(!$d){exit};$d=$d.TrimEnd('\\')+'\\';[Console]::Out.Write(-join([Text.Encoding]::UTF8.GetBytes(($d+'kordoc-ai.exe').ToLowerInvariant())|%{$_.ToString('x2')}))";

/** hooks.nsh 의 매크로 몸 (줄 끝 ; 주석은 뗀다) */
function body(name: string): string[] {
  for (const m of nsh.matchAll(/!macro (\S+)([\s\S]*?)!macroend/g)) {
    if (m[1] === name) return m[2].split(/\r?\n/).map((l) => l.replace(/\s;.*$/, '').trim()).filter((l) => l && !l.startsWith(';'));
  }
  throw new Error(`${name} 없음`);
}

/** NSIS 몇 줄짜리 흉내: 이 매크로에 쓰인 명령만 (Push·Pop·ReadRegStr·DeleteRegKey·System::Call 환경 변수·nsExec::ExecToStack·LogicLib If/OrIf/AndIf/EndIf).
 *  powershell 은 띄우지 못하니 표지 스크립트 글이 MARK_SCRIPT 와 같을 때만 그 결과(KD_DIR 의 표지)를 낸다 */
function runNsis(lines: string[], hkcu: Map<string, Record<string, string>>, opts: { shellOk?: boolean } = {}): { stackLeft: number } {
  const vars: Record<string, string> = { $INSTDIR: NSIS_DIR, $EXEDIR: 'C:\\Users\\김가온\\AppData\\Local\\Temp\\~nsu.tmp', $UpdateMode: '0', $1: 'keep1', $2: 'keep2' };
  const env: Record<string, string> = {};
  const stack: string[] = [];
  const val = (t: string) => t.replace(/^"|"$/g, '').replace(/\$\w+/g, (v) => vars[v] ?? v);
  /** 열린 If 마다 [지금 참인가, 바깥이 참인가] */
  const ifs: Array<{ on: boolean; outer: boolean }> = [];
  const active = () => ifs.every((f) => f.on);
  const cond = (a: string, op: string, b: string) => {
    const [x, y] = [val(a), val(b)];
    if (op === '==') return x.toLowerCase() === y.toLowerCase(); // StrCmp 은 대소문자 무시
    if (op === '!=') return x.toLowerCase() !== y.toLowerCase();
    if (op === '<>') return Number(x) !== Number(y);
    throw new Error(`모르는 비교 ${op}`);
  };
  for (const line of lines) {
    let m: RegExpExecArray | null;
    if ((m = /^\$\{If\} (\S+) (==|!=|<>) (\S+)$/.exec(line))) { const outer = active(); ifs.push({ on: cond(m[1], m[2], m[3]), outer }); continue; }
    if ((m = /^\$\{OrIf\} (\S+) (==|!=|<>) (\S+)$/.exec(line))) { const f = ifs.at(-1)!; f.on = f.on || cond(m[1], m[2], m[3]); continue; }
    if ((m = /^\$\{AndIf\} (\S+) (==|!=|<>) (\S+)$/.exec(line))) { const f = ifs.at(-1)!; f.on = f.on && cond(m[1], m[2], m[3]); continue; }
    if (line === '${EndIf}') { ifs.pop(); continue; }
    if (!active()) continue;
    if ((m = /^Push (\$\w+)$/.exec(line))) { stack.push(vars[m[1]]); continue; }
    if ((m = /^Pop (\$\w+)$/.exec(line))) { if (!stack.length) throw new Error('빈 스택에서 Pop'); vars[m[1]] = stack.pop()!; continue; }
    if ((m = /^System::Call 'Kernel32::SetEnvironmentVariable\(t "(\w+)", t "([^"]*)"\)i'$/.exec(line))) { env[m[1]] = val(m[2]); continue; }
    if ((m = /^nsExec::ExecToStack \/TIMEOUT=\d+ '"\$SYSDIR\\WindowsPowerShell\\v1\.0\\powershell\.exe" -NoProfile -NonInteractive -EncodedCommand ([A-Za-z0-9+/=]+)'$/.exec(line))) {
      const script = Buffer.from(m[1], 'base64').toString('utf16le');
      const ok = opts.shellOk !== false && script === MARK_SCRIPT && !!env.KD_DIR;
      stack.push(ok ? mark(`${env.KD_DIR.replace(/\\+$/, '')}\\kordoc-ai.exe`) : 'powershell: 실행하지 못함');
      stack.push(ok ? '0' : 'error');
      continue;
    }
    if ((m = /^ReadRegStr (\$\w+) HKCU "([^"]+)" "(\w+)"$/.exec(line))) { vars[m[1]] = hkcu.get(m[2])?.[m[3]] ?? ''; continue; }
    if ((m = /^DeleteRegKey HKCU "([^"]+)"$/.exec(line))) { hkcu.delete(m[1]); continue; }
    if (line.startsWith('!insertmacro ')) continue;
    throw new Error(`흉내 못 내는 줄: ${line}`);
  }
  expect(ifs).toEqual([]);
  // 레지스터를 지켜 돌려준다
  expect([vars.$1, vars.$2]).toEqual(['keep1', 'keep2']);
  return { stackLeft: stack.length };
}

describe('55차 중간2: NSIS 진짜 제거는 이 설치 표지이거나 표지 없는 메뉴만 지운다', () => {
  const post = body('NSIS_HOOK_POSTUNINSTALL');

  it('표지 스크립트 글은 shell.rs exe_mark 와 같은 표지를 내고, 파일은 ASCII 그대로', () => {
    const enc = /-EncodedCommand ([A-Za-z0-9+/=]+)'/.exec(post.join('\n'))![1];
    expect(Buffer.from(enc, 'base64').toString('utf16le')).toBe(MARK_SCRIPT);
    // 주석의 스크립트 글과 실제 글이 같다
    expect(nsh).toContain(`;   ${MARK_SCRIPT}\n`);
    expect(/^[\x09\x0a\x0d\x20-\x7e]*$/.test(nsh)).toBe(true);
    // NSIS 글자열 상한(1024)
    const cmd = post.find((l) => l.startsWith('nsExec::ExecToStack'))!.replace('$SYSDIR', 'C:\\Windows\\SysWOW64');
    expect(cmd.length).toBeLessThan(1024);
  });

  it('같은 사용자의 MSI 설치가 건 메뉴(MSI 표지)는 남긴다', () => {
    const hkcu = new Map(MENU.map((k) => [k, { KorDocExe: mark(MSI_EXE) }]));
    expect(runNsis(post, hkcu).stackLeft).toBe(0);
    expect([...hkcu.keys()]).toEqual(MENU);
  });

  it('이 설치가 건 메뉴와 표지 없는 옛 메뉴는 지운다', () => {
    const hkcu = new Map<string, Record<string, string>>(MENU.map((k, i) => [k, i % 2 === 0 ? {} : { KorDocExe: mark(NSIS_EXE) }]));
    hkcu.set('Software\\Classes\\kordoc', { KorDocExe: mark(MSI_EXE) });
    runNsis(post, hkcu);
    expect([...hkcu.keys()]).toEqual(['Software\\Classes\\kordoc']);
  });

  it('섞여 있으면 이 설치·표지 없는 것만', () => {
    const hkcu = new Map<string, Record<string, string>>([[MENU[0], { KorDocExe: mark(MSI_EXE) }], [MENU[1], { KorDocExe: mark(NSIS_EXE) }], [MENU[2], {}]]);
    runNsis(post, hkcu);
    expect([...hkcu.keys()]).toEqual([MENU[0]]);
  });

  it('PowerShell 이 안 되면 표지 없는 키만 지운다 (다른 설치의 메뉴를 지우는 쪽으로 틀리지 않는다)', () => {
    const hkcu = new Map<string, Record<string, string>>([[MENU[0], { KorDocExe: mark(MSI_EXE) }], [MENU[1], { KorDocExe: mark(NSIS_EXE) }], [MENU[2], {}]]);
    runNsis(post, hkcu, { shellOk: false });
    expect([...hkcu.keys()]).toEqual([MENU[0], MENU[1]]);
  });

  it('업데이트(/UPDATE)·새 판 설치가 앞서 부른 제거는 아무것도 지우지 않는다', () => {
    const hkcu = new Map<string, Record<string, string>>(MENU.map((k) => [k, {}]));
    const upd = post.map((l) => l.replace('$UpdateMode <> 1', '1 <> 1'));
    runNsis(upd, hkcu);
    expect(hkcu.size).toBe(MENU.length);
  });
});

/** wxs 속성 값 (XML 글 풀기) */
function props(installDir: string): Record<string, string> {
  const p: Record<string, string> = { INSTALLDIR: installDir, System64Folder: 'C:\\Windows\\System32\\' };
  for (const m of wxs.matchAll(/<Property Id="(\w+)" Value="([^"]*)"/g)) p[m[1]] = m[2].replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  return p;
}
/** MSI 가 ExeCommand 를 만드는 꼴: [PROP] 을 값으로 (속성 값은 다시 풀지 않는다) */
function msiCommand(actionId: string, installDir: string): string {
  const p = props(installDir);
  const ca = new RegExp(`<CustomAction Id="${actionId}"[\\s\\S]*?ExeCommand="([^"]*)"`).exec(wxs);
  if (!ca) throw new Error(`${actionId} 없음`);
  return ca[1].replace(/&quot;/g, '"').replace(/\[(\w+)\]/g, (_, k) => p[k] ?? '');
}

/** PowerShell 글 짜임 훑기: 작은따옴표 글(' ‘ ’ ‚ ‛ 가 모두 따옴표, 두 개면 글자 하나) 밖의 괄호 짝이 맞고 글이 닫히는가 */
const SQ = new Set(["'", '\u2018', '\u2019', '\u201A', '\u201B']);
function psBalanced(script: string): string | null {
  const open: string[] = [];
  const pair: Record<string, string> = { ')': '(', '}': '{', ']': '[' };
  for (let i = 0; i < script.length; i++) {
    const ch = script[i];
    if (SQ.has(ch)) {
      for (i++; i < script.length; i++) {
        if (SQ.has(script[i])) { if (SQ.has(script[i + 1])) { i++; continue; } break; }
      }
      if (i >= script.length) return '작은따옴표 글이 닫히지 않음';
      continue;
    }
    if (ch === '"') return '큰따옴표가 들어 있음 (명령 줄 -Command "…" 이 거기서 끝난다)';
    if ('({['.includes(ch)) open.push(ch);
    if (')}]'.includes(ch) && open.pop() !== pair[ch]) return `${i}번째 ${ch} 의 짝이 안 맞음`;
  }
  return open.length ? '괄호가 닫히지 않음' : null;
}

describe('55차 낮음4: MSI 동작은 설치 폴더를 명령 글에 넣지 않는다', () => {
  const dirs = ["C:\\Program Files\\Kim's Tools\\KorDoc AI\\", 'C:\\Program Files\\Kim\u2019s Tools\\KorDoc AI\\', 'C:\\Program Files\\KorDoc AI\\'];
  for (const id of ['KordocStopEngines', 'KordocRemoveMenus', 'KordocRemoveMcp']) {
    it(`${id}: 폴더 이름이 무엇이든 명령 글이 같고, 폴더는 컴포넌트가 쓴 HKLM 값에서 읽는다`, () => {
      const cmds = dirs.map((d) => msiCommand(id, d));
      for (const [i, c] of cmds.entries()) expect(c, dirs[i]).not.toContain(dirs[i].replace(/\\$/, ''));
      expect(new Set(cmds).size).toBe(1);
      const arg = /-Command "([\s\S]*)"$/.exec(cmds[0])![1];
      expect(arg.startsWith("$d=(Get-ItemProperty -LiteralPath 'HKLM:\\Software\\KorDoc\\KorDoc AI' -Name InstallDir -EA 0).InstallDir;")).toBe(true);
      // 이전 판에서 올릴 때는 Tauri 가 쓰는 HKCU InstallDir, 둘 다 없으면 아무것도 안 한다
      expect(arg).toContain("if(!$d){$d=(Get-ItemProperty -LiteralPath 'HKCU:\\Software\\KorDoc\\KorDoc AI' -Name InstallDir -EA 0).InstallDir};if(!$d){exit};");
      expect(psBalanced(arg), arg).toBeNull();
      expect(arg).not.toContain('[INSTALLDIR]');
    });
  }

  it('컴포넌트가 그 값을 HKLM 에 쓴다 (스크립트가 읽는 키·이름과 같다)', () => {
    const comp = /<Component Id="KordocMsiHooks"[\s\S]*?<\/Component>/.exec(wxs)![0];
    expect(comp).toContain('<RegistryValue Root="HKLM" Key="Software\\KorDoc\\KorDoc AI" Name="InstallDir" Type="string" Value="[INSTALLDIR]" />');
  });

  it('대조: 예전 꼴이면 작은따옴표 폴더에서 글이 깨진다 (훑기가 잡는다)', () => {
    expect(psBalanced("$d='C:\\Kim's\\';if(!$d){exit}")).not.toBeNull();
  });
});

describe('55차 낮음5: MSI 메뉴 지우기는 다른 사용자의 표지 없는 키를 그 사용자 것으로 본다', () => {
  const script = props('C:\\Program Files\\KorDoc AI\\').KordocMenuScript;

  it('다른 사용자 하이브에서는 표지가 이 설치이거나, 표지 없이 열기 명령이 이 설치 실행 파일일 때만 지운다', () => {
    expect(script).toContain("foreach($r in @('HKCU:')+@(Get-ChildItem Registry::HKEY_USERS -EA 0|%{'Registry::'+$_.Name}))");
    expect(script).toContain("$x=($d+'kordoc-ai.exe').ToLowerInvariant();$m=-join((New-Object Text.UTF8Encoding).GetBytes($x)|%{$_.ToString('x2')})");
    expect(script).toContain("$c=@(Get-ChildItem -LiteralPath $p -Recurse -EA 0|?{$_.PSChildName -eq 'command'}|%{''+$_.GetValue('')})-join'|'");
    expect(script).toContain("if($v -eq $m -or (!$v -and ($r -eq 'HKCU:' -or $c.ToLowerInvariant().Contains($x)))){Remove-Item -LiteralPath $p -Recurse -Force -EA 0}");
    // 예전 규칙(표지 없으면 어느 하이브든 지움)은 없다
    expect(script).not.toMatch(/if\(!\$v -or \$v -eq \$m\)\{Remove-Item/);
    expect(psBalanced(script)).toBeNull();
    expect(script).not.toMatch(/[[\]]/); // MSI 가 [이름] 을 속성으로 풀 수 있어 대괄호를 쓰지 않는다
  });

  it('규칙 흉내: 하이브·표지·열기 명령별로 지우는가', () => {
    const x = 'c:\\program files\\kordoc ai\\kordoc-ai.exe';
    const m = mark(x);
    /** 스크립트 if 식을 그대로 옮긴 것 (위 시험이 글을 맞춰 본다) */
    const del = (r: string, v: string | undefined, commands: string[]) => v === m || (!v && (r === 'HKCU:' || commands.join('|').toLowerCase().includes(x)));
    const other = 'Registry::HKEY_USERS\\S-1-5-21-1-2-3-1001';
    expect(del('HKCU:', undefined, [])).toBe(true); // 지금 사용자의 옛 메뉴
    expect(del(other, m, [])).toBe(true); // 다른 사용자의 이 설치 메뉴
    expect(del(other, undefined, ['"C:\\Program Files\\KorDoc AI\\kordoc-ai.exe" "%1"'])).toBe(true); // 이 설치를 여는 옛 kordoc:// 키
    expect(del(other, undefined, ['"C:\\Users\\박하늘\\AppData\\Local\\KorDoc AI\\kordoc-ai.exe" "%1"'])).toBe(false); // 그 사용자의 NSIS 설치
    expect(del(other, mark('C:\\Users\\박하늘\\AppData\\Local\\KorDoc AI\\kordoc-ai.exe'), [])).toBe(false);
    expect(del('HKCU:', mark('C:\\Users\\박하늘\\AppData\\Local\\KorDoc AI\\kordoc-ai.exe'), [])).toBe(false);
  });
});
