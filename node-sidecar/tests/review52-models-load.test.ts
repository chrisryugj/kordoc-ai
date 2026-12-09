/** 52차 리뷰 M4(올리기): 덜 복사된(잘린) GGUF 를 내장 AI 가 올리다 실패하면 "Ollama 전용 형식이거나 지원하지 않는 구조"로 잘못 알렸다.
 *  파일이 끝까지 없으면 그렇게(다시 복사) 알리고, 온전한 파일을 못 읽을 때만 형식 안내를 그대로 둔다. 실제 node-llama-cpp 로 올려 본다 */

import { describe, it, expect, vi } from 'vitest';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: () => {}, sendToken: () => {} }));

import { createEmbeddedProvider } from '../src/infra/llm/embedded.js';
import { writeGguf } from './gguf-fixture.js';
import { tempDir } from './tmp-dirs.js';

const work = join(tempDir('kordoc-r52-load-'), 'work');
mkdirSync(work, { recursive: true });
const hasLlama = existsSync(join(__dirname, '..', 'node_modules', 'node-llama-cpp'));

const loadError = (path: string) => createEmbeddedProvider({ model_path: path, context_size: 2048, gpu: 'auto' })
  .chat({ messages: [{ role: 'user', content: '안녕' }], maxTokens: 8 } as never)
  .then(() => null, (e: Error) => e);

describe.skipIf(!hasLlama)('내장 AI 모델 올리기 실패 안내', () => {
  it('잘린 모델 파일이면 덜 복사되었다고 알리고 다시 복사하게 한다', async () => {
    const p = join(work, '가온-잘림.gguf');
    writeGguf(p, 32_000_000, 64 * 1024); // 128MB 자료가 있어야 하는데 64KB 에서 끊김
    const err = await loadError(p);
    expect(err?.message).toMatch(/끝까지 복사되지 않았습니다.*다시 복사/);
    expect(err?.message).not.toMatch(/Ollama/);
  }, 120_000);

  it('파일은 온전한데 읽지 못하는 구조면 예전 안내 그대로', async () => {
    const p = join(work, '가온-구조.gguf');
    writeGguf(p, 1024); // 머리·자료는 온전하지만 모델에 필요한 키·텐서가 없다
    const err = await loadError(p);
    expect(err?.message).toMatch(/Ollama 전용 형식이거나 지원하지 않는 구조/);
  }, 120_000);
});
