/** 64차 리뷰 W4: 설치·제거 전 엔진 끄기가 설치 폴더 "아래" 모든 node.exe 를 껐다. 설치 폴더를 공용 폴더(C:\Program Files 바로 아래·
 *  바탕화면)로 고르면 그 아래 다른 프로그램의 node.exe(예: C:\Program Files\nodejs\node.exe)까지 꺼졌다.
 *  → 이 설치의 동봉 node.exe 경로(<설치 폴더>\node\node.exe)와 정확히 같은 것만 끈다 (NSIS·MSI 둘 다).
 *  Windows 없이 스크립트 글을 그대로 읽어 거르는 식을 흉내 낸다 (review55-installer 꼴) */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const WIN = join(__dirname, '..', '..', 'src-tauri', 'windows');
const nsh = readFileSync(join(WIN, 'hooks.nsh'), 'utf8').replace(/\r\n/g, '\n');
const wxs = readFileSync(join(WIN, 'fragments', 'kordoc-hooks.wxs'), 'utf8');

/** NSIS 엔진 끄기 스크립트 (base64 UTF-16LE) */
const nsisStop = () => {
  const m = /!macro KORDOC_STOP_ENGINES[\s\S]*?-EncodedCommand ([A-Za-z0-9+/=]+)'/.exec(nsh);
  return Buffer.from(m![1], 'base64').toString('utf16le');
};
/** MSI 엔진 끄기 스크립트 (속성 값, $d 는 앞 KordocDirScript 가 채운다) */
const msiStop = () => /<Property Id="KordocStopScript" Value="([^"]*)"/.exec(wxs)![1].replace(/&quot;/g, '"').replace(/&amp;/g, '&');

/** 스크립트가 끄는 node.exe: $d 를 만드는 식과 Where-Object 거름 식을 아는 꼴로 풀어 돌린다 (모르는 꼴이면 실패) */
function stopped(script: string, dir: string, running: string[]): string[] {
  let d = dir;
  // $d 다듬기 (TrimEnd('\') 뒤에 붙이는 글)
  const trim = /\$d=\$d\.TrimEnd\('\\'\)\+'([^']*)';/.exec(script);
  if (trim) d = d.replace(/\\+$/, '') + trim[1];
  const filter = /Get-Process node -EA 0\|\?\{([^}]*)\}\|Stop-Process -Force -EA 0/.exec(script);
  if (!filter) throw new Error(`엔진 끄기 식을 못 찾음: ${script}`);
  const f = filter[1];
  // PowerShell -eq 는 대소문자를 가리지 않는다. StartsWith($d,5) 의 5 는 OrdinalIgnoreCase
  if (f === '$_.Path -and $_.Path.StartsWith($d,5)') return running.filter((p) => p.toLowerCase().startsWith(d.toLowerCase()));
  if (f === '$_.Path -eq $d') return running.filter((p) => p.toLowerCase() === d.toLowerCase());
  throw new Error(`모르는 거름 식: ${f}`);
}

const PUBLIC = 'C:\\Program Files';
const RUNNING = [
  'C:\\Program Files\\node\\node.exe', // 이 설치의 동봉 엔진
  'C:\\Program Files\\nodejs\\node.exe', // 다른 프로그램 (Node.js)
  'C:\\Program Files\\Microsoft VS Code\\resources\\app\\node.exe',
  'C:\\Program Files\\node\\tools\\node.exe',
];

describe('64차 W4: 엔진 끄기는 이 설치의 동봉 node.exe 만', () => {
  for (const [name, script] of [['NSIS', nsisStop], ['MSI', msiStop]] as const) {
    it(`${name}: 공용 폴더에 깔아도 그 아래 다른 node.exe 는 끄지 않는다`, () => {
      expect(stopped(script(), PUBLIC, RUNNING)).toEqual(['C:\\Program Files\\node\\node.exe']);
    });
    it(`${name}: 보통 설치 폴더(끝 역빗금 있든 없든)·대소문자 다른 경로도 이 설치 엔진은 끈다`, () => {
      const dir = 'C:\\Users\\김가온\\AppData\\Local\\KorDoc AI';
      const own = `${dir}\\node\\node.exe`;
      expect(stopped(script(), dir, [own, `${dir}\\node.exe`])).toEqual([own]);
      expect(stopped(script(), `${dir}\\`, [own.toUpperCase()])).toEqual([own.toUpperCase()]);
    });
  }

  it('NSIS 주석의 스크립트 글과 실제 글이 같고, 명령 줄은 NSIS 글자열 상한 안', () => {
    expect(nsh).toContain(`;   ${nsisStop()}\n`);
    const line = nsh.split('\n').find((l) => l.includes('nsExec::Exec /TIMEOUT=15000') && l.includes('-EncodedCommand'))!;
    expect(line.trim().replace('$SYSDIR', 'C:\\Windows\\System32').length).toBeLessThan(1024);
  });
});
