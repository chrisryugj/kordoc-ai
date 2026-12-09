/** 시험용 합성 GGUF v3: 키 두 개(general.architecture·general.alignment)와 F32 텐서 하나. 텐서 자료는 0 */
import { closeSync, ftruncateSync, openSync, writeSync } from 'node:fs';

const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const str = (s: string) => Buffer.concat([u64(Buffer.byteLength(s)), Buffer.from(s)]);

/** 머리 + 텐서 자료 앞 맞춤 채움 (텐서 자료가 시작하는 자리까지). dims 를 주면 그 모양(원소 수 = 곱) */
export function ggufHeader(elements: number, dims: number[] = [elements]): Buffer {
  const head = Buffer.concat([
    Buffer.from('GGUF'), u32(3), u64(1), u64(2),
    str('general.architecture'), u32(8), str('llama'),
    str('general.alignment'), u32(4), u32(32),
    str('token_embd.weight'), u32(dims.length), ...dims.map(u64), u32(0), u64(0),
  ]);
  return Buffer.concat([head, Buffer.alloc((32 - (head.length % 32)) % 32)]);
}

/** 온전한 모델 바이트 (작은 것만) */
export const ggufBytes = (elements: number): Buffer => Buffer.concat([ggufHeader(elements), Buffer.alloc(elements * 4)]);

/** 파일로 쓴다: 텐서 자료는 성긴 0(디스크를 거의 안 쓴다). cut 을 주면 그 크기에서 끊긴 파일(덜 복사된 모델) */
export function writeGguf(path: string, elements: number, cut?: number): number {
  const head = ggufHeader(elements);
  const size = cut ?? head.length + elements * 4;
  const fd = openSync(path, 'w');
  writeSync(fd, head.subarray(0, Math.min(head.length, size)));
  ftruncateSync(fd, size);
  closeSync(fd);
  return size;
}
