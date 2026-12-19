/** 66차: PDF 영어 오류 — 인증서(공개 키)로 잠근 보안 PDF 는 PDFium 의 "Unsupported security scheme", 2억 6천만 화소가 넘는 그림은
 *  sharp 의 "Input image exceeds pixel limit" 가 그대로 나갔다 */
import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { openPdf } from '../src/core/render/pdfium.js';
import { tiffPages } from '../src/core/files/format.js';

function certSecuredPdf(): Uint8Array {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R >>',
    '<< /Length 0 >>\nstream\n\nendstream',
    '<< /Filter /Adobe.PubSec /SubFilter /adbe.pkcs7.s5 /V 4 /R 4 /Length 128 /Recipients [<00>] /CF << /DefaultCryptFilter << /CFM /AESV2 /Recipients [<00>] >> >> /StmF /DefaultCryptFilter /StrF /DefaultCryptFilter >>',
  ];
  let out = '%PDF-1.6\n';
  const offs: number[] = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Encrypt 5 0 R /ID [<0011223344556677> <0011223344556677>] >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, 'latin1'));
}

describe('PDF·그림 오류 문장', () => {
  it('인증서 보안 PDF 는 한국어로 할 일까지', async () => {
    await expect(openPdf(certSecuredPdf())).rejects.toThrow(/인증서로 잠근 보안 PDF/);
  });
  it('화소 상한을 넘는 그림은 머리를 읽고 한국어로 막는다', async () => {
    // 1비트 PNG 라 작게 만들 수 있다 (가로 17,000 × 세로 17,000 = 2.89억 화소)
    const png = await sharp({ create: { width: 17_000, height: 17_000, channels: 3, background: '#ffffff' }, limitInputPixels: false }).png({ palette: true, colours: 2 }).toBuffer();
    await expect(tiffPages(png)).rejects.toThrow(/그림이 너무 큽니다/);
  }, 60_000);
});
