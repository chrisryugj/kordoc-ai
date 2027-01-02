/** 문서 암호: 한글 문서에 열기 암호를 건 사본·푼 사본 (lock_doc · unlock_doc). 원본은 그대로 둔다.
 *  암호는 이 호출에서만 쓰고 기록·오류 문장·결과에 남기지 않는다 */

import { readFile } from 'node:fs/promises';
import { convertToHwpx, lockHwpx, unlockHwpx } from 'kordoc';
import { formatOf } from '../files/format.js';
import { writeClaimed } from '../files/io.js';
import { withVersionXml } from '../merge/hwpx-merge.js';
import { outputFile, stemOf } from '../output/index.js';
import { registerJob, runJob } from '../../infra/worker.js';

type Mode = 'lock' | 'unlock';
type Made = { data: Uint8Array; warnings: string[] };
export interface DocPasswordParams { path: string; password: string; output_path?: string }
export interface DocPasswordResult { output_path: string; warnings: string[] }

/** 큰 문서의 압축·암호 계산이 엔진 스레드를 붙들지 않게 작업자에서 한다 */
registerJob('doc-password', async ({ mode, hwpx, bytes, password }: { mode: Mode; hwpx: boolean; bytes: Uint8Array; password: string }): Promise<Made> => {
  if (hwpx) return { data: mode === 'lock' ? await lockHwpx(await withVersionXml(bytes), password) : await unlockHwpx(bytes, password), warnings: [] };
  const r = await convertToHwpx(bytes, mode === 'unlock' ? { password } : {});
  const warnings = [r.mode === 'preserve' ? 'HWP 문서라 서식을 그대로 옮긴 HWPX로 저장했습니다.' : '예전 판 HWP 문서라 글과 표만 옮긴 HWPX로 저장했습니다. 서식은 사본을 열어 확인하세요.'];
  if (r.partial) warnings.push('원본에서 읽지 못한 부분이 있어 사본에 빠졌습니다. 원본과 견주어 확인하세요.');
  return { data: mode === 'lock' ? await lockHwpx(r.data, password) : r.data, warnings };
});

/** 확장자가 내용과 다른 파일(.hwpx 이름의 HWP)이 있어 내용으로 가른다 */
const isZip = (b: Uint8Array): boolean => b[0] === 0x50 && b[1] === 0x4b;

async function make(mode: Mode, p: DocPasswordParams, signal: AbortSignal): Promise<DocPasswordResult> {
  if (!/^hwp(x|3)?$/.test(formatOf(p.path))) throw new Error('문서 암호는 한글 문서(HWPX·HWP)에서만 걸고 풀 수 있습니다.');
  if (!p.password) throw new Error('암호를 넣으세요.');
  const bytes = new Uint8Array(await readFile(p.path));
  const made = await runJob<Made>('doc-password', { mode, hwpx: isZip(bytes), bytes, password: p.password }, { signal }).result.catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    if (/비밀번호가 일치하지/.test(msg)) throw new Error('암호가 맞지 않습니다. 다시 확인하세요.');
    if (mode === 'lock' && /password 옵션/.test(msg)) throw new Error('이미 암호가 걸린 문서입니다. 암호를 푼 사본에 다시 거세요.');
    throw err;
  });
  // 앱이 만든 사본을 다시 넣으면 꼬리를 바꿔 단다 ("이름_암호_암호해제" 가 되지 않게)
  const name = `${stemOf(p.path).replace(/(?<=.)_암호(해제)?$/, '')}_${mode === 'lock' ? '암호' : '암호해제'}.hwpx`;
  const output_path = outputFile({ output_path: p.output_path, source: p.path, name, claim: true });
  await writeClaimed(output_path, made.data);
  return { output_path, warnings: made.warnings };
}

export const lockDoc = (p: DocPasswordParams, signal: AbortSignal): Promise<DocPasswordResult> => make('lock', p, signal);
export const unlockDoc = (p: DocPasswordParams, signal: AbortSignal): Promise<DocPasswordResult> => make('unlock', p, signal);
