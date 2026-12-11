/** Chromium(Edge·Chrome) 으로 HTML → PDF — kordoc 과 같은 탐지 순서·같은 잠금(스크립트 끔, data: 외 요청 차단) */

import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { logger } from '../../infra/logger.js';

export function findBrowser(): string | null {
  return findBrowsers()[0] ?? null;
}

/** 깔린 브라우저 모두, 쓸 차례대로 (환경변수로 준 것이 맨 앞). 앞의 것을 띄우지 못하면(기관 정책이 Edge 의 머리 없는 실행을 막음 등) 다음 것으로 */
export function findBrowsers(): string[] {
  const env = process.env.PUPPETEER_EXECUTABLE_PATH;
  const pf = process.env.ProgramFiles ?? 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
  const local = process.env.LOCALAPPDATA ?? '';
  const candidates = process.platform === 'win32'
    ? [
        join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        ...(local ? [join(local, 'Google', 'Chrome', 'Application', 'chrome.exe')] : []),
      ]
    : process.platform === 'darwin'
      // 관리자 권한이 없는 맥은 브라우저를 ~/Applications 에 깐다 (그 자리를 안 보면 PDF 만들기가 "Edge·Chrome 필요"로 끝났다)
      ? ['/Applications', join(homedir(), 'Applications')].flatMap((d) => [join(d, 'Google Chrome.app/Contents/MacOS/Google Chrome'), join(d, 'Microsoft Edge.app/Contents/MacOS/Microsoft Edge')])
      : ['/usr/bin/google-chrome', '/usr/bin/chromium-browser', '/usr/bin/chromium', '/usr/bin/microsoft-edge'];
  return [...new Set([...(env ? [env] : []), ...candidates])].filter((p) => existsSync(p));
}

export const NO_BROWSER = 'PDF로 내보내려면 Microsoft Edge나 Chrome이 필요합니다. 둘 중 하나를 설치한 뒤 다시 시도하세요.';
/** 브라우저는 깔려 있는데 하나도 띄우지 못했다 (기관 정책이 화면 없는 실행을 막은 PC 에 "설치하세요"라고 했다) */
export const BROWSER_BLOCKED = 'PDF를 만드는 데 쓰는 Edge·Chrome을 띄우지 못했습니다. 기관 보안 정책이 화면 없는 실행을 막았을 수 있습니다. 기관 정보통신 담당자에게 문의하거나, 한글·워드에서 PDF로 저장하세요.';
/** 띄운 브라우저가 쪽을 찍다 멈췄다 */
export const BROWSER_FAILED = 'PDF를 만드는 브라우저(Edge·Chrome)가 쪽을 찍다 멈췄습니다. 다시 시도하고, 같은 일이 되풀이되면 앱을 다시 켜세요.';

/** 브라우저 탓의 실패: 조판(글·쪽) 탓이 아니라 다른 조판(rhwp)으로 다시 그려도 같은 브라우저로 찍으니 대체 길로 넘기지 않는다 */
export class BrowserError extends Error {}

/** 브라우저에 시키는 일 하나. 실패는 BrowserError 로 (원문은 로그에만) */
async function inBrowser<T>(step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (err) {
    if (err instanceof BrowserError) throw err;
    logger.warn(`[pdf] 브라우저 오류: ${err instanceof Error ? err.message : err}`);
    throw new BrowserError(BROWSER_FAILED, { cause: err });
  }
}

/** 쪽 묶음 하나의 크기 상한 — 전 쪽을 한 번에 setContent 하면 큰 문서(사진·수백 쪽)는 CDP 메시지 한도를 넘어
 *  "Target closed" 로 실패하고 메모리를 4~5GB 쓴다. 묶음마다 PDF 로 찍어 pdf-lib 으로 잇는다 */
const CHUNK_CHARS = 12 * 1024 * 1024;

/** 브라우저 임시 프로필. 엔진이 PDF 를 만들다 강제로 꺼지면 남으므로, 한 시간 넘은 것은 다음에 띄울 때 지운다 */
const PROFILE_PREFIX = 'kordoc-ai-chrome-';
function sweepProfiles() {
  const cut = Date.now() - 3_600_000;
  for (const name of readdirSync(tmpdir())) {
    if (!name.startsWith(PROFILE_PREFIX)) continue;
    const dir = join(tmpdir(), name);
    try { if (statSync(dir).mtimeMs < cut) rmSync(dir, { recursive: true, force: true }); } catch { /* 다른 엔진이 쓰는 중 */ }
  }
}

const NO_SANDBOX = ['--no-sandbox', '--disable-setuid-sandbox'];

/** 샌드박스를 켜고 띄울 것인가 — kordoc 과 같은 조건(리눅스 root 는 샌드박스가 뜨지 않는다, 환경변수로 끌 수 있다) */
export function sandboxWanted(env: NodeJS.ProcessEnv = process.env, rootLinux = process.platform === 'linux' && process.getuid?.() === 0): boolean {
  return env.KORDOC_CHROMIUM_NO_SANDBOX !== '1' && !rootLinux;
}

/** 이 브라우저가 쪽을 그릴 수 있는가 (샌드박스 렌더러가 막힌 PC 는 빈 쪽도 못 그린다) */
async function canRender(browser: import('puppeteer-core').Browser, signal?: AbortSignal): Promise<boolean> {
  const probe = (async () => {
    const page = await browser.newPage();
    await page.setContent('<!doctype html><p>.</p>', { waitUntil: 'load', timeout: 20_000 });
    await page.close();
    return true;
  })().catch(() => false);
  // 렌더러가 죽지 않고 매달리는 PC 도 있다(새 쪽 만들기에는 제한 시간이 없다) → 통틀어 20초
  return Promise.race([probe, new Promise<boolean>((done) => {
    setTimeout(() => done(false), 20_000).unref();
    signal?.addEventListener('abort', () => done(false), { once: true });
  })]);
}

/** 띄우는 동안(길면 90초) 멈추면 기다리지 않는다 — 뒤늦게 뜬 브라우저는 닫는다 */
function untilAbort<T extends { close(): Promise<unknown> }>(launching: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return launching;
  return new Promise<T>((resolve, reject) => {
    const stop = () => {
      reject(signal.reason);
      void launching.then((b) => b.close()).catch(() => undefined);
    };
    signal.addEventListener('abort', stop, { once: true });
    launching.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

/** 샌드박스를 켠 채로는 이 PC 에서 쪽을 못 그렸다 (이 실행 동안 기억) */
let sandboxBlocked = false;
/** 샌드박스를 켜도 꺼도 띄우지 못한 브라우저 (이 실행 동안 기억: 다음부터는 다른 후보를 먼저) */
const unusable = new Set<string>();

export async function pagesToPdf(pages: AsyncIterable<{ svg: string; width: number; height: number }>, onPage?: (n: number) => void, signal?: AbortSignal): Promise<Uint8Array> {
  return withBrowser(signal, (browser) => printPages(browser, pages, onPage));
}

/** 다시 짠 HTML(글·워드·엑셀 문서) → A4 PDF. 쪽 그림과 같은 브라우저 고르기·잠금(스크립트 끔, data: 외 요청 차단).
 *  kordoc 의 PDF 만들기는 첫 후보 하나만 띄우고 샌드박스를 늘 켜서, 한글 PDF 는 되는데 워드·글 PDF 만 "Edge·Chrome 필요"로 끝났다 */
export async function htmlToPdf(html: string, signal?: AbortSignal, assets?: string): Promise<Uint8Array> {
  // 그림 폴더(assets)를 주면 HTML 도 그 폴더에 써서 파일 주소로 연다: 그림은 그 폴더의 파일만 받는다(그 밖의 파일·주소는 막는다)
  const page = assets ? join(assets, 'page.html') : '';
  if (page) await writeFile(page, html);
  const inAssets = (url: string) => {
    if (!assets || !/^file:/i.test(url)) return false;
    try { return fileURLToPath(url).startsWith(assets + sep); } catch { return false; }
  };
  return withBrowser(signal, (browser) => inBrowser(async () => {
    const tab = await browser.newPage();
    // 묶음 안에서는 브라우저를 같이 쓴다: 다 쓴 탭은 닫는다 (문서 하나를 다 든 탭이 파일마다 쌓였다)
    try {
      await tab.setJavaScriptEnabled(false);
      await tab.setRequestInterception(true);
      tab.on('request', (req) => void (/^(?:data|about):/i.test(req.url()) || inAssets(req.url()) ? req.continue() : req.abort()));
      if (page) await tab.goto(pathToFileURL(page).href, { waitUntil: 'load', timeout: 300_000 });
      else await tab.setContent(html, { waitUntil: 'load', timeout: 300_000 });
      return new Uint8Array(await tab.pdf({ format: 'A4', printBackground: true, timeout: 600_000 }));
    } finally {
      await tab.close().catch(() => undefined);
    }
  }));
}

/** 그림 파일을 둘 임시 폴더를 만들어 run 에 넘기고 끝나면 지운다. 사진을 data URI 로 HTML 하나에 넣으면 사진 20MB 에 1.9GB 였다
 *  (글자열·브라우저로 보내는 메시지·브라우저 안에서 몇 벌씩). 엔진이 도중에 꺼져 남은 것은 브라우저 프로필처럼 한 시간 뒤 다음 PDF 때 지운다 */
export async function withAssetDir<T>(run: (dir: string) => Promise<T>): Promise<T> {
  sweepProfiles();
  const dir = mkdtempSync(join(tmpdir(), `${PROFILE_PREFIX}img-`));
  try {
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
}

/** 쓸 차례의 첫 브라우저 (앞서 못 띄운 것은 뒤로). 대체 렌더(kordoc renderDocument)에 넘긴다 */
export function preferredBrowser(): string | undefined {
  const found = findBrowsers();
  return found.find((p) => !unusable.has(p)) ?? found[0];
}

type Browser = import('puppeteer-core').Browser;
/** 띄운 브라우저와 그 임시 프로필 폴더 */
interface Launched { browser: Browser; profile: string }

async function closeBrowser(l: Launched): Promise<void> {
  await l.browser.close().catch(() => undefined);
  await rm(l.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}

/** 한 묶음(인쇄 여러 파일·합본) 동안 같이 쓰는 브라우저 */
const session = new AsyncLocalStorage<{ open?: Promise<Launched> }>();

/** run 안의 PDF 만들기는 브라우저 하나를 같이 쓴다: 처음 쓸 때 띄우고 run 이 끝나면 닫는다.
 *  파일마다 띄우면 다섯 파일에 2.36초(한 번 띄우면 0.48초)였다. 못 띄웠으면 그 실패를 다음 파일에도 그대로 (같은 띄우기를 파일마다 기다리지 않게) */
export async function withBrowserSession<T>(run: () => Promise<T>): Promise<T> {
  if (session.getStore()) return run();
  const box: { open?: Promise<Launched> } = {};
  try {
    return await session.run(box, run);
  } finally {
    const l = await box.open?.catch(() => null);
    if (l) await closeBrowser(l);
  }
}

/** 브라우저를 run 에 넘긴다: 묶음 안이면 같이 쓰는 브라우저(죽었으면 새로), 아니면 띄우고 끝나면 닫는다. 멈추면 브라우저를 닫음 */
async function withBrowser<T>(signal: AbortSignal | undefined, run: (browser: Browser) => Promise<T>): Promise<T> {
  const box = session.getStore();
  let l: Launched;
  if (box) {
    const prev = await box.open?.catch(() => null);
    // 앞 파일에서 브라우저가 죽었거나 닫혔다 (못 띄운 실패는 prev 가 없어 그대로 둔다)
    if (prev && !prev.browser.connected) { await closeBrowser(prev); box.open = undefined; }
    box.open ??= launchBrowser(signal);
    l = await box.open;
  } else l = await launchBrowser(signal);
  const open = l.browser;
  // 멈추면 브라우저를 닫는다: setContent·page.pdf 는 취소를 보지 않아(제한 시간 5·10분) 큰 묶음은 멈춘 뒤에도 PDF 를 끝까지 만들었다
  const onAbort = () => { void open.close().catch(() => undefined); };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    signal?.throwIfAborted();
    return await run(open);
  } catch (err) {
    // 닫아서 난 연결 오류(Target closed 등)는 멈춤으로 알린다
    signal?.throwIfAborted();
    throw err;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    if (!box) await closeBrowser(l);
  }
}

/** 브라우저 하나를 띄운다: 후보마다 시도, 샌드박스가 막힌 PC 기억, 띄우는 동안 멈추면 그만. 못 띄우면 BrowserError */
async function launchBrowser(signal: AbortSignal | undefined): Promise<Launched> {
  const found = findBrowsers();
  if (!found.length) throw new BrowserError(NO_BROWSER);
  const order = [...found.filter((p) => !unusable.has(p)), ...found.filter((p) => unusable.has(p))];
  const puppeteer = (await import('puppeteer-core')).default;
  sweepProfiles();
  // 띄우기 전에 멈춤을 본다 (띄우기에는 길면 90초가 든다)
  signal?.throwIfAborted();
  const userDataDir = mkdtempSync(join(tmpdir(), PROFILE_PREFIX));
  try {
    // pipe: 엔진이 강제로 꺼져도 연결 파이프가 닫혀 브라우저가 스스로 끝난다 (웹소켓 연결이면 Chromium 이 남는다)
    // 후보마다 프로필 폴더를 따로 (Edge 가 쓰다 남긴 프로필을 Chrome 이 읽지 않게)
    const launch = (executablePath: string, at: number, sandbox: boolean) => {
      const profile = join(userDataDir, String(at));
      mkdirSync(profile, { recursive: true });
      return puppeteer.launch({ executablePath, headless: true, pipe: true, userDataDir: profile, timeout: 90_000, args: sandbox ? [] : NO_SANDBOX });
    };
    // 샌드박스를 켠 채 띄운다. 받은 문서의 그림·글꼴을 이 브라우저가 그리는데, 업무 PC 의 Edge·Chrome 은 오래된 판일 수 있다:
    // 샌드박스가 없으면 렌더러 결함 하나가 곧바로 사용자 권한 코드 실행이 된다.
    // 문서보안·백신이 샌드박스 렌더러를 막는 PC 에서는 빈 쪽도 못 그린다 → 그때만 끄고 다시 띄운다
    // 한 번 막힌 PC 는 이 실행 동안 계속 막힌다: 기억해 두고 다음부터는 바로 끄고 띄운다 (안 그러면 여러 파일을 바꿀 때 파일마다 실패를 되풀이한다)
    // 샌드박스를 꺼도 못 띄우면 샌드박스 탓이 아니라 그 브라우저를 못 쓰는 것이다(기관 정책이 Edge 의 머리 없는 실행을 막음 등) → 다음 후보로
    const openCandidate = async (exe: string, at: number) => {
      if (sandboxWanted() && !sandboxBlocked) {
        const b = await untilAbort(launch(exe, at, true), signal).catch(() => null);
        signal?.throwIfAborted();
        if (b && (await canRender(b, signal))) return b;
        await b?.close().catch(() => undefined);
        signal?.throwIfAborted();
        const plain = await untilAbort(launch(exe, at, false), signal);
        sandboxBlocked = true;
        return plain;
      }
      return untilAbort(launch(exe, at, false), signal);
    };
    let browser: import('puppeteer-core').Browser | null = null;
    let lastErr: unknown;
    for (const [at, exe] of order.entries()) {
      try {
        browser = await openCandidate(exe, at);
        unusable.delete(exe);
        break;
      } catch (err) {
        signal?.throwIfAborted();
        lastErr = err;
        unusable.add(exe);
      }
    }
    // 깔린 브라우저를 하나도 띄우지 못했다: "설치하세요"가 아니라 띄우지 못했다고 (원문은 로그에)
    if (!browser) {
      logger.warn(`[pdf] 브라우저를 띄우지 못함 (${order.length}개 후보): ${lastErr instanceof Error ? lastErr.message : lastErr}`);
      throw new BrowserError(BROWSER_BLOCKED, { cause: lastErr });
    }
    return { browser, profile: userDataDir };
  } catch (err) {
    await rm(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
    throw err;
  }
}

async function printPages(browser: import('puppeteer-core').Browser, pages: AsyncIterable<{ svg: string; width: number; height: number }>, onPage?: (n: number) => void): Promise<Uint8Array> {
  const { PDFDocument } = await import('pdf-lib');
  // 브라우저 일만 BrowserError 로 감싼다: 쪽(조판)을 받다 난 오류는 그대로 올려 대체 조판(rhwp)으로 넘어가게
  const page = await inBrowser(async () => {
    const pg = await browser.newPage();
    await pg.setJavaScriptEnabled(false);
    await pg.setRequestInterception(true);
    pg.on('request', (req) => void (/^(?:data|about):/i.test(req.url()) ? req.continue() : req.abort()));
    return pg;
  });
  const parts: Uint8Array[] = [];
  let chunk: Array<{ svg: string; width: number; height: number }> = [];
  let size = 0;
  let done = 0;
  const flush = async () => {
    if (!chunk.length) return;
    const html = pagesHtml(chunk);
    parts.push(await inBrowser(async () => {
      await page.setContent(html, { waitUntil: 'load', timeout: 300_000 });
      return new Uint8Array(await page.pdf({ printBackground: true, preferCSSPageSize: true, timeout: 600_000 }));
    }));
    chunk = [];
    size = 0;
  };
  try {
    for await (const p of pages) {
      chunk.push(p);
      size += p.svg.length;
      onPage?.(++done);
      if (size >= CHUNK_CHARS) await flush();
    }
    await flush();
  } finally {
    // 묶음 안에서는 브라우저를 같이 쓴다: 다 쓴 탭은 닫는다
    await page.close().catch(() => undefined);
  }
  if (parts.length === 1) return parts[0];
  const out = await PDFDocument.create();
  for (const part of parts) {
    const src = await PDFDocument.load(part, { updateMetadata: false });
    for (const pg of await out.copyPages(src, src.getPageIndices())) out.addPage(pg);
  }
  return out.save();
}

/** 쪽 SVG 의 id·참조에 접두어 — 여러 쪽을 한 HTML 에 넣으면 쪽마다 같은 id(cell-clip-8 등)가 겹쳐
 *  뒤쪽이 앞쪽 clipPath 를 참조해 표 칸이 잘려 나간다 (rhwp 는 쪽마다 id 를 1부터 다시 센다) */
export function scopeSvgIds(svg: string, prefix: string): string {
  const ids = new Set([...svg.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  if (!ids.size) return svg;
  // 자리는 꼴 하나로 찾고 id 모음으로 가린다. 모든 id 를 정규식 하나에 | 로 묶으면 자리마다 id 들과 견줘 id 가 많은 쪽에서 느려진다(서로 다른 id 10만 개 4.7초, 지금 0.2초)
  return svg
    .replace(/\bid="([^"]+)"/g, (_m, v: string) => `id="${prefix}${v}"`)
    .replace(/url\(\s*(['"]?)#([^'"()\s]+)\1\s*\)/g, (m, q: string, v: string) => (ids.has(v) ? `url(${q}#${prefix}${v}${q})` : m))
    .replace(/(\b(?:xlink:)?href)="#([^"]+)"/g, (m, a: string, v: string) => (ids.has(v) ? `${a}="#${prefix}${v}"` : m));
}

/** 쪽 SVG 들 → 쪽 크기 그대로의 인쇄용 HTML (쪽마다 크기가 다르면 이름 붙인 @page) */
export function pagesHtml(pages: Array<{ svg: string; width: number; height: number }>): string {
  const mm = (px: number) => `${((px * 25.4) / 96).toFixed(2)}mm`;
  const sizeOf = (p: { width: number; height: number }) => `${mm(p.width)} ${mm(p.height)}`;
  const sizes = [...new Set(pages.map(sizeOf))];
  const css = [
    `@page{size:${sizes[0]};margin:0}`,
    ...sizes.map((s, i) => `@page s${i}{size:${s};margin:0}`),
    'html,body{margin:0;padding:0}.p{overflow:hidden;break-after:page}.p:last-child{break-after:auto}.p svg{display:block;width:100%;height:100%}',
  ].join('');
  const body = pages
    .map((p, i) => `<div class="p" style="page:s${sizes.indexOf(sizeOf(p))};width:${mm(p.width)};height:${mm(p.height)}">${scopeSvgIds(p.svg, `p${i}-`)}</div>`)
    .join('');
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'"><style>${css}</style></head><body>${body}</body></html>`;
}
