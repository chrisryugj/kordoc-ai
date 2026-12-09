import { createHash } from 'node:crypto';

/** 열기 암호 없이 보안(RC4 40비트, 표준 보안 R2)만 건 PDF: 쪽마다 "Pn". pdf-lib 은 못 열고 PDFium 은 연다 */
export function securedPdf(pages: number): Buffer {
  const PAD = Buffer.from('28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A', 'hex');
  const md5 = (...b: Buffer[]) => createHash('md5').update(Buffer.concat(b)).digest();
  const rc4 = (key: Buffer, data: Buffer) => {
    const s = Array.from({ length: 256 }, (_, i) => i);
    for (let i = 0, j = 0; i < 256; i++) { j = (j + s[i] + key[i % key.length]) & 255; [s[i], s[j]] = [s[j], s[i]]; }
    const out = Buffer.alloc(data.length);
    for (let k = 0, i = 0, j = 0; k < data.length; k++) { i = (i + 1) & 255; j = (j + s[i]) & 255; [s[i], s[j]] = [s[j], s[i]]; out[k] = data[k] ^ s[(s[i] + s[j]) & 255]; }
    return out;
  };
  const id = Buffer.from('0123456789abcdef0123456789abcdef', 'hex');
  const P = -3904;
  const O = rc4(md5(PAD).subarray(0, 5), PAD);
  const p4 = Buffer.alloc(4);
  p4.writeInt32LE(P);
  const key = md5(PAD, O, p4, id).subarray(0, 5);
  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n')];
  const offsets: number[] = [];
  let len = parts[0].length;
  const add = (num: number, body: string | Buffer) => {
    offsets[num] = len;
    const b = Buffer.concat([Buffer.from(`${num} 0 obj\n`), Buffer.isBuffer(body) ? body : Buffer.from(body, 'latin1'), Buffer.from('\nendobj\n')]);
    parts.push(b);
    len += b.length;
  };
  add(1, '<< /Type /Catalog /Pages 2 0 R >>');
  add(2, `<< /Type /Pages /Kids [${Array.from({ length: pages }, (_, i) => `${5 + 2 * i} 0 R`).join(' ')}] /Count ${pages} >>`);
  add(3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  add(4, `<< /Filter /Standard /V 1 /R 2 /O <${O.toString('hex')}> /U <${rc4(key, PAD).toString('hex')}> /P ${P} >>`);
  for (let i = 0; i < pages; i++) {
    const n = 6 + 2 * i;
    const enc = rc4(md5(key, Buffer.from([n & 255, (n >> 8) & 255, (n >> 16) & 255, 0, 0])).subarray(0, 10), Buffer.from(`BT /F1 40 Tf 60 700 Td (P${i + 1}) Tj ET`));
    add(5 + 2 * i, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${n} 0 R >>`);
    add(n, Buffer.concat([Buffer.from(`<< /Length ${enc.length} >>\nstream\n`), enc, Buffer.from('\nendstream')]));
  }
  const size = 5 + 2 * pages;
  let tail = `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (let k = 1; k < size; k++) tail += `${String(offsets[k]).padStart(10, '0')} 00000 n \n`;
  tail += `trailer\n<< /Size ${size} /Root 1 0 R /Encrypt 4 0 R /ID [<${id.toString('hex')}> <${id.toString('hex')}>] >>\nstartxref\n${len}\n%%EOF\n`;
  return Buffer.concat([...parts, Buffer.from(tail, 'latin1')]);
}
