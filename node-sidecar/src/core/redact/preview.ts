/** 미리보기 손질 — 본문만 고친 사본의 첫 쪽 글(PrvText)·첫 쪽 그림(PrvImage)에 남은 글을 마저 가린다
 *
 * 한글 문서는 첫 쪽 글과 그림을 본문과 따로 품는다. 본문만 고치면 탐색기 미리보기·검색 색인에 가린 글이 그대로 남는다.
 */

import { readFile, writeFile } from 'node:fs/promises';
import * as CFB from 'cfb';
import JSZip from 'jszip';
import { freeUnusedSectors } from '../hwp-save/hwp5.js';

export async function blankPng(): Promise<Buffer> {
  const sharp = (await import('sharp')).default;
  return sharp({ create: { width: 1, height: 1, channels: 3, background: '#ffffff' } }).png().toBuffer();
}

const isPng = (b: Uint8Array) => b.length > 4 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;

/** pairs: [원문, 가린 글]. blankImage 면 첫 쪽 그림도 흰 그림으로 바꾼다(엔진이 사본을 만들지 않아 그림이 그대로일 때).
 *  돌려주는 값: 첫 쪽 그림을 바꾸지 못했는가 (PNG 가 아닌 그림) */
export async function sealPreview(path: string, format: 'hwp' | 'hwpx', pairs: ReadonlyArray<readonly [string, string]>, blankImage: boolean): Promise<{ imageLeft: boolean }> {
  const swap = (s: string) => pairs.reduce((t, [orig, masked]) => t.split(orig).join(masked), s);
  const buf = await readFile(path);
  let changed = false;
  let imageLeft = false;

  if (format === 'hwpx') {
    const zip = await JSZip.loadAsync(buf);
    for (const txt of zip.file(/^Preview\/PrvText\.txt$/i)) {
      const before = await txt.async('string');
      const after = swap(before);
      if (after !== before) { zip.file(txt.name, after); changed = true; }
    }
    // 본문 패치가 닿지 않는 문서 정보(content.hpf 제목·키워드)·메모·머리말의 같은 글도 가린다 (XML 글자 꼴로 바꿔 견준다).
    // 남겨 두면 본문만 가린 채 "남은 곳 없음"으로 나갔다
    const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const swapXml = (s: string) => pairs.reduce((t, [orig, masked]) => t.split(xml(orig)).join(xml(masked)), s);
    for (const part of zip.file(/\.(xml|hpf)$/i)) {
      const before = await part.async('string');
      const after = swapXml(before);
      if (after !== before) { zip.file(part.name, after); changed = true; }
    }
    if (blankImage) {
      for (const img of zip.file(/^Preview\/PrvImage\./i)) {
        if (!isPng(await img.async('uint8array'))) { imageLeft = true; continue; }
        zip.file(img.name, await blankPng(), { compression: 'STORE' });
        changed = true;
      }
    }
    if (changed) {
      // HWPX 규칙: mimetype 은 맨 앞·압축 없음
      const mimetype = await zip.file('mimetype')?.async('uint8array');
      if (mimetype) zip.file('mimetype', mimetype, { compression: 'STORE' });
      await writeFile(path, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } }));
    }
    return { imageLeft };
  }

  const cfb = CFB.read(buf, { type: 'buffer' });
  const put = (entry: CFB.CFB$Entry, data: Buffer) => { entry.content = data; entry.size = data.length; changed = true; };
  const txt = CFB.find(cfb, '/PrvText');
  if (txt?.content) {
    const before = Buffer.from(txt.content as Uint8Array).toString('utf16le');
    const after = swap(before);
    if (after !== before) put(txt, Buffer.from(after, 'utf16le'));
  }
  const img = blankImage ? CFB.find(cfb, '/PrvImage') : null;
  if (img?.content) {
    if (isPng(img.content as Uint8Array)) put(img, await blankPng());
    else imageLeft = true;
  }
  if (changed) await writeFile(path, freeUnusedSectors(Buffer.from(CFB.write(cfb, { type: 'buffer' }) as Buffer)));
  return { imageLeft };
}

/** 가린 HWPX 사본의 모든 글(본문·머리말·메모 XML, 문서 정보 content.hpf 의 값, 첫 쪽 글)을 다시 훑어 아직 남은 개인정보 모양의 수.
 *  엔진은 표 칸에 나눠 적은 번호(| 900101 | - | 1234567 |)를 칸마다 보아 못 가리고, 앱 주소 규칙은 본문만 고친다:
 *  여기서 세지 않으면 남은 곳이 있어도 "남은 곳이 없습니다"로 나갔다. 같은 글은 한 번만 센다 */
export async function leftInHwpx(path: string, find: (text: string) => string[]): Promise<number> {
  const zip = await JSZip.loadAsync(await readFile(path));
  const left = new Set<string>();
  const unxml = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  for (const part of zip.file(/\.(xml|hpf|txt)$/i)) {
    const raw = await part.async('string');
    // 칸·문단 경계는 빈칸으로 (칸에 나눠 적은 번호가 한 줄로 이어져 보이게), 문서 정보는 content·value 값까지
    const values = [...raw.matchAll(/\b(?:content|value)="([^"]*)"/g)].map((m) => m[1]);
    const text = unxml(`${raw.replace(/<[^>]+>/g, ' ')} ${values.join(' ')}`).replace(/\s+/g, ' ');
    for (const hit of find(text)) left.add(hit);
  }
  return left.size;
}

/** 이름을 가릴 때 HWPX 작성자 칸도 비운다: 문서 정보의 지은이·마지막 저장한 사람(content.hpf creator·lastsaveby)과 메모 작성자(Author).
 *  사람 이름만 홀로 적힌 칸이라 이름 규칙(앞에 "신청인" 같은 말이 있어야 잡는다)이 보지 못해 가린 사본에 그대로 남았다 */
export async function clearAuthors(path: string): Promise<void> {
  const zip = await JSZip.loadAsync(await readFile(path));
  let changed = false;
  const fix = async (name: string, re: RegExp) => {
    const f = zip.file(name);
    if (!f) return;
    const before = await f.async('string');
    const after = before.replace(re, '$1$2');
    if (after !== before) { zip.file(name, after); changed = true; }
  };
  await fix('Contents/content.hpf', /(<opf:meta name="(?:creator|lastsaveby)"[^>]*>)[^<]*(<\/opf:meta>)/g);
  // 변경 추적 작성자(header.xml)도 이름만 홀로 적힌 칸이다
  await fix('Contents/header.xml', /(<hh:trackChangeAuthor\b[^>]*\bname=")[^"]*(")/g);
  for (const sec of zip.file(/^Contents\/section\d+\.xml$/i)) await fix(sec.name, /(<hp:stringParam name="Author">)[^<]*(<\/hp:stringParam>)/g);
  if (!changed) return;
  const mimetype = await zip.file('mimetype')?.async('uint8array');
  if (mimetype) zip.file('mimetype', mimetype, { compression: 'STORE' });
  await writeFile(path, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } }));
}
