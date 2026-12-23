/**
 * 97차 k27: 글을 글자 수로 자르는 자리.
 * 5회차는 두 칸짜리 글자(서로게이트 짝)의 가운데만 피했고, 자리 넷(받은 공문 제목·기관 문서 제목·나누기 조각·영수증 적요)과
 * 엑셀 합치기의 같은 이름 시트에 번호를 붙이는 자리는 그대로 잘랐다.
 * 풀어 쓴 한글 자모(맥 파일 이름의 NFD), 결합 문자가 붙은 글자, 이어 붙인 그림 문자의 가운데도 같은 자리에서 본다
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { headOf, outOfPair } from '../studio-plugin/whole-cut.mjs';
import { safeFileName } from '../src/core/output/index.js';
import { buildXlsx } from '../src/core/excel/xlsx.js';
import { concatXlsx } from '../src/core/merge/concat-xlsx.js';
import { extractInbox } from '../src/core/inbox/extract.js';

const WIDE = '\u{20000}';
const whole = (s: string) => (s as string & { isWellFormed(): boolean }).isWellFormed();
const dir = mkdtempSync(join(tmpdir(), 'kordoc-cut-cluster-'));

beforeAll(() => { process.env.KORDOC_AI_DATA_DIR = join(dir, 'data'); });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('자를 자리가 글자 하나의 가운데면 그 글자 바깥으로', () => {
  it('풀어 쓴 한글 자모(NFD): 낱자만 남기지 않는다', () => {
    const nfd = '보고서'.normalize('NFD'); // ᄇ+ᅩ, ᄀ+ᅩ, ᄉ+ᅥ
    expect(nfd.length).toBe(6);
    expect(outOfPair(nfd, 3, -1)).toBe(2);
    expect(outOfPair(nfd, 3, 1)).toBe(4);
    expect(outOfPair(nfd, 4, -1)).toBe(4);
    expect(headOf(nfd, 3).normalize('NFC')).toBe('보');
  });

  it('결합 문자가 붙은 글자·이어 붙인 그림 문자·국기', () => {
    expect(headOf('abc1\uFE0F\u20E3def', 4)).toBe('abc'); // 가림 표시 "1️⃣" 의 숫자만 남지 않는다
    expect(headOf('cafe\u0301 au lait', 4)).toBe('caf'); // e + 결합 악센트
    const family = '가\u{1F468}\u200D\u{1F469}\u200D\u{1F467}나';
    for (let at = 2; at < family.length - 1; at++) expect(headOf(family, at), `at ${at}`).toBe('가');
    expect(headOf('\u{1F1F0}\u{1F1F7}\u{1F1F0}\u{1F1F7}', 6)).toBe('\u{1F1F0}\u{1F1F7}');
  });

  it('두 칸짜리 글자는 그대로 피하고, 걸치지 않으면 그대로 자른다', () => {
    expect(headOf(`가${WIDE}나`, 2)).toBe('가');
    expect(headOf(`가${WIDE}나`, 3)).toBe(`가${WIDE}`);
    expect(headOf('가나다라', 2)).toBe('가나');
    expect(headOf('가나', 5)).toBe('가나');
  });

  it('결합 문자를 수십 개 쌓은 글은 글자 하나로 보지 않는다 (자를 자리가 글 맨 앞까지 밀리지 않게)', () => {
    const pile = `a${'\u0301'.repeat(50)}b`;
    expect(outOfPair(pile, 20, -1)).toBe(20);
  });
});

describe('글자 수로 자르는 이름·제목', () => {
  it('파일 이름 80자: 맥에서 온 풀어 쓴 이름의 음절 가운데에서 자르지 않는다', () => {
    // 음절마다 3자(초·중·종성): 80자째가 27번째 음절의 가운데
    const name = safeFileName('한'.repeat(40).normalize('NFD'));
    expect(name.normalize('NFC')).toBe('한'.repeat(26));
  });

  it('받은 공문 제목 120자: 걸친 확장 한자는 통째로 뺀다', () => {
    const r = extractInbox(`가온시\n\n수신 수신자 참조\n\n제목 ${'가'.repeat(119)}${WIDE}끝\n\n1. 관련 근거\n`);
    expect(r.title).toBe('가'.repeat(119));
  });

  it('엑셀 합치기: 같은 이름 시트에 번호를 붙일 때 걸친 확장 한자를 반으로 자르지 않는다', async () => {
    // 파일 이름이 시트 이름이 된다(파일마다 시트 하나). 28자 이름 + " (2)" 는 27자에서 잘려 확장 한자의 가운데다
    const stem = `${'나'.repeat(26)}${WIDE}`;
    const files = ['a', 'b'].map((d, i) => {
      mkdirSync(join(dir, d), { recursive: true });
      const p = join(dir, d, `${stem}.xlsx`);
      return buildXlsx([{ name: 'Sheet1', rows: [[`값${i}`]] }]).then((bytes) => { writeFileSync(p, bytes); return p; });
    });
    const out = join(dir, '합침.xlsx');
    await concatXlsx({ files: await Promise.all(files), output_path: out, mode: 'native' }, new AbortController().signal);
    const zip = await JSZip.loadAsync(readFileSync(out));
    const book = await zip.file('xl/workbook.xml')!.async('nodebuffer');
    // 반쪽 글자는 JSZip 이 UTF-8 이 아닌 세 바이트(ED A0 80~)로 쓴다: 엑셀이 통합 문서를 손상으로 본다
    expect(book.toString('utf8')).not.toContain('\uFFFD');
    const names = [...book.toString('utf8').matchAll(/<sheet name="([^"]*)"/g)].map((m) => m[1]);
    expect(names).toEqual([stem, `${'나'.repeat(26)} (2)`]);
    expect(names.every(whole)).toBe(true);
  }, 30_000);
});
