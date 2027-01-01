/** 64차 리뷰 W3: PowerShell 이 막힌 PC 에서 제거하면 우클릭 메뉴가 남았다. NSIS 는 이 설치의 표지(KorDocExe)를 PowerShell 로
 *  만들어 못 만들면 표지 없는 키만 지웠고(이 설치가 건 메뉴는 표지가 있어 남음), MSI 는 메뉴 지우기가 PowerShell 하나뿐이었다.
 *  → NSIS 는 표지를 NSIS 안에서(CharLowerW·WideCharToMultiByte·바이트마다 16진수) 만들고, MSI 는 PowerShell 동작에 더해 이 설치의
 *  kordoc-ai.exe 를 `--shell-menu uninstall-owned` 로 부른다(표지가 이 설치 것이거나 없는 키만, Rust registry::removable_by).
 *  표지 규칙(CLAUDE.md: 메뉴 키는 KorDocExe 표지가 이 설치이거나 표지가 없을 때만)은 그대로.
 *  Windows 없이 스크립트 글을 그대로 읽어 흉내 낸다 (review55-installer 의 NSIS 흉내를 넓힌 것: 반복·문자열·System 호출) */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const WIN = join(__dirname, '..', '..', 'src-tauri', 'windows');
const nsh = readFileSync(join(WIN, 'hooks.nsh'), 'utf8').replace(/\r\n/g, '\n');
const wxs = readFileSync(join(WIN, 'fragments', 'kordoc-hooks.wxs'), 'utf8');

/** shell.rs exe_mark 와 같은 꼴: 경로(소문자) UTF-8 바이트의 16진수 */
const mark = (exe: string) => Buffer.from(exe.toLowerCase(), 'utf8').toString('hex');
const EXTS = ['.hwp', '.hwpx', '.hml', '.hwpml', '.pdf', '.docx', '.xls', '.xlsx', '.pptx', '.md', '.png', '.jpg', '.jpeg', '.webp'];
const MENU = [...EXTS.map((e) => `Software\\Classes\\SystemFileAssociations\\${e}\\shell\\KorDoc`), 'Software\\Classes\\Directory\\shell\\KorDoc', 'Software\\Classes\\Directory\\Background\\shell\\KorDoc'];

const NSIS_DIR = 'C:\\Users\\김가온\\AppData\\Local\\KorDoc AI';
const NSIS_EXE = `${NSIS_DIR}\\kordoc-ai.exe`;
const MSI_EXE = 'C:\\Program Files\\KorDoc AI\\kordoc-ai.exe';

/** hooks.nsh 의 매크로 몸 (줄 끝 ; 주석은 뗀다) */
function body(name: string): string[] {
  for (const m of nsh.matchAll(/!macro (\S+)([\s\S]*?)!macroend/g)) {
    if (m[1] === name) return m[2].split('\n').map((l) => l.replace(/\s;.*$/, '').trim()).filter((l) => l && !l.startsWith(';'));
  }
  throw new Error(`${name} 없음`);
}
/** !insertmacro 를 이 파일의 매크로 몸으로 편다 (이 파일에 없는 템플릿 매크로는 둔다) */
function expand(lines: string[]): string[] {
  return lines.flatMap((l) => {
    const m = /^!insertmacro (\S+)/.exec(l);
    return m && nsh.includes(`!macro ${m[1]}`) ? expand(body(m[1])) : [l];
  });
}

/** NSIS 흉내: 이 훅들이 쓰는 명령만. PowerShell 은 막힌 PC 처럼 늘 실패한다 */
function runNsis(lines: string[], hkcu: Map<string, Record<string, string>>, instdir = NSIS_DIR, updateMode = '0') {
  const vars: Record<string, string> = { $INSTDIR: instdir, $EXEDIR: 'C:\\Users\\김가온\\AppData\\Local\\Temp\\~nsu.tmp', $UpdateMode: updateMode };
  for (let i = 0; i <= 9; i++) vars[`$${i}`] = `keep${i}`;
  const stack: string[] = [];
  const mem = new Map<number, number[]>();
  let nextPtr = 0x10000;
  const reg = (r: string) => `$${r.slice(1)}`; // r3 → $3
  const val = (t: string) => t.replace(/^"|"$/g, '').replace(/\$\w+/g, (v) => vars[v] ?? v);
  const num = (t: string) => Number(val(t));
  const cond = (a: string, op: string, b: string) => {
    const [x, y] = [val(a), val(b)];
    if (op === '==') return x.toLowerCase() === y.toLowerCase(); // StrCmp 은 대소문자 무시
    if (op === '!=') return x.toLowerCase() !== y.toLowerCase();
    if (op === '<>') return Number(x) !== Number(y);
    if (op === '<') return Number(x) < Number(y);
    if (op === '>') return Number(x) > Number(y);
    throw new Error(`모르는 비교 ${op}`);
  };
  /** 같은 깊이의 짝 줄 (If→EndIf, While→EndWhile) */
  const close = (from: number, open: RegExp, end: string) => {
    let depth = 0;
    for (let j = from; j < lines.length; j++) {
      if (open.test(lines[j])) depth++;
      if (lines[j] === end && --depth === 0) return j;
    }
    throw new Error(`짝 없음 ${lines[from]}`);
  };
  const loops: number[] = [];
  let steps = 0;
  for (let i = 0; i < lines.length; i++) {
    if (++steps > 100_000) throw new Error('끝나지 않는 반복');
    const line = lines[i];
    let m: RegExpExecArray | null;
    if ((m = /^\$\{If\} (\S+) (==|!=|<>|<|>) (\S+)$/.exec(line))) {
      let on = cond(m[1], m[2], m[3]);
      let j = i + 1;
      for (; (m = /^\$\{(OrIf|AndIf)\} (\S+) (==|!=|<>|<|>) (\S+)$/.exec(lines[j])); j++) on = m[1] === 'OrIf' ? on || cond(m[2], m[3], m[4]) : on && cond(m[2], m[3], m[4]);
      if (!on) i = close(i, /^\$\{If\}/, '${EndIf}');
      else i = j - 1;
      continue;
    }
    if (line === '${EndIf}') continue;
    if ((m = /^\$\{While\} (\S+) (<|>|==|!=) (\S+)$/.exec(line))) {
      if (cond(m[1], m[2], m[3])) loops.push(i);
      else i = close(i, /^\$\{While\}/, '${EndWhile}');
      continue;
    }
    if (line === '${EndWhile}') { i = loops.pop()! - 1; continue; }
    if ((m = /^Push (\$\w+)$/.exec(line))) { stack.push(vars[m[1]]); continue; }
    if ((m = /^Pop (\$\w+)$/.exec(line))) { if (!stack.length) throw new Error('빈 스택에서 Pop'); vars[m[1]] = stack.pop()!; continue; }
    if ((m = /^StrCpy (\$\w+) (\S+)(?: (-?\d+))?(?: (-?\d+))?$/.exec(line))) {
      let s = val(m[2]);
      if (m[4] !== undefined) { const off = Number(m[4]); s = s.slice(off < 0 ? s.length + off : off); }
      if (m[3] !== undefined) { const n = Number(m[3]); s = n < 0 ? s.slice(0, s.length + n) : s.slice(0, n); }
      vars[m[1]] = s;
      continue;
    }
    if ((m = /^(IntOp|IntPtrOp) (\$\w+) (\S+) (\+|-|&) (\S+)$/.exec(line))) {
      const [a, b] = [num(m[3]), num(m[5])];
      vars[m[2]] = String(m[4] === '+' ? a + b : m[4] === '-' ? a - b : a & b);
      continue;
    }
    if ((m = /^IntFmt (\$\w+) "%02x" (\$\w+)$/.exec(line))) { vars[m[1]] = num(m[2]).toString(16).padStart(2, '0'); continue; }
    if ((m = /^System::Call 'user32::CharLowerW\(w (r\d)(r\d)\)'$/.exec(line))) { vars[reg(m[2])] = vars[reg(m[1])].toLowerCase(); continue; }
    if ((m = /^System::Call 'kernel32::WideCharToMultiByte\(i 65001, i 0, w (r\d), i -1, p (0|r\d), i (0|r\d), p 0, p 0\) i \.(r\d)'$/.exec(line))) {
      const bytes = [...Buffer.from(vars[reg(m[1])] + '\0', 'utf8')];
      if (m[2] !== '0') {
        const buf = mem.get(num(reg(m[2])));
        if (!buf || buf.length < bytes.length || num(reg(m[3])) < bytes.length) throw new Error('버퍼가 작다');
        bytes.forEach((b, k) => { buf[k] = b; });
      }
      vars[reg(m[4])] = String(bytes.length);
      continue;
    }
    if ((m = /^System::Alloc (\$\w+)$/.exec(line))) { const p = nextPtr; nextPtr += 0x10000; mem.set(p, new Array(num(m[1])).fill(0xcc)); stack.push(String(p)); continue; }
    if ((m = /^System::Free (\$\w+)$/.exec(line))) { if (!mem.delete(num(m[1]))) throw new Error('없는 메모리 풀기'); continue; }
    if ((m = /^System::Call '\*(\$\w+)\(&i1 \.(r\d)\)'$/.exec(line))) {
      const addr = num(m[1]);
      const base = [...mem.keys()].find((p) => addr >= p && addr < p + mem.get(p)!.length);
      if (base === undefined) throw new Error(`없는 메모리 읽기 ${addr}`);
      const b = mem.get(base)![addr - base];
      vars[reg(m[2])] = String(b > 127 ? b - 256 : b); // &i1 은 부호 있는 바이트로 읽힐 수 있다
      continue;
    }
    if (/^System::Call 'Kernel32::SetEnvironmentVariable/.test(line)) continue;
    if (/powershell/i.test(line) && /^nsExec::/.test(line)) { stack.push('powershell: 실행하지 못함'); stack.push('error'); continue; }
    if ((m = /^ReadRegStr (\$\w+) HKCU "([^"]+)" "(\w+)"$/.exec(line))) { vars[m[1]] = hkcu.get(m[2])?.[m[3]] ?? ''; continue; }
    if ((m = /^DeleteRegKey HKCU "([^"]+)"$/.exec(line))) { hkcu.delete(m[1]); continue; }
    throw new Error(`흉내 못 내는 줄: ${line}`);
  }
  expect(mem.size, '풀지 않은 메모리').toBe(0);
  return { vars, stackLeft: stack.length };
}

const post = () => expand(body('NSIS_HOOK_POSTUNINSTALL'));

describe('64차 W3: NSIS 제거는 PowerShell 없이 표지를 만들어 메뉴를 지운다', () => {
  it('진짜 제거 훅에 PowerShell 이 없다', () => {
    expect(post().some((l) => /powershell/i.test(l))).toBe(false);
  });

  it('NSIS 안에서 만든 표지가 shell.rs exe_mark 와 같다 (한글 폴더·드라이브 맨 위·대문자)', () => {
    const lines = expand(body('KORDOC_EXE_MARK'));
    for (const dir of [NSIS_DIR, 'C:\\', 'D:\\Apps\\KorDoc AI', 'C:\\Users\\ÉLÈVE\\KorDoc']) {
      const r = runNsis(lines, new Map(), dir);
      const exe = `${dir.replace(/\\$/, '')}\\kordoc-ai.exe`;
      expect(r.vars.$2, dir).toBe(mark(exe));
      // 쓴 레지스터는 돌려놓는다 ($2 만 결과)
      expect([r.vars.$3, r.vars.$4, r.vars.$5, r.vars.$6, r.vars.$7]).toEqual(['keep3', 'keep4', 'keep5', 'keep6', 'keep7']);
      expect(r.stackLeft).toBe(0);
    }
  });

  it('PowerShell 이 막혀도 이 설치가 건 메뉴와 표지 없는 옛 메뉴는 지우고, 같은 사용자의 MSI 메뉴는 남긴다', () => {
    const hkcu = new Map<string, Record<string, string>>(MENU.map((k, i) => [k, i % 3 === 0 ? {} : i % 3 === 1 ? { KorDocExe: mark(NSIS_EXE) } : { KorDocExe: mark(MSI_EXE) }]));
    hkcu.set('Software\\Classes\\kordoc', { KorDocExe: mark(MSI_EXE) });
    const r = runNsis(post(), hkcu);
    expect([...hkcu.keys()]).toEqual([...MENU.filter((_, i) => i % 3 === 2), 'Software\\Classes\\kordoc']);
    expect(r.stackLeft).toBe(0);
    expect([r.vars.$1, r.vars.$2, r.vars.$3]).toEqual(['keep1', 'keep2', 'keep3']);
  });

  it('대문자로 적힌 이 설치 경로 표지도 이 설치 것으로 본다 (표지는 소문자 경로)', () => {
    const hkcu = new Map<string, Record<string, string>>([[MENU[0], { KorDocExe: mark(NSIS_EXE.toUpperCase()) }]]);
    runNsis(post(), hkcu, NSIS_DIR.toUpperCase());
    expect(hkcu.size).toBe(0);
  });

  it('업데이트(/UPDATE)·새 판 설치가 앞서 부른 제거는 아무것도 지우지 않는다', () => {
    const hkcu = new Map<string, Record<string, string>>(MENU.map((k) => [k, {}]));
    runNsis(post(), hkcu, NSIS_DIR, '1');
    expect(hkcu.size).toBe(MENU.length);
  });

  it('hooks.nsh 는 ASCII 그대로', () => {
    expect(/^[\x09\x0a\x0d\x20-\x7e]*$/.test(nsh)).toBe(true);
  });
});

describe('64차 W3: MSI 는 PowerShell 없이도 이 설치 실행 파일로 메뉴를 지운다', () => {
  const custom = (id: string) => new RegExp(`<Custom Action="${id}" After="(\\w+)">([^<]*)</Custom>`).exec(wxs);

  it('이 설치의 kordoc-ai.exe 를 uninstall-owned 로 부르는 동작이 진짜 제거 때 PowerShell 동작 뒤·MCP 지우기 앞에 돈다', () => {
    const ca = /<CustomAction Id="KordocRemoveMenusApp"([^>]*)\/>/.exec(wxs);
    expect(ca, '동작 없음').not.toBeNull();
    expect(ca![1]).toContain('ExeCommand="&quot;[INSTALLDIR]kordoc-ai.exe&quot; --shell-menu uninstall-owned"');
    expect(ca![1]).toContain('Return="ignore"');
    expect(custom('KordocRemoveMenusApp')?.slice(1)).toEqual(['KordocRemoveMenus', 'REMOVE="ALL" AND NOT UPGRADINGPRODUCTCODE']);
    expect(custom('KordocRemoveMcp')?.[1]).toBe('KordocRemoveMenusApp');
  });

  it('앱의 uninstall-owned 는 Rust 가 표지 규칙으로 고른다 (menu.rs·registry.rs)', () => {
    const menu = readFileSync(join(WIN, '..', 'src', 'shell', 'menu.rs'), 'utf8');
    const registry = readFileSync(join(WIN, '..', 'src', 'shell', 'registry.rs'), 'utf8');
    expect(menu).toContain('Some("uninstall-owned") => platform::uninstall_owned()');
    expect(menu).toMatch(/removable_by\(&out, &mark\)/);
    expect(registry).toContain('pub(super) fn removable_by(');
  });
});
