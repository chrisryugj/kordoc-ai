/**
 * 인쇄 — 문서를 인쇄용 PDF 로 만든 뒤 OS 인쇄 큐에 넣는다.
 *
 * 흐름:
 *   1. PDF 만들기는 PDF 내보내기와 같은 경로(docToPdf): HWP·HWPX 는 rhwp 조판 그대로, PDF 는 그대로
 *      (종전엔 글로 바꿔 다시 찍어서 한글 서식이 날아갔다)
 *   2. 임시 폴더 kordoc-print/print-<난수>.pdf 저장
 *   3. Windows: PowerShell `Start-Process -Verb PrintTo` · macOS·리눅스: CUPS `lp`
 *
 * 함정:
 *   - PrintTo verb는 시스템 등록 PDF 핸들러(Adobe Reader/Edge 등)에 의존. 미설치 시 실패.
 *   - copies/duplex/color 등 세부 옵션은 PrintTo verb로 제어 불가 (드라이버 기본값 사용).
 *     세부 제어가 필요하면 SumatraPDF 같은 외부 도구나 Win32 EnumPrintProcessors 필요.
 *   - 임시 PDF는 인쇄 큐 투입 후 즉시 삭제하면 OS가 못 읽음. 지연 삭제 (윈도 10분, 그 밖 60초: tempPdfTtl).
 *
 * 참조: docs/archive/SPEC.md §2.1, §2.2 (v1 기획)
 */

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, stat, unlink } from 'node:fs/promises';
import { atomicWriteFile } from '../files/io.js';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import type { PrintPreset } from 'kordoc';
import { docToPdf } from '../export/index.js';
import { withBrowserSession } from '../export/chromium.js';
import { validatePath } from '../../infra/pathGuard.js';
import { logger } from '../../infra/logger.js';
import { progressScope, sendProgress } from '../../infra/progress.js';
import { errorText } from '../errors.js';
import { winTool } from '../../infra/win-tools.js';

const execFileAsync = promisify(execFile);

export interface PrintFilesParams {
  files: string[];
  printer?: string;
  preset?: PrintPreset;
  copies?: number;       // 현재 미사용 (드라이버 기본값) — UX 일관성 위해 시그니처만 유지
  duplex?: boolean;      // 동상
  color?: boolean;       // 동상
}

export interface PrintFailure {
  file: string;
  reason: string;
}

export interface PrintFilesResult {
  queued: number;
  jobIds: string[];
  failed: PrintFailure[];
  /** 다른 방식으로 그렸거나 다시 짠 문서 ("파일 이름: 알림") */
  warnings?: string[];
  /** 같은 알림을 파일 경로와 함께. 화면은 이것으로 줄을 찾는다: 다른 폴더의 같은 이름 파일 둘이면 이름으로는 두 줄에 같이 붙었다 */
  file_notes?: Array<{ path: string; note: string }>;
}

export interface Printer {
  name: string;
  isDefault: boolean;
  status: 'ready' | 'offline' | 'error';
  driver?: string;
}

const PRINT_TEMP_DIR = join(tmpdir(), 'kordoc-print');
/** 임시 PDF 를 지울 때까지. 윈도 PrintTo 는 PDF 프로그램을 띄우기만 하고 바로 돌아온다: 그 프로그램이 파일을 여는 것은 그 뒤이고,
 *  여러 문서를 보내면 한 창이 차례로 열어 뒤 문서는 1분을 넘겨 열 수 있다 → 지운 뒤 열면 빈 인쇄·"파일 없음". 그래서 넉넉히 10분.
 *  CUPS lp 는 돌아올 때 이미 파일을 인쇄 대기열로 옮겨 두어 1분이면 된다. 엔진이 그 전에 꺼지면 다음 인쇄 때 1시간 지난 것을 지운다 */
export const tempPdfTtl = (platform: NodeJS.Platform = process.platform) => (platform === 'win32' ? 10 * 60_000 : 60_000);

async function ensurePrintTempDir(): Promise<void> {
  await mkdir(PRINT_TEMP_DIR, { recursive: true });
  // 지우기 전에 엔진이 꺼져 못 지운 지난 인쇄 파일
  const cut = Date.now() - 3_600_000;
  for (const name of await readdir(PRINT_TEMP_DIR)) {
    const f = join(PRINT_TEMP_DIR, name);
    await stat(f).then((s) => (s.mtimeMs < cut ? unlink(f) : undefined)).catch(() => {});
  }
}

// PowerShell 은 ‘ ’ ‚ ‛ 도 작은따옴표로 읽는다 — 파일 이름·프린터 이름을 명령 글에 엮지 않고 환경 변수로 넘긴다(명령은 고정 글)
const PS_PRINT = [
  // 프린터를 고르지 않았으면 Print(기본 프린터). PrintTo 에 빈 프린터 이름을 주면 받는 프로그램에 따라 실패하거나 엉뚱한 곳으로 갔다
  '$a = @{ FilePath = $env:KORDOC_PRINT_FILE; Verb = $(if ($env:KORDOC_PRINTER) { "PrintTo" } else { "Print" }); WindowStyle = "Hidden" }',
  // PrintTo 는 인자를 빈칸으로 나눠 %2 에 넣는다 — "HP LaserJet 4000" 같은 이름이 첫 낱말만 가지 않게 큰따옴표로 감싼다
  'if ($env:KORDOC_PRINTER) { $a.ArgumentList = \'"\' + $env:KORDOC_PRINTER + \'"\' }',
  'Start-Process @a',
].join('; ');

/** 인쇄·프린터 목록 명령의 제한 시간 — 대기열이 막히거나 드라이버가 매달린 PC 에서 그 파일에 멈춰 다음으로 넘어가지 않았다 */
const PRINT_CMD_MS = 60_000;

async function shellPrint(pdfPath: string, printer: string | undefined, signal: AbortSignal): Promise<void> {
  const env: NodeJS.ProcessEnv = { ...process.env, KORDOC_PRINT_FILE: pdfPath };
  if (printer) env.KORDOC_PRINTER = printer;
  else delete env.KORDOC_PRINTER;
  await execFileAsync(winTool('powershell'), ['-NoProfile', '-NonInteractive', '-Command', PS_PRINT], {
    windowsHide: true,
    env,
    timeout: PRINT_CMD_MS,
    signal,
  });
}

async function scheduleTempCleanup(pdfPath: string): Promise<void> {
  setTimeout(() => {
    unlink(pdfPath).catch((e) => logger.warn(`[print] 임시 PDF 삭제 실패: ${basename(pdfPath)} (${errorText(e)})`));
  }, tempPdfTtl()).unref?.();
}

export async function printFiles(
  params: PrintFilesParams,
  signal: AbortSignal,
): Promise<PrintFilesResult> {
  if (!Array.isArray(params.files) || params.files.length === 0) {
    throw new Error('인쇄할 파일이 없습니다. 파일을 고른 뒤 다시 시도하세요.');
  }
  await ensurePrintTempDir();
  // 이 인쇄의 PDF 만들기는 브라우저 하나를 같이 쓴다 (파일마다 띄우면 다섯 파일에 2.36초, 한 번이면 0.48초)
  return withBrowserSession(() => printEach(params, signal));
}

async function printEach(params: PrintFilesParams, signal: AbortSignal): Promise<PrintFilesResult> {
  const failed: PrintFailure[] = [];
  const jobIds: string[] = [];
  const warnings: string[] = [];
  const fileNotes: Array<{ path: string; note: string }> = [];

  for (let i = 0; i < params.files.length; i++) {
    signal.throwIfAborted();
    // 끝난 파일마다 결과를 알린다: 중간에 멈추면 응답이 없어, 이것이 없으면 이미 프린터로 간 문서가 화면에 "대기"로 남아 또 보내게 된다
    // 수는 끝낸 파일 수 (끝난 파일 알림만 i+1): 시작할 때 i+1 이면 마지막 문서를 만드는 내내 100%로 보였다
    const step = { current: i, total: params.files.length, message: `${basename(params.files[i])} 프린터로 보내는 중 (${i + 1}/${params.files.length})` };
    const done = (reason?: string) => sendProgress({ ...step, current: i + 1, item: { path: params.files[i], ok: !reason, ...(reason ? { error: reason } : {}) } });
    sendProgress(step);
    let safePath: string;
    try {
      safePath = validatePath(params.files[i]);
    } catch (e) {
      failed.push({ file: params.files[i], reason: e instanceof Error ? e.message : String(e) });
      done(failed[failed.length - 1].reason);
      continue;
    }

    let pdfPath: string | undefined;
    try {
      const notes: string[] = [];
      // 문서 안 쪽 진행(PDF 만드는 중 n쪽)은 파일 단계 안에서: 파일 수는 그대로 두고 글만 덧붙는다 (밖에서 내면 "파일 n/m" 을 n쪽/0 으로 덮었다)
      const pdfBuf = await progressScope.run(step, () => docToPdf(safePath, signal, (w) => notes.push(w)));
      // 임시 이름은 ASCII 로만(원래 이름은 인쇄 대기열에 보일 필요가 없다). 요청마다 겹치지 않게 난수로: 시각·차례로 지으면
      // 함께 도는 두 인쇄(doc 차선은 둘씩)가 같은 이름을 골라 한쪽이 남의 문서를 인쇄하고 지웠다
      const pdfName = `print-${randomUUID()}.pdf`;
      pdfPath = join(PRINT_TEMP_DIR, pdfName);
      await atomicWriteFile(pdfPath, pdfBuf);

      if (process.platform === 'win32') {
        await shellPrint(pdfPath, params.printer, signal);
        jobIds.push(pdfPath);
      } else {
        const { stdout } = await execFileAsync('lp', lpArgs(pdfPath, params.printer), { env: { ...process.env, LANG: 'C', LC_ALL: 'C' }, timeout: PRINT_CMD_MS, signal });
        jobIds.push(/request id is (\S+)/.exec(stdout)?.[1] ?? pdfPath);
      }
      void scheduleTempCleanup(pdfPath);
      warnings.push(...notes.map((w) => `${basename(safePath)}: ${w}`));
      fileNotes.push(...notes.map((note) => ({ path: params.files[i], note })));
      done();
    } catch (e) {
      // 못 보낸 인쇄의 임시 PDF(문서 내용 그대로)를 다음 인쇄 때까지 임시 폴더에 남기지 않는다
      if (pdfPath) await unlink(pdfPath).catch(() => undefined);
      // 멈춘 것은 실패가 아니다
      if (signal.aborted) throw e;
      // 로그에는 파일 이름만 (MCP 엔진의 stderr 는 AI 프로그램 로그에 남는다). 명령줄 오류 원문에도 경로가 들어 다듬은 문장으로
      logger.warn(`[print_files] 실패 ${basename(safePath)}: ${errorText(e)}`);
      // 화면엔 명령줄 원문 대신 할 일을 (기본 PDF 프로그램이 인쇄를 못 받는 PC 가 많다)
      failed.push({ file: safePath, reason: printFailReason(e) });
      done(failed[failed.length - 1].reason);
    }
  }

  return { queued: jobIds.length, jobIds, failed, ...(warnings.length ? { warnings, file_notes: fileNotes } : {}) };
}

/** 인쇄 명령 실패를 할 일로: lp(LANG=C) 의 흔한 까닭은 따로 알린다 (모두 "PDF로 저장" 으로 뭉치면 기본 프린터만 정하면 될 일을 놓친다) */
export function printFailReason(e: unknown): string {
  const s = String(e);
  if (/No default destination/i.test(s)) return '기본 프린터가 정해져 있지 않습니다. 인쇄 창에서 프린터를 고르거나 시스템 설정에서 기본 프린터를 정하세요.';
  if (/does not exist|Unknown destination|No such destination/i.test(s)) return '고른 프린터를 찾을 수 없습니다. 프린터 목록을 새로 읽어 다시 고르세요.';
  if (/not accepting jobs|is not accepting/i.test(s)) return '프린터가 인쇄를 받지 않는 상태입니다. 시스템 설정의 프린터 대기열에서 다시 켜세요.';
  return /Command failed|powershell|Start-Process|lp:/i.test(s) ? '프린터로 보내지 못했습니다. PDF로 저장한 뒤 PDF 프로그램에서 인쇄하세요.' : errorText(e);
}

// Get-Printer PrinterStatus 코드 (CIM_Printer.PrinterStatus)
//   1=Other 2=Unknown 3=Idle/Normal 4=Printing 5=Warmup 6=Stopped 7=Offline
function mapPrinterStatus(raw: unknown): Printer['status'] {
  if (typeof raw === 'number') {
    if (raw === 3 || raw === 4 || raw === 5) return 'ready';
    if (raw === 7) return 'offline';
    return 'error';
  }
  if (typeof raw === 'string') {
    const lower = raw.toLowerCase();
    if (lower === 'normal' || lower === 'idle' || lower === 'printing') return 'ready';
    if (lower === 'offline') return 'offline';
    return 'error';
  }
  return 'error';
}

/** CUPS lp 인자 — 프린터를 안 고르면 기본 프린터 */
export function lpArgs(pdfPath: string, printer?: string): string[] {
  return [...(printer ? ['-d', printer] : []), '--', pdfPath];
}

/** `LANG=C lpstat -p -d` 출력 → 프린터 목록 */
export function parseLpstat(out: string): Printer[] {
  const def = /system default destination:\s*(\S+)/.exec(out)?.[1];
  return [...out.matchAll(/^printer (\S+) (?:is (\w+)|(disabled))/gm)].map((m) => ({
    name: m[1],
    isDefault: m[1] === def,
    status: m[3] ? 'offline' : m[2] === 'idle' || m[2] === 'printing' ? 'ready' : 'error',
  }));
}

export async function listPrinters(): Promise<Printer[]> {
  if (process.platform !== 'win32') {
    // 프린터가 하나도 없으면 lpstat 이 0 이 아닌 종료 코드를 낸다 → 빈 목록
    const r = await execFileAsync('lpstat', ['-p', '-d'], { env: { ...process.env, LANG: 'C', LC_ALL: 'C' }, timeout: PRINT_CMD_MS }).catch((e: { stdout?: string }) => ({ stdout: e.stdout ?? '' }));
    return parseLpstat(r.stdout);
  }

  // Get-CimInstance Win32_Printer 가 default/share/status 정보 모두 제공
  // 출력은 UTF-8 로 받는다. 안 맞추면 PowerShell 이 시스템 코드 페이지(949)로 내보내 한글 프린터 이름이 깨지고,
  // 깨진 이름으로 인쇄를 보내 "없는 프린터"가 된다
  const ps =
    '[Console]::OutputEncoding=[Text.Encoding]::UTF8; ' +
    'Get-CimInstance Win32_Printer | ' +
    'Select-Object Name, Default, PrinterStatus, DriverName | ConvertTo-Json -Compress';

  // 실패하면 오류에 PowerShell 명령줄 원문이 들어 있다 → 기록에만 남기고 화면엔 할 일만
  const { stdout } = await execFileAsync(
    winTool('powershell'),
    ['-NoProfile', '-NonInteractive', '-Command', ps],
    { windowsHide: true, maxBuffer: 4 * 1024 * 1024, timeout: PRINT_CMD_MS },
  ).catch((e: unknown) => {
    logger.warn(`[list_printers] 실패: ${e instanceof Error ? e.message : String(e)}`);
    throw new Error('프린터 목록을 읽지 못했습니다. 잠시 뒤 다시 열어 보고, 그래도 안 되면 윈도 설정의 "프린터 및 스캐너"에서 프린터가 보이는지 확인하세요.');
  });

  const trimmed = stdout.trim();
  if (!trimmed) return [];

  let raw: unknown;
  try {
    raw = JSON.parse(trimmed);
  } catch (e) {
    logger.warn(`[list_printers] JSON 파싱 실패: ${(e as Error).message}`);
    return [];
  }

  const arr = Array.isArray(raw) ? raw : [raw];
  return arr
    .filter((p): p is Record<string, unknown> => typeof p === 'object' && p !== null)
    .map((p) => ({
      name: String(p.Name ?? ''),
      isDefault: Boolean(p.Default),
      status: mapPrinterStatus(p.PrinterStatus),
      driver: typeof p.DriverName === 'string' ? p.DriverName : undefined,
    }))
    .filter((p) => p.name.length > 0);
}
