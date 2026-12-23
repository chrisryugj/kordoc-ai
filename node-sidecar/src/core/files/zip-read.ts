/** 받은 문서(HWPX·DOCX·XLSX)의 ZIP 항목을 상한을 세며 푼다
 *
 * JSZip 의 async() 는 항목을 끝까지 다 푼다: 1.8MB HWPX 하나(구역 XML 1.8GB)를 미리보기로 열기만 해도 RSS 2.4GB 를 쓰고
 * V8 힙이 바닥나면 엔진이 통째로 죽는다. kordoc 은 같은 문서를 비압축 크기·실제로 푼 양으로 막지만, 앱이 JSZip 으로 직접 여는 길
 * (미리보기 안내문·합치기·나누기·서식 읽기·도장)은 그 검사를 안 거쳤다. 여기서 풀면 중앙 목록에 적힌 크기와 실제로 푼 바이트를 함께 세어
 * 항목 하나·묶음 하나(같은 JSZip 에서 푼 것 모두)가 kordoc 과 같은 상한을 넘으면 끊는다.
 */

import type JSZip from 'jszip';
import { open, type FileHandle } from 'node:fs/promises';

/** kordoc(4.24 HWPX 읽기)과 같은 상한: 256MB, KORDOC_MAX_UNZIP_MB 로 늘리면 같이(8GB 까지) */
export function unzipLimit(): number {
  const mb = Number(process.env.KORDOC_MAX_UNZIP_MB);
  return Number.isFinite(mb) && mb > 0 ? Math.min(mb, 8192) * 1024 * 1024 : 256 * 1024 * 1024;
}

const tooBig = () => Object.assign(
  new Error(`문서 안의 내용을 풀면 너무 커서(${Math.round(unzipLimit() / 1024 / 1024)}MB 넘음) 열지 않았습니다. 손상됐거나 일부러 크게 만든 파일일 수 있습니다. 보낸 곳에서 원본을 다시 받거나 만든 프로그램에서 다시 저장해 넣으세요.`),
  { code: 'ZIP_TOO_BIG' },
);

/** 묶음마다 지금까지 푼 바이트 */
const spent = new WeakMap<JSZip, number>();

type Entry = JSZip.JSZipObject | string | null | undefined;

function inflate(zip: JSZip, entry: Entry): Promise<Buffer | undefined> {
  const file = typeof entry === 'string' ? zip.file(entry) : entry;
  if (!file) return Promise.resolve(undefined);
  const max = unzipLimit();
  // 읽어 온 문서 항목은 중앙 목록의 비압축 크기를 안다(앱이 새로 넣은 항목은 모른다). 적힌 것보다 많이 풀리면 거짓 크기다
  const declared = (file as unknown as { _data?: { uncompressedSize?: unknown } })._data?.uncompressedSize;
  const limit = typeof declared === 'number' && declared >= 0 ? declared : Number.POSITIVE_INFINITY;
  if ((spent.get(zip) ?? 0) + (Number.isFinite(limit) ? limit : 0) > max) return Promise.reject(tooBig());
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const stream = file.nodeStream('nodebuffer');
    stream.on('data', (c: Buffer) => {
      size += c.length;
      const used = (spent.get(zip) ?? 0) + c.length;
      spent.set(zip, used);
      if (size > limit || used > max) {
        stream.pause();
        reject(tooBig());
        return;
      }
      chunks.push(c);
    });
    stream.on('error', reject);
    stream.on('end', () => resolve(Buffer.concat(chunks, size)));
  });
}

/** 중앙 목록에 적힌 비압축 크기 합이 상한을 넘으면 풀기 전에 끊는다 (합치기처럼 어느 파일 때문인지 알려야 할 때 먼저 부른다) */
export function checkZipSize(zip: JSZip): void {
  let total = 0;
  for (const f of Object.values(zip.files)) {
    const n = (f as unknown as { _data?: { uncompressedSize?: unknown } })._data?.uncompressedSize;
    if (typeof n === 'number' && n > 0) total += n;
  }
  if (total > unzipLimit()) throw tooBig();
}

/** 항목 글(UTF-8, 앞의 BOM 은 뗀다). 없으면 undefined.
 *  BOM 이 남으면 XML 파서가 "<?xml" 이 문서 처음이 아니라며 던진다: 그런 HWPX 하나 때문에 한글 합치기 전체가 영어 오류로 실패했다 */
export async function entryText(zip: JSZip, entry: Entry): Promise<string | undefined> {
  return (await inflate(zip, entry))?.toString('utf-8').replace(/^\ufeff/, '');
}

/** 항목 바이트. 없으면 undefined */
export async function entryBytes(zip: JSZip, entry: Entry): Promise<Uint8Array | undefined> {
  const b = await inflate(zip, entry);
  return b && new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
}

/** 구역 XML 을 통째로 DOM(xmldom)으로 세우는 일(한글 나누기·서식 읽기)을 작업자로 보내는 기준: 풀린 XML 8MB.
 *  DOM 은 XML 의 40~60배를 쓰고 엔진 스레드에서 세우면 끝난 뒤에도 RSS 가 줄지 않는다(실측: 2만 행 표 HWPX 1.6MB, XML 66MB 에
 *  나누기 2.7GB·4.3초 멈춤, 서식 읽기 4.0GB·4.2초 멈춤). 7MB XML(약 700쪽 글 문서)은 0.3초·0.5GB 라 그대로 엔진 스레드에서 */
export const DOM_WORKER_XML_BYTES = 8 * 1024 * 1024;

/** 풀린 XML 이 이만큼(30MB, kordoc 으로 읽기를 작업자로 보내는 `parseBytes` 기준과 같다)부터는 한 문서에 kordoc 일 하나가 1.5~2.3GB 를 쓴다
 *  (2만 행 표 HWPX, XML 66MB 실측: 읽기 1.8GB·조판 2.1GB·표기 검사 자식 2.6GB). 그런 문서는 kordoc 일을 겹치지 않게 차례로 돌린다 */
export const HEAVY_XML_BYTES = 30 * 1024 * 1024;

/** ZIP 이면 중앙 목록에 적힌 .xml 항목들의 비압축 크기 합(풀지 않고), 아니면 0.
 *  압축된 파일 크기로는 일이 얼마나 클지 모른다: 200KB HWPX 의 구역 XML 이 43MB 였다 */
export function zipXmlBytes(buf: Uint8Array): number {
  if (buf.length < 22 || buf[0] !== 0x50 || buf[1] !== 0x4b) return 0;
  const eocd = findEocd(buf);
  if (eocd < 0) return 0;
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  return sumXmlEntries(buf.subarray(Math.min(v.getUint32(eocd + 16, true), buf.length)), v.getUint16(eocd + 10, true));
}

/** 끝 레코드(EOCD) 자리. 없으면 -1 */
function findEocd(buf: Uint8Array): number {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) if (v.getUint32(i, true) === 0x06054b50) return i;
  return -1;
}

/** 중앙 목록(첫 항목 머리부터)에 적힌 .xml 항목들의 비압축 크기 합 */
function sumXmlEntries(dir: Uint8Array, count: number): number {
  const v = new DataView(dir.buffer, dir.byteOffset, dir.byteLength);
  let pos = 0;
  let total = 0;
  for (let i = 0; i < count && pos + 46 <= dir.length && v.getUint32(pos, true) === 0x02014b50; i++) {
    const nameLen = v.getUint16(pos + 28, true);
    const name = Buffer.from(dir.buffer, dir.byteOffset + pos + 46, Math.min(nameLen, dir.length - pos - 46)).toString('latin1');
    if (/\.xml$/i.test(name)) total += v.getUint32(pos + 24, true);
    pos += 46 + nameLen + v.getUint16(pos + 30, true) + v.getUint16(pos + 32, true);
  }
  return total;
}

/** 중앙 목록을 이만큼까지만 읽는다 (항목 하나가 100바이트 안팎이라 16MB 면 10만 항목이 넘는다) */
const MAX_DIR_BYTES = 16 * 1024 * 1024;

/** zipXmlBytes 와 같은 값을 파일을 통째로 읽지 않고: 끝 레코드와 중앙 목록만 읽는다 (그림이 많은 수백 MB 문서도 수십 KB 만).
 *  ZIP 이 아니거나 읽지 못하면 0 */
export async function zipXmlBytesOfFile(path: string): Promise<number> {
  let fh: FileHandle | undefined;
  try {
    fh = await open(path, 'r');
    const { size } = await fh.stat();
    if (size < 22) return 0;
    const head = Buffer.alloc(2);
    await fh.read(head, 0, 2, 0);
    if (head[0] !== 0x50 || head[1] !== 0x4b) return 0;
    const tail = Buffer.alloc(Math.min(size, 65_557));
    await fh.read(tail, 0, tail.length, size - tail.length);
    const eocd = findEocd(tail);
    if (eocd < 0) return 0;
    const count = tail.readUInt16LE(eocd + 10);
    const dirSize = tail.readUInt32LE(eocd + 12);
    const dirAt = tail.readUInt32LE(eocd + 16);
    if (dirAt >= size) return 0;
    const dir = Buffer.alloc(Math.min(dirSize, size - dirAt, MAX_DIR_BYTES));
    await fh.read(dir, 0, dir.length, dirAt);
    return sumXmlEntries(dir, count);
  } catch {
    return 0;
  } finally {
    await fh?.close().catch(() => undefined);
  }
}
