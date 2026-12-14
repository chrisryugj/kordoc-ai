/**
 * 65차 rust-shell-1: Rust 쪽 tauri-plugin-deep-link 만 2.6.3 으로 올라가고 npm 쪽은 2.4.8 에 남아, 릴리스의 tauri build 가
 * 화면 빌드 전에 판 불일치로 끝났다. CI 는 이 검사를 거치지 않아 통과했다.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { mismatched, tauriPairs } from '../../scripts/check-tauri-versions.mjs';

const root = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf-8');
const cargo = (v: Record<string, string>) => Object.entries(v).map(([n, ver]) => `[[package]]\nname = "${n}"\nversion = "${ver}"\n`).join('\n');
const pnpm = (v: Record<string, string>) =>
  `importers:\n\n  .:\n    dependencies:\n${Object.entries(v).map(([n, ver]) => `      '@tauri-apps/${n}':\n        specifier: ^${ver}\n        version: ${ver}\n`).join('')}`;

describe('Tauri 크레이트와 npm 패키지의 판', () => {
  it('이 저장소의 두 잠금 파일이 맞다 (어긋나면 설치 파일을 못 만든다)', () => {
    const pairs = tauriPairs(root('src-tauri/Cargo.lock'), root('pnpm-lock.yaml'));
    expect(pairs.length).toBeGreaterThan(3);
    expect(mismatched(pairs)).toEqual([]);
  });

  it('minor 가 다르면 잡고, patch 만 다르거나 짝이 없는 것은 지나간다', () => {
    const c = cargo({ tauri: '2.12.5', 'tauri-plugin-deep-link': '2.6.3', 'tauri-plugin-shell': '2.3.5', 'tauri-plugin-window-state': '2.4.1' });
    const p = pnpm({ api: '2.12.4', 'plugin-deep-link': '2.4.8', 'plugin-shell': '2.3.1', 'plugin-os': '2.9.0' });
    expect(tauriPairs(c, p)).toHaveLength(3);
    expect(mismatched(tauriPairs(c, p)).map((x) => x.crate)).toEqual(['tauri-plugin-deep-link']);
    // Windows 체크아웃은 CRLF
    expect(mismatched(tauriPairs(c.replace(/\n/g, '\r\n'), p.replace(/\n/g, '\r\n')))).toHaveLength(1);
  });

  it('잠금 파일 형식이 바뀌어 하나도 못 읽으면 통과로 치지 않는다', () => {
    expect(() => tauriPairs('', '')).toThrow('tauri 판을 찾지 못했다');
  });
});
