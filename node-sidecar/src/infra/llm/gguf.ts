/** GGUF 머리 읽기: 모델 파일이 끝까지 있는지(텐서 자료의 끝이 파일 크기 안인지) 본다
 *
 * 머리 4바이트만 보면 USB 로 옮기다 끊긴 파일(FAT32 는 4GB 넘는 파일을 못 담는다)도 모델로 받아들였고,
 * 내장 AI 가 올릴 때 "Ollama 전용 형식"으로 잘못 알렸다.
 * 형식 근거는 ggml 공개 명세(docs/gguf.md, v2·v3). 형식 번호마다 [묶음 원소 수, 묶음 바이트]는 node-llama-cpp 3.22.1 에 든
 * llama.cpp 바이너리(getBlockSizeForGgmlType·getTypeSizeForGgmlType)와 0~42번을 맞춰 봤다(2026-12).
 */

import { open, type FileHandle } from 'node:fs/promises';

export type GgufCheck =
  | { ok: true }
  /** not-gguf: 머리가 GGUF 가 아님 · broken: 머리를 읽을 수 없음 · truncated: 텐서 자료가 파일 끝을 넘음(need = 있어야 할 크기) */
  | { ok: false; reason: 'not-gguf' | 'broken' | 'truncated'; size: number; need?: number };

/** ggml 형식 번호 → [묶음 원소 수, 묶음 바이트]. 없앤 형식(4·5·31~33·36~38)은 뺐다 */
const TENSOR: Record<number, [number, number]> = {
  0: [1, 4], 1: [1, 2], 2: [32, 18], 3: [32, 20], 6: [32, 22], 7: [32, 24], 8: [32, 34], 9: [32, 36],
  10: [256, 84], 11: [256, 110], 12: [256, 144], 13: [256, 176], 14: [256, 210], 15: [256, 292],
  16: [256, 66], 17: [256, 74], 18: [256, 98], 19: [256, 50], 20: [32, 18], 21: [256, 110], 22: [256, 82], 23: [256, 136],
  24: [1, 1], 25: [1, 2], 26: [1, 4], 27: [1, 8], 28: [1, 8], 29: [256, 56], 30: [1, 2],
  34: [256, 54], 35: [256, 66], 39: [32, 17], 40: [64, 36], 41: [128, 18], 42: [64, 18],
};

/** 메타데이터 값 형식 → 바이트 (8 글자열·9 배열은 따로 읽는다) */
const SCALAR: Record<number, number> = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };

class Short extends Error {}
class Broken extends Error {}

/** 파일을 1MB 씩 읽어 가며 앞으로만 나아간다 (어휘 표가 수백만 바이트인 모델도 있다) */
class Reader {
  private buf = Buffer.alloc(0);
  private start = 0;
  pos = 0;
  constructor(private fh: FileHandle, readonly size: number) {}

  private async need(n: number): Promise<number> {
    if (this.pos + n > this.size) throw new Short();
    if (this.pos < this.start || this.pos + n > this.start + this.buf.length) {
      const b = Buffer.alloc(Math.min(Math.max(n, 1 << 20), this.size - this.pos));
      await this.fh.read(b, 0, b.length, this.pos);
      this.buf = b;
      this.start = this.pos;
    }
    const at = this.pos - this.start;
    this.pos += n;
    return at;
  }

  // need() 가 buf 를 새로 채울 수 있어 자리를 먼저 받고 읽는다 (this.buf.read…(await need()) 는 옛 buf 에서 읽었다)
  async u32(): Promise<number> {
    const at = await this.need(4);
    return this.buf.readUInt32LE(at);
  }

  async u64(): Promise<number> {
    const at = await this.need(8);
    const v = this.buf.readBigUInt64LE(at);
    if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new Broken();
    return Number(v);
  }

  skip(n: number): void {
    this.pos += n;
    if (this.pos > this.size) throw new Short();
  }

  /** 글자열: 이름(짧다)만 풀고 값은 건너뛴다 */
  async str(keep: boolean): Promise<string> {
    const n = await this.u64();
    if (!keep || n > 4096) { this.skip(n); return ''; }
    const at = await this.need(n);
    return this.buf.toString('utf8', at, at + n);
  }

  async value(type: number, depth = 0): Promise<void> {
    if (type in SCALAR) return this.skip(SCALAR[type]);
    if (type === 8) { await this.str(false); return; }
    if (type !== 9 || depth > 4) throw new Broken();
    const inner = await this.u32();
    const count = await this.u64();
    if (inner in SCALAR) return this.skip(count * SCALAR[inner]);
    if (count * 8 > this.size - this.pos) throw new Short();
    for (let i = 0; i < count; i++) await this.value(inner, depth + 1);
  }
}

/** GGUF 머리를 읽어 텐서 자료가 파일 안에 다 있는지 본다. 못 가리는 판(v4 이상)·형식은 있다고 친다 */
export async function checkGguf(path: string): Promise<GgufCheck> {
  const fh = await open(path, 'r');
  try {
    const size = (await fh.stat()).size;
    const r = new Reader(fh, size);
    try {
      if (size < 4) return { ok: false, reason: 'not-gguf', size };
      const magic = Buffer.alloc(4);
      await fh.read(magic, 0, 4, 0);
      if (magic.toString('latin1') !== 'GGUF') return { ok: false, reason: 'not-gguf', size };
      r.skip(4);
      const version = await r.u32();
      if (version >= 4 && version < 100) return { ok: true };
      if (version !== 2 && version !== 3) return { ok: false, reason: 'broken', size };
      const tensors = await r.u64();
      const kvs = await r.u64();
      if (tensors > 1_000_000 || kvs > 1_000_000) return { ok: false, reason: 'broken', size };
      let align = 32;
      for (let i = 0; i < kvs; i++) {
        const key = await r.str(true);
        const type = await r.u32();
        if (key === 'general.alignment' && type === 4) align = (await r.u32()) || 32;
        else await r.value(type);
      }
      const infos: Array<{ offset: number; bytes: number }> = [];
      for (let i = 0; i < tensors; i++) {
        await r.str(false);
        const dims = await r.u32();
        if (dims > 8) return { ok: false, reason: 'broken', size };
        let count = 1;
        for (let d = 0; d < dims; d++) count *= await r.u64();
        const t = TENSOR[await r.u32()];
        const offset = await r.u64();
        infos.push({ offset, bytes: t ? Math.ceil(count / t[0]) * t[1] : 0 });
      }
      const data = Math.ceil(r.pos / align) * align;
      const need = infos.reduce((m, x) => Math.max(m, data + x.offset + x.bytes), r.pos);
      return need > size ? { ok: false, reason: 'truncated', size, need } : { ok: true };
    } catch (err) {
      if (err instanceof Short) return { ok: false, reason: 'truncated', size };
      if (err instanceof Broken) return { ok: false, reason: 'broken', size };
      throw err;
    }
  } finally {
    await fh.close();
  }
}

const human = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)}GB` : `${(n / 1024 ** 2).toFixed(1)}MB`);

/** 가져오기·올리기가 같이 쓰는 할 일 문장 (멀쩡하면 null) */
export function ggufProblem(c: GgufCheck): string | null {
  if (c.ok) return null;
  if (c.reason === 'not-gguf') return 'GGUF 모델 파일이 아닙니다. .gguf 파일을 고르세요.';
  if (c.reason === 'broken') return '모델 파일이 손상되어 읽을 수 없습니다(GGUF 머리가 맞지 않음). 원본 PC에서 파일을 다시 받거나 복사한 뒤 가져오세요.';
  const sizes = c.need ? `있어야 할 크기 ${human(c.need)}, 지금 ${human(c.size)}` : `지금 ${human(c.size)}`;
  // FAT32 USB 는 한 파일을 4GB(2^32-1 바이트)까지만 담는다: 그보다 큰 모델이 잘렸으면 그 탓일 수 있다
  const fat = c.need && c.need > 2 ** 32 - 1 ? ' FAT32 USB는 4GB가 넘는 파일을 담지 못하니 exFAT·NTFS로 포맷한 USB로 옮기거나,' : '';
  return `모델 파일이 끝까지 복사되지 않았습니다(${sizes}).${fat} 원본 PC에서 파일을 다시 복사한 뒤 가져오세요.`;
}
