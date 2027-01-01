/** 사용자에게 보일 오류 문장
 *
 * - 파일 시스템 오류(ENOENT 등 영어)는 무엇을 하면 되는지까지 적은 한국어로
 * - kordoc 이 내는 문장의 줄표(—·–)는 쌍점으로 (화면 문장에 줄표 금지)
 * - 취소(AbortError)는 그대로 둔다 — 라우터가 취소로 처리
 */

import { closeSync, openSync, statSync } from 'node:fs';
import { basename, win32 } from 'node:path';
import { BROWSER_BLOCKED, NO_BROWSER } from './export/chromium.js';
import { READ_ONLY } from './files/io.js';

const FS_HINTS: Record<string, string> = {
  ENOENT: '파일이나 폴더를 찾을 수 없습니다. 경로가 맞는지 확인하세요.',
  EACCES: '이 위치에 접근할 권한이 없습니다. 다른 폴더를 고르거나 설정 › 저장 위치를 바꾸세요.',
  EPERM: '이 위치에 접근할 권한이 없습니다. 다른 폴더를 고르거나 설정 › 저장 위치를 바꾸세요.',
  EROFS: '읽기 전용 위치라 저장할 수 없습니다. 설정 › 저장 위치를 바꾸세요.',
  EBUSY: '다른 프로그램이 파일을 쓰고 있습니다. 한글·엑셀 등에서 파일을 닫고 다시 시도하세요.',
  ENOSPC: '디스크 공간이 부족합니다. 공간을 비우고 다시 시도하세요.',
  EISDIR: '파일 자리에 폴더가 지정됐습니다. 파일을 고르세요.',
  ENOTDIR: '폴더 자리에 파일이 지정됐습니다. 폴더를 고르세요.',
  ENAMETOOLONG: '파일 이름이나 경로가 너무 깁니다. 더 짧은 이름으로 저장하거나 덜 깊은 폴더를 고르세요.',
  EINVAL: '파일 이름에 쓸 수 없는 글자(\\ / : * ? " < > |)가 있습니다. 그 글자를 빼고 다시 저장하세요.',
  // 네트워크 드라이브·USB·할당량에서 나는 것: 영어 원문과 전체 경로째 화면에 나갔다
  EIO: '파일을 읽거나 쓰다가 장치 오류가 났습니다. USB·네트워크 드라이브가 빠지거나 끊기지 않았는지 확인하고, 다시 하거나 다른 폴더에 저장하세요.',
  ETIMEDOUT: '네트워크 드라이브(공유 폴더)가 제때 답하지 않았습니다. 연결을 확인하고 다시 하거나 내 PC 폴더에 저장하세요.',
  ECONNRESET: '네트워크 드라이브(공유 폴더)와의 연결이 끊겼습니다. 연결을 확인하고 다시 하거나 내 PC 폴더에 저장하세요.',
  EDQUOT: '이 위치에 쓸 수 있는 용량(할당량)을 다 썼습니다. 그 폴더의 파일을 정리하거나 다른 폴더에 저장하세요.',
  UNKNOWN: '알 수 없는 파일 오류가 났습니다. 파일이 다른 프로그램에서 열려 있지 않은지, 네트워크 드라이브가 연결돼 있는지 확인하고 다시 하세요.',
  EXDEV: '다른 드라이브로 옮기는 작업이라 하지 못했습니다. 같은 드라이브의 폴더에 저장하거나 설정 › 저장 위치를 바꾸세요.',
  ENOTSUP: '이 드라이브(USB·공유 폴더)가 지원하지 않는 파일 작업입니다. 내 PC 폴더에 저장하거나 설정 › 저장 위치를 바꾸세요.',
  EMFILE: '열린 파일이 너무 많아 더 열지 못했습니다. 돌던 작업이 끝난 뒤 다시 하거나 앱을 다시 켜세요.',
  ENFILE: '열린 파일이 너무 많아 더 열지 못했습니다. 돌던 작업이 끝난 뒤 다시 하거나 앱을 다시 켜세요.',
  ESTALE: '네트워크 드라이브의 파일 정보가 그사이 바뀌어 읽지 못했습니다. 폴더를 다시 열어 파일을 고른 뒤 다시 하세요.',
};

/** 위 표에 없는 파일 오류(경로나 시스템 호출이 붙은 E… 코드): 영어 원문 대신 할 일 문장 */
const FS_UNKNOWN = '파일을 읽거나 쓰지 못했습니다. 파일이 다른 프로그램에서 열려 있지 않은지, 저장 위치(네트워크 드라이브·USB)가 연결돼 있는지 확인하고 다시 하세요.';
const isFsError = (e: NodeJS.ErrnoException) => typeof e?.code === 'string' && /^E[A-Z0-9]+$/.test(e.code) && !!e.path;
/** 소켓에서도 나는 코드: 파일 경로가 붙었을 때만 파일 안내로 (AI·법령 서버 연결 오류를 "네트워크 드라이브"로 알리지 않게) */
const SOCKET_TOO = new Set(['ETIMEDOUT', 'ECONNRESET', 'UNKNOWN']);

const OPEN_ELSEWHERE = '파일이 다른 프로그램(한글·엑셀 등)에서 열려 있거나 읽기 전용이라 저장하지 못했습니다. 그 프로그램에서 파일을 닫고 다시 저장하세요. 읽기 전용 파일이면 다른 이름으로 저장하세요.';

/** 읽을 원본·폴더의 권한 오류: "저장 위치를 바꾸세요"는 할 일이 아니다 */
const READ_DENIED = '이 파일을 읽을 권한이 없습니다. 파일 속성(맥은 정보 가져오기)의 공유 및 권한에서 읽기를 허용하거나, 읽을 수 있는 사본을 만들어 다시 하세요.';
const LIST_DENIED = '이 폴더를 열어 볼 권한이 없습니다. 폴더 속성(맥은 정보 가져오기)의 공유 및 권한에서 읽기를 허용하거나 다른 폴더를 고르세요.';

/** 권한 오류가 읽기에서 났는가. 폴더 훑기(scandir·opendir)는 늘 읽기, 파일 열기(open)는 쓰기와 같은 호출이라
 *  그 파일이 있고 지금 읽기로 열리지 않을 때만 읽기로 본다(읽기 전용 파일에 쓰다 난 것은 읽기로 열린다) */
function readDenied(e: NodeJS.ErrnoException): 'file' | 'dir' | null {
  if (e.code !== 'EACCES' && e.code !== 'EPERM') return null;
  if (e.syscall === 'scandir' || e.syscall === 'opendir') return 'dir';
  if (e.syscall !== 'open' || !e.path) return null;
  try {
    if (!statSync(e.path).isFile()) return null;
    closeSync(openSync(e.path, 'r'));
    return null;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === 'EACCES' || code === 'EPERM' ? 'file' : null;
  }
}

/** kordoc 이 공문에서 내부 식별자(통계표 번호·법령 코드)로 보고 뺀 글을 알리는 문장의 끝: 워드 등을 한글로 바꾼 사람은 고칠 원고가 없다 */
const REMOVED_CODE_HINT = /필요한 글이면 원고에서 백틱\(`\)으로 감싸세요/;

/** 줄표 → 쌍점, 앞뒤 공백 정리 */
export function cleanMessage(msg: string): string {
  return msg.replace(/\s*[—–]\s*/g, ': ').replace(/\s+\n/g, '\n')
    .replace(REMOVED_CODE_HINT, '필요한 글이면 그 글의 앞뒤에 ` 표시를 붙여 다시 만들거나, 만든 문서의 그 자리에 다시 넣으세요.').trim();
}

/** kordoc 이 선택 부품(pdfjs-dist·sharp·puppeteer-core 등)을 못 찾았을 때 — 개발자용 "npm install …" 안내 대신 */
/** 확장자는 읽을 수 있는 형식인데 내용이 깨졌거나 저장이 덜 된 파일 (다른 형식이라고 하면 틀린 원인이 된다) */
export const DAMAGED = '파일이 손상됐거나 저장이 끝나지 않은 파일일 수 있습니다. 원본을 다시 받거나, 만든 프로그램에서 다시 저장한 뒤 여세요.';
/** 그림 이름인데 그림으로 못 읽은 파일 */
export const IMAGE_DAMAGED = '그림 파일이 손상됐거나 그림이 아닌 파일입니다. 원본 그림을 다시 받거나 다시 찍거나 스캔해 넣으세요.';
export const MISSING_PART = '문서를 읽는 데 필요한 부품이 없습니다. 설정 › 엔진 점검을 눌러 보고, 계속되면 앱을 다시 설치하세요.';
const MISSING_DEP = /MISSING_DEPENDENCY|\bnpm (install|i)\b|Cannot find (module|package)|ERR_MODULE_NOT_FOUND/i;

const CHROMIUM_MISSING = /Chromium 실행 파일을 찾을 수 없습니다|Could not find (Chrome|browser)/i;
/** 있는 브라우저를 띄우지 못함: 설치 안내가 아니다(기관 정책이 화면 없는 실행을 막은 PC) */
const CHROMIUM_LAUNCH = /Failed to launch the browser/i;

export function toUserError(err: unknown): unknown {
  if (err instanceof DOMException && err.name === 'AbortError') return err;
  const e = err as NodeJS.ErrnoException & { dest?: string; readOnlyFile?: boolean };
  // 읽기 전용 파일을 덮다 막힌 것(atomicWriteFile 이 표시): "다른 폴더를 고르세요" 가 아니라 그 파일의 읽기 전용을 풀 일이다
  if (e?.readOnlyFile) return new Error(e.path ? `${READ_ONLY} (${basename(e.path)})` : READ_ONLY);
  // EINVAL 은 경로가 붙은 파일 작업일 때만 파일 이름 안내 (프로그램 띄우기 같은 다른 EINVAL 에 이름 탓을 하지 않게)
  const known = e && typeof e.code === 'string' && Object.hasOwn(FS_HINTS, e.code) && !(e.code === 'EINVAL' && !e.path) && !(SOCKET_TOO.has(e.code) && !e.path);
  if (known || (e && isFsError(e) && !(e.code === 'EINVAL' && !e.path))) {
    // 바꿔 넣기(rename)·지우기가 막힌 것은 거의 그 파일이 다른 프로그램에서 열려 있는 것이다(Windows 는 이것을 EPERM 으로 알린다).
    // 이름은 사용자가 아는 파일 이름으로: 바꿔 넣기의 대상(dest), 임시 파일 꼬리(.kordoc-tmp)는 뗀다
    const locked = (e.code === 'EPERM' || e.code === 'EACCES' || e.code === 'EBUSY') && (e.syscall === 'rename' || e.syscall === 'unlink');
    // 맥: 서류·데스크탑·다운로드 폴더는 시스템 설정에서 허락해야 한다(서명하지 않은 판은 업데이트마다 허락이 풀린다). "다른 폴더를 고르세요"만으로는 고칠 길을 몰랐다
    const macPrivate = process.platform === 'darwin' && (e.code === 'EPERM' || e.code === 'EACCES') && /\/(Documents|Desktop|Downloads)(\/|$)/.test(e.path ?? '');
    const denied = locked || macPrivate ? null : readDenied(e);
    const hint = locked ? OPEN_ELSEWHERE : macPrivate
      ? '이 폴더에 접근할 권한이 없습니다. 시스템 설정 › 개인정보 보호 및 보안 › 파일 및 폴더에서 KorDoc AI 를 켜거나, 다른 폴더를 고르세요.'
      : denied === 'file' ? READ_DENIED : denied === 'dir' ? LIST_DENIED
      : known ? FS_HINTS[e.code!] : FS_UNKNOWN;
    const shown = (e.syscall === 'rename' ? e.dest : undefined) ?? e.path;
    // Windows 꼴 경로(드라이브 문자·네트워크 경로)는 어느 OS 에서 읽든 Windows 규칙으로 이름을 뗀다 — 맥 엔진 시험이 "D:\\a\\문서.hwpx" 를 통째로 보였다
    const name = /^(?:[A-Za-z]:[\\/]|\\\\)/.test(shown ?? '') ? win32.basename(shown!) : basename(shown ?? '');
    return new Error(shown ? `${hint} (${name.replace(/\.kordoc-tmp(?:-\d+-\d+)?$|\.tmp$/, '')})` : hint);
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (CHROMIUM_MISSING.test(msg)) {
    return new Error(NO_BROWSER);
  }
  if (CHROMIUM_LAUNCH.test(msg)) return new Error(BROWSER_BLOCKED);
  if (MISSING_DEP.test(msg) || (err as { code?: unknown })?.code === 'MISSING_DEPENDENCY') {
    return new Error(MISSING_PART);
  }
  if (/Password required or incorrect password|PDFDocument\.load` is encrypted|is encrypted/i.test(msg)) {
    return new Error('암호가 걸린 PDF입니다. 암호를 넣고 다시 시도하세요.');
  }
  // pdf-lib "Failed to parse PDF document … No PDF header found": PDF 가 아니거나 잘린 파일
  if (/Failed to parse PDF document|No PDF header found|Invalid PDF/i.test(msg)) {
    return new Error('PDF로 읽을 수 없는 파일입니다. 파일이 손상됐거나 저장이 끝나지 않은 파일일 수 있습니다. PDF 보기 프로그램에서 열리는지 확인하고, 열리면 다시 저장해 넣으세요.');
  }
  // kordoc 렌더가 형식을 못 알아봄(unknown): 확장자는 한글인데 내용이 한글 문서가 아니다
  if (/렌더 미지원 형식\(unknown\)/.test(msg)) {
    return new Error('한글 문서로 읽을 수 없는 파일입니다. 파일이 손상됐거나 저장이 끝나지 않은 파일일 수 있습니다. 한글에서 열리는지 확인하고, 열리면 다시 저장해 넣으세요.');
  }
  // rhwp: HWP 묶음 파일 안에 머리 정보(FileHeader)가 없다
  if (/FileHeader 스트림 없음/.test(msg)) {
    return new Error('HWP 문서의 머리 정보가 없어 열 수 없습니다. 파일이 손상됐거나 HWP 문서가 아닐 수 있습니다. 한글에서 열리는지 확인하고, 열리면 다시 저장해 넣으세요.');
  }
  if (/end of central directory|Corrupted zip|invalid zip|is this a zip file/i.test(msg)) {
    return new Error('파일이 손상됐거나 이 형식의 파일이 아닙니다. 원본을 다시 받아 보거나 한글에서 다시 저장해 보세요.');
  }
  if (/unsupported image format/i.test(msg)) {
    return new Error('지원하지 않는 그림 형식입니다. PNG·JPG로 바꿔 다시 시도하세요.');
  }
  return new Error(cleanMessage(msg));
}

/** AI 공급자·네트워크 오류 → 할 일을 적은 한국어 (영어 원문 "fetch failed"·"401 {...}"·JSON 오류가 화면에 뜨지 않게) */
const AI_HINTS: Array<[RegExp, string]> = [
  [/fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET|socket hang up|other side closed/i, 'AI 서버에 연결하지 못했습니다. 설정 › AI 연결에서 주소를 확인하고, 기관 AI 서버나 Ollama가 켜져 있는지 보세요.'],
  [/TimeoutError|timed? ?out|ETIMEDOUT/i, 'AI 답이 너무 오래 걸려 멈췄습니다. 잠시 뒤 다시 시도하거나 더 짧은 문서로 해 보세요.'],
  // 모델 창을 넘은 글 (내장 AI "context size is too small", llama-server "exceeds the available context size", OpenAI context_length_exceeded, Anthropic "prompt is too long")
  [/context[_ ]length[_ ]exceeded|maximum context length|context size is too small|exceeds the available context|prompt is too long|input is too long for/i, 'AI 모델이 한 번에 받을 수 있는 글 길이를 넘었습니다. 지시·메모나 참고 문서를 줄여 다시 하거나, 설정 › AI 연결에서 더 긴 글을 받는 모델을 고르세요.'],
  // 상태 번호는 한글·숫자·줄표에 붙어 있으면 치지 않는다: 파일 이름의 숫자("제429회 회의록.docx"·"제2026-512호.hwpx")가
  // 문서 오류를 "AI 사용량 한도"·"AI 서버 오류"로 바꿔 놓는다
  // (영문에 붙은 수 "512MB"·"0x401" 도 상태 번호가 아니다)
  // 결제·크레딧 소진은 기다려도 안 풀린다 (아래 429·quota 보다 먼저: "잠시 뒤 다시"라고 하면 헛걸음)
  [/insufficient_quota|credit balance is too low|exceeded your current quota|billing/i, 'AI 사용 크레딧·결제 한도가 다 됐습니다. 기다려도 풀리지 않습니다. 그 AI 회사 누리집에서 결제·크레딧을 확인하거나, 설정 › AI 연결에서 다른 AI를 고르세요.'],
  [/(?<![가-힣\dA-Za-z-])(?:401|403)(?![가-힣\dA-Za-z-])|authentication_error|invalid[_ ]api[_ ]key|API key not valid|API_KEY_INVALID|unauthorized|permission_denied/i, 'AI 키가 맞지 않거나 권한이 없습니다. 설정 › AI 연결에서 키를 다시 넣으세요.'],
  // 모델 이름이 틀렸거나 그 계정에서 못 쓰는 모델 (Anthropic SDK 는 "404 {…not_found_error…}" 원문을 그대로 던진다)
  [/not_found_error|model[^.\n]{0,60}(?:not (?:be )?found|does not exist)|(?<![가-힣\dA-Za-z-])404(?![가-힣\dA-Za-z-])/i, 'AI 모델이나 주소를 찾을 수 없습니다. 설정 › AI 연결에서 모델 이름과 주소를 확인하세요.'],
  [/(?<![가-힣\dA-Za-z-])429(?![가-힣\dA-Za-z-])|rate[_ ]limit|quota/i, 'AI 사용량 한도에 걸렸습니다. 잠시 뒤 다시 시도하세요.'],
  [/(?<![가-힣\dA-Za-z-])5\d\d(?![가-힣\dA-Za-z-])|internal server error|bad gateway|service unavailable|overloaded/i, 'AI 서버가 오류를 냈습니다. 잠시 뒤 다시 시도하세요. 계속되면 기관 AI 서버 담당자에게 알리세요.'],
  [/SyntaxError|Unexpected token|in JSON at position|JSON을 찾지 못했습니다/i, 'AI 답을 읽지 못했습니다. 다시 시도하세요. 계속되면 설정에서 다른 모델을 고르세요.'],
];

export function toAiError(err: unknown): unknown {
  if (err instanceof DOMException && err.name === 'AbortError') return err;
  const msg = err instanceof Error ? `${err.name}: ${err.message} ${String((err as { cause?: unknown }).cause ?? '')}` : String(err);
  // 이미 한국어로 다듬은 안내(예: "AI가 아직 연결되지 않았습니다")는 그대로
  if (!/[a-zA-Z]{4,}/.test(err instanceof Error ? err.message : String(err))) return toUserError(err);
  const hint = AI_HINTS.find(([re]) => re.test(msg));
  return hint ? new Error(hint[1]) : toUserError(err);
}

/** 일괄 작업 결과에 담을 오류 문장 */
export function errorText(err: unknown): string {
  const e = toUserError(err);
  return e instanceof Error ? e.message : String(e);
}

/** 문서마다 AI 를 부르는 일의 오류 문장: 파일 오류는 errorText 그대로, 영어로 남는 것("fetch failed")만 AI 오류 표로.
 *  (AI 표를 먼저 보면 경로 속 숫자 폴더 "/404/" 가 "모델을 찾을 수 없습니다"가 된다) */
export function aiErrorText(err: unknown): string {
  const said = errorText(err);
  return /[가-힣]/.test(said) ? said : errorText(toAiError(err));
}

/** kordoc parse 실패 → 사람이 읽을 문장 */
export function parseFailure(r: { code?: string; error: string }, hadPassword = false): Error {
  switch (r.code) {
    case 'ENCRYPTED':
      return new Error(hadPassword ? '암호가 맞지 않습니다. 다시 확인하세요.' : '암호가 걸린 문서입니다. 암호를 넣고 다시 시도하세요.');
    case 'DRM_PROTECTED':
      return new Error('한컴 문서보안(DRM)이 걸린 문서라 열 수 없습니다. 보안을 푼 사본으로 다시 시도하세요.');
    case 'UNSUPPORTED_FORMAT':
      return new Error('지원하지 않는 파일 형식입니다. HWP·HWPX·PDF·워드·엑셀·파워포인트·그림 파일을 넣으세요.');
    case 'IMAGE_BASED_PDF':
      return new Error('글자 층이 없는 스캔 PDF입니다. 글자 읽기(OCR)를 켜고 다시 시도하세요.');
    case 'CORRUPTED':
      return new Error(DAMAGED);
    case 'FILE_NOT_FOUND':
      return new Error('파일을 찾을 수 없습니다. 경로가 맞는지 확인하세요.');
    case 'EMPTY_INPUT':
      return new Error('내용이 없는 빈 파일입니다. 저장이 끝나지 않았을 수 있으니 원본을 다시 받아 여세요.');
    case 'MISSING_DEPENDENCY':
      return new Error(MISSING_PART);
    default:
      // kordoc 4.24.82~ PDF 엔진이 열지 못한 PDF (까닭 없는 문장이라 할 일을 붙인 손상 안내로)
      if (/^PDF 파일을 읽을 수 없습니다\s*$/.test(r.error ?? '')) return new Error(DAMAGED);
      return new Error(MISSING_DEP.test(r.error ?? '') ? MISSING_PART : cleanMessage(r.error || '문서를 읽지 못했습니다.'));
  }
}
