/** 앱 데이터 폴더의 목록 파일(JSON) 읽기·쓰기 — 서식 목록·서식함·받은 공문이 같이 쓴다
 *
 * 못 읽은 것을 "빈 목록"으로 돌려주면, 그 뒤 저장 한 번에 저장해 둔 것이 전부 지워진다 (다른 프로세스가 파일을 쥔 잠깐 사이에도).
 *  - 파일이 없다 → null (처음 쓰는 것)
 *  - 잠깐 못 읽었다 → 보기만 할 때는 null, 고칠 때(forWrite)는 던진다
 *  - 내용이 깨졌다 → 고칠 때는 옆으로 옮겨 남기고 null. onBroken 을 주면 읽은 글을 넘긴다(서식함은 폴더의 사본으로 목록을 다시 세운다)
 */

import { randomBytes } from 'node:crypto';
import { open, readFile, rename, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import { logger } from './logger.js';
import { renameRetry } from './rename.js';

/** 목록 파일 하나를 고치는 줄 — 읽고 고쳐 쓰는 사이 다른 요청이 끼면 한쪽 변경이 사라진다(같은 엔진 안에서 둘이 겹칠 때). 목록마다 하나씩 */
export function serial(): <T>(fn: () => Promise<T>) => Promise<T> {
  let chain: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>) => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => undefined);
    return run;
  };
}

export async function readListFile(path: string, what: string, forWrite: boolean, onBroken?: (text: string) => void): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(path, 'utf-8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return null;
    logger.warn(`[list] ${what} 목록을 읽지 못했습니다(파일은 그대로 둠): ${code ?? err}`);
    if (!forWrite) return null;
    throw new Error(`${what} 목록을 지금 읽을 수 없어 바꾸지 않았습니다. 잠시 뒤 다시 하세요.`);
  }
  try {
    return JSON.parse(text);
  } catch {
    if (forWrite) {
      const kept = `${path}.broken-${new Date().toISOString().replace(/[:.]/g, '-')}`;
      await rename(path, kept).catch(() => undefined);
      logger.error(`[list] ${what} 목록 파일이 깨져 새로 만듭니다 (깨진 파일은 옆에 남김)`);
    }
    onBroken?.(text);
    return null;
  }
}

/** 깨진 목록 표지 (화면이 되살리기를 안내한다): file 은 옆으로 옮겨 둔 파일, at 은 틀린 곳(줄·칸. 오류 문장에는 원문 조각이 섞여 줄·칸만),
 *  empty 는 빈 파일(되살릴 내용 없음) */
export function brokenMark(file: string, text: string): { file: string; at?: string; empty?: boolean } {
  let at = '';
  try { JSON.parse(text); } catch (err) {
    const m = /line (\d+) column (\d+)/.exec((err as Error).message);
    if (m) at = `${m[1]}번째 줄 ${m[2]}번째 칸 근처`;
  }
  return { file, ...(at ? { at } : {}), ...(text.trim() ? {} : { empty: true }) };
}

/** 목록 파일 쓰기: 옆 임시 파일에 다 쓰고 디스크에 내린(sync) 뒤 바꿔 넣는다. sync 없이 바꿔 넣으면 정전 때 이름만 바뀐 빈 파일이 남아
 *  다음 실행이 목록을 통째로 잃었다(설정 파일과 같은 처리). 임시 이름은 호출마다 따로(두 엔진의 쓰기가 한 임시 파일에 섞이지 않게) */
export async function writeListFile(path: string, text: string): Promise<void> {
  const tmp = `${path}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`;
  try {
    const fh = await open(tmp, 'w');
    try {
      await fh.writeFile(text, 'utf-8');
      await fh.sync();
    } finally {
      await fh.close();
    }
    // 백신·색인 프로그램이 잠깐 쥐면 Windows 에서 EPERM: 몇 번 더 해 본다
    await renameRetry(tmp, path);
  } catch (err) {
    await unlink(tmp).catch(() => undefined);
    throw err;
  }
  // 바꿔 넣은 폴더 항목도 디스크에 (Windows 는 폴더를 열어 sync 할 수 없어 건너뛴다)
  if (process.platform !== 'win32') {
    const dir = await open(dirname(path), 'r').catch(() => null);
    if (dir) await dir.sync().catch(() => undefined).finally(() => dir.close());
  }
}
