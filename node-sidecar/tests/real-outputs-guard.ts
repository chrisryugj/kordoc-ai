/** 시험이 사용자의 실제 결과 폴더(문서/KorDoc AI 결과)에 파일을 만들면 실패시킨다.
 *  저장 폴더를 주지 않은 시험은 기본값인 그 폴더에 쓴다: 시험은 통과하고 사용자 폴더에 "계획_수정 (20).hwpx" 같은 것이 쌓였다 */
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const dir = join(existsSync(join(homedir(), 'Documents')) ? join(homedir(), 'Documents') : homedir(), 'KorDoc AI 결과');
const list = () => (existsSync(dir) ? readdirSync(dir) : []);

export default function setup(): () => void {
  const before = new Set(list());
  return () => {
    const made = list().filter((f) => !before.has(f));
    if (!made.length) return;
    // 던지기만 하면 vitest 는 글만 남기고 0 으로 끝난다
    process.exitCode = 1;
    throw new Error(`시험이 실제 결과 폴더(${dir})에 ${made.length}개를 만들었습니다: ${made.slice(0, 5).join(', ')}. 시험에 output_dir 를 주거나 convert.output_dir 를 임시 폴더로 정하고, 만든 파일은 지우세요.`);
  };
}
