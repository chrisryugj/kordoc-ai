/** print 모듈 + read_batch_manifest RPC — Phase 2 W2 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtemp, writeFile, rm, mkdir, utimes } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// 인쇄용 PDF 만들기 mock — 실제로는 PDF 내보내기와 같은 docToPdf (HWP·HWPX 는 rhwp 조판)
const mockDocToPdf = vi.fn();
vi.mock('../src/core/export/index.js', () => ({
  docToPdf: (...args: unknown[]) => mockDocToPdf(...args),
}));

// child_process mock — Start-Process 실제 실행 차단
const mockExecFile = vi.fn();
let printerListFails = false;
vi.mock('node:child_process', () => ({
  execFile: (cmd: string, args: string[], opts: unknown, cb: unknown) => {
    // promisified execFile callback 시그니처: (err, {stdout, stderr})
    // 실제 호출은 promisify(execFile) 형태이므로 callback 마지막 인자로 옴
    const callback = typeof opts === 'function' ? opts : cb;
    mockExecFile(cmd, args, typeof opts === 'function' ? undefined : opts);
    if (typeof callback === 'function') {
      // listPrinters 의 stdout 시뮬레이션
      const last = args[args.length - 1] ?? '';
      if (last.includes('Get-CimInstance Win32_Printer') && printerListFails) {
        // execFile 실패 오류는 명령줄 원문을 담는다
        (callback as (e: unknown, r: unknown) => void)(Object.assign(new Error(`Command failed: ${cmd} ${args.join(' ')}\nGet-CimInstance : Access denied`), { code: 1 }), { stdout: '', stderr: 'Access denied' });
      } else if (last.includes('Get-CimInstance Win32_Printer')) {
        const stdout = JSON.stringify([
          { Name: 'Microsoft Print to PDF', Default: true, PrinterStatus: 3, DriverName: 'PDF' },
          { Name: 'OfflinePrinter', Default: false, PrinterStatus: 7, DriverName: 'X' },
        ]);
        (callback as (e: unknown, r: unknown) => void)(null, { stdout, stderr: '' });
      } else {
        (callback as (e: unknown, r: unknown) => void)(null, { stdout: '', stderr: '' });
      }
    }
    return { kill: vi.fn() };
  },
}));

// logger mock (stdout 오염 방지)
vi.mock('../src/infra/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { printFiles, listPrinters, tempPdfTtl } from '../src/core/print/index.js';

let tmp: string;
const originalPlatform = process.platform;

beforeEach(async () => {
  vi.clearAllMocks();
  tmp = await mkdtemp(join(tmpdir(), 'kordoc-print-test-'));
  Object.defineProperty(process, 'platform', { value: 'win32' });
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
  Object.defineProperty(process, 'platform', { value: originalPlatform });
});

describe('printFiles', () => {
  it('단일 파일 → docToPdf(조판 그대로) → PrintTo 호출', async () => {
    const file = join(tmp, 'sample.hwpx');
    await writeFile(file, 'dummy');

    mockDocToPdf.mockResolvedValue(Buffer.from('%PDF-1.4 stub'));

    const result = await printFiles({ files: [file], printer: 'Test Printer' }, new AbortController().signal);

    expect(result.queued).toBe(1);
    expect(result.failed).toEqual([]);
    expect(result.jobIds[0]).toMatch(/kordoc-print/);
    // 셋째 인자: 다른 방식으로 그리거나 다시 짰을 때 알림을 받는 함수 (결과 warnings)
    expect(mockDocToPdf).toHaveBeenCalledWith(file, expect.anything(), expect.any(Function));
    // execFile 가 PowerShell Start-Process 명령으로 호출됨
    // 이름만이 아니라 윈도 폴더의 절대 경로로 띄운다 (작업 폴더에 놓인 같은 이름 파일이 실행되지 않게)
    expect(mockExecFile).toHaveBeenCalledWith(expect.stringMatching(/\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i), expect.arrayContaining(['-NoProfile', '-NonInteractive', '-Command']), expect.anything());
    const command = mockExecFile.mock.calls[0][1].at(-1) as string;
    expect(command).toContain('Start-Process');
    expect(command).toContain('PrintTo');
    // 프린터·파일 이름은 명령 글이 아니라 환경 변수로
    expect(command).not.toContain('Test Printer');
    const env = (mockExecFile.mock.calls[0][2] as { env: NodeJS.ProcessEnv }).env;
    expect(env.KORDOC_PRINTER).toBe('Test Printer');
    expect(env.KORDOC_PRINT_FILE).toMatch(/kordoc-print/);
  });

  it('인쇄 명령에 제한 시간과 멈춤을 건다 (대기열이 막힌 PC 에서 그 파일에 매달려 멈춤도 안 먹지 않게)', async () => {
    const file = join(tmp, '대기열.hwpx');
    await writeFile(file, 'dummy');
    mockDocToPdf.mockResolvedValue(Buffer.from('%PDF-1.4 stub'));
    const ac = new AbortController();
    await printFiles({ files: [file] }, ac.signal);
    const opts = mockExecFile.mock.calls[0][2] as { timeout?: number; signal?: AbortSignal };
    expect(opts.timeout).toBeGreaterThan(0);
    expect(opts.signal).toBe(ac.signal);
    await listPrinters();
    expect((mockExecFile.mock.calls.at(-1)![2] as { timeout?: number }).timeout).toBeGreaterThan(0);
  });

  it('파일 이름의 굽은 따옴표(‘ ’)가 PowerShell 명령에 들어가지 않는다', async () => {
    const file = join(tmp, '회의’;calc;#.hwpx');
    await writeFile(file, 'dummy');
    mockDocToPdf.mockResolvedValue(Buffer.from('%PDF-1.4 stub'));
    const result = await printFiles({ files: [file] }, new AbortController().signal);
    expect(result.queued).toBe(1);
    const [, args, opts] = mockExecFile.mock.calls[0] as [string, string[], { env: NodeJS.ProcessEnv }];
    expect(args.at(-1)).not.toMatch(/calc|’/);
    // 임시 이름은 ASCII 난수 (49차: 시각·차례로 지으면 함께 도는 두 인쇄가 같은 이름을 골랐다)
    expect(opts.env.KORDOC_PRINT_FILE).toMatch(/print-[0-9a-f-]{36}\.pdf$/);
    expect(opts.env.KORDOC_PRINTER).toBeUndefined();
  });

  it('PDF 만들기 실패 시 failed 에 추가하고 다른 파일은 계속 처리', async () => {
    const ok = join(tmp, 'ok.hwpx');
    const bad = join(tmp, 'bad.hwpx');
    await Promise.all([writeFile(ok, 'a'), writeFile(bad, 'b')]);

    mockDocToPdf.mockImplementation(async (path: string) => {
      if (path.endsWith('bad.hwpx')) throw new Error('깨진 파일');
      return Buffer.from('pdf');
    });

    const result = await printFiles({ files: [ok, bad] }, new AbortController().signal);

    expect(result.queued).toBe(1);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0].reason).toContain('깨진');
  });

  it('프린터로 못 보내면 문서가 든 임시 PDF 를 바로 지운다 (다음 인쇄까지 남기지 않는다)', async () => {
    const file = join(tmp, '개인정보.hwpx');
    await writeFile(file, 'x');
    mockDocToPdf.mockResolvedValue(Buffer.from('%PDF-1.4 stub'));
    mockExecFile.mockImplementationOnce(() => { throw new Error('Command failed: powershell Start-Process'); });
    const result = await printFiles({ files: [file] }, new AbortController().signal);
    expect(result.queued).toBe(0);
    expect(result.failed[0].reason).toMatch(/PDF로 저장한 뒤/);
    const pdf = (mockExecFile.mock.calls[0][2] as { env: NodeJS.ProcessEnv }).env.KORDOC_PRINT_FILE!;
    expect(pdf).toMatch(/kordoc-print/);
    expect(existsSync(pdf)).toBe(false);
  });

  it('파일이 없으면 안내 오류', async () => {
    await expect(
      printFiles({ files: [] }, new AbortController().signal),
    ).rejects.toThrow(/인쇄할 파일이 없습니다/);
  });

  it('AbortSignal 발화 시 throw', async () => {
    const file = join(tmp, 'a.hwpx');
    await writeFile(file, 'x');
    const ac = new AbortController();
    ac.abort();
    await expect(printFiles({ files: [file] }, ac.signal)).rejects.toThrow();
  });
});

describe('listPrinters', () => {
  it('CIM 결과를 파싱하여 Printer[] 반환', async () => {
    const printers = await listPrinters();
    expect(printers).toHaveLength(2);
    expect(printers[0]).toEqual({
      name: 'Microsoft Print to PDF',
      isDefault: true,
      status: 'ready',
      driver: 'PDF',
    });
    expect(printers[1].status).toBe('offline');
  });

  it('목록을 못 읽으면 명령줄 원문 대신 한국어 안내 (8차 LOW 13)', async () => {
    printerListFails = true;
    try {
      const err = await listPrinters().then(() => null, (e: Error) => e);
      expect(err?.message).toMatch(/프린터 목록을 읽지 못했습니다/);
      expect(err?.message).not.toMatch(/Command failed|powershell|Get-CimInstance|Access denied/i);
    } finally {
      printerListFails = false;
    }
  });
});

describe('인쇄용 임시 PDF 지우기 (8차 LOW 13)', () => {
  it('윈도는 PDF 프로그램이 늦게 열어도 되게 10분 뒤에 지운다 (1분 뒤에는 남아 있음)', async () => {
    const file = join(tmp, 'late.hwpx');
    await writeFile(file, 'x');
    mockDocToPdf.mockResolvedValue(Buffer.from('%PDF-1.4 stub'));
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      const result = await printFiles({ files: [file] }, new AbortController().signal);
      const pdf = result.jobIds[0];
      vi.advanceTimersByTime(61_000);
      await new Promise((r) => setImmediate(r));
      expect(existsSync(pdf)).toBe(true);
      vi.advanceTimersByTime(10 * 60_000);
      // 지우기는 비동기 unlink 라 느린 CI(Windows)에서는 몇 바퀴로 모자랐다: 지워질 때까지 기다린다
      await vi.waitFor(() => expect(existsSync(pdf)).toBe(false), { timeout: 5_000, interval: 20 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('CUPS(lp)는 넘길 때 대기열로 옮겨 두어 1분', () => {
    expect(tempPdfTtl('win32')).toBe(600_000);
    expect(tempPdfTtl('linux')).toBe(60_000);
    expect(tempPdfTtl('darwin')).toBe(60_000);
  });
});

// ── read_batch_manifest 테스트는 RPC 라우터를 거치므로 별도 ──
describe('read_batch_manifest (RPC)', () => {
  it('manifest 파일 읽기 + 검증', async () => {
    // manifest 는 OS tmpdir 하위에서만 읽도록 강제 — 실제 tmpdir 사용
    const ts = Date.now();
    const manifestPath = join(tmpdir(), `kordoc-batch-${ts}.json`);
    await writeFile(manifestPath, JSON.stringify({
      action: 'convert_md',
      files: [join(tmp, 'a.hwpx'), join(tmp, 'b.hwpx')],
      created_at: '2026-04-29T00:00:00Z',
    }));

    try {
      const { RpcRouter } = await import('../src/rpc/router.js');
      const { registerAllMethods } = await import('../src/rpc/methods/index.js');
      const router = new RpcRouter();
      registerAllMethods(router);

      const response = await router.dispatch('read_batch_manifest', { path: manifestPath });
      expect(response.error).toBeUndefined();
      expect(response.result).toEqual(expect.objectContaining({
        action: 'convert_md',
        files: expect.arrayContaining([expect.stringMatching(/a\.hwpx$/), expect.stringMatching(/b\.hwpx$/)]),
      }));
    } finally {
      await rm(manifestPath, { force: true });
    }
  });

  it('지난 목록은 TEMP 만이 아니라 앱(Rust)이 쓰는 TMP 에서도 치운다', async () => {
    const other = await mkdtemp(join(tmpdir(), 'kordoc-tmp-env-'));
    const stale = join(other, 'kordoc-batch-1.json');
    await writeFile(stale, '{"action":"x","files":[]}');
    const old = new Date(Date.now() - 60 * 60_000);
    await utimes(stale, old, old);
    const manifestPath = join(tmpdir(), `kordoc-batch-${Date.now()}.json`);
    await writeFile(manifestPath, JSON.stringify({ action: 'convert_md', files: [] }));
    const prev = process.env.TMP;
    process.env.TMP = other;
    try {
      const { RpcRouter } = await import('../src/rpc/router.js');
      const { registerAllMethods } = await import('../src/rpc/methods/index.js');
      const router = new RpcRouter();
      registerAllMethods(router);
      expect((await router.dispatch('read_batch_manifest', { path: manifestPath })).error).toBeUndefined();
      expect(existsSync(stale)).toBe(false);
    } finally {
      if (prev === undefined) delete process.env.TMP; else process.env.TMP = prev;
      await rm(manifestPath, { force: true });
      await rm(other, { recursive: true, force: true });
    }
  });

  it('파일명 패턴이 다르면 거부', async () => {
    const bad = join(tmpdir(), 'random.json');
    await writeFile(bad, '{"action":"x","files":[]}');

    try {
      const { RpcRouter } = await import('../src/rpc/router.js');
      const { registerAllMethods } = await import('../src/rpc/methods/index.js');
      const router = new RpcRouter();
      registerAllMethods(router);

      const response = await router.dispatch('read_batch_manifest', { path: bad });
      expect(response.result).toBeUndefined();
      expect(response.error?.message).toMatch(/허용되지 않은/);
    } finally {
      await rm(bad, { force: true });
    }
  });
});
