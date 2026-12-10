/** 55차 리뷰 낮음6: 편집기 중계 페이지(host.js)가 설치본에서도 127.0.0.1·localhost 의 모든 포트를 부모로 받았고,
 *  편집기 서버의 host.html 응답에 frame-ancestors 가 없었다: 그 PC 의 다른 로컬 웹 화면이 중계 페이지를 품고 ?parent= 로 자기 출처를 대면
 *  출처 검사를 지나 모든 동작을 불렀다. 로컬 부모는 개발 엔진(KORDOC_EDITOR_DEV=1)에서만, host.html 은 앱 창 출처만 품을 수 있다 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { hostFrameAncestors, startEditorServer, stopEditorServer } from '../src/core/editor-server/index.js';
import { DEV_PARENTS as STATIC_DEFAULT } from '../editor-host/parents.js';
import { tempDir } from './tmp-dirs.js';

const HOST_SRC = join(__dirname, '..', 'editor-host');
const APP = ['tauri://localhost', 'http://tauri.localhost', 'https://tauri.localhost'];
const LOCAL = ['http://127.0.0.1:5173', 'http://localhost:3000', 'http://127.0.0.1:8080', 'http://127.0.0.1:47613', 'http://127.0.0.1'];
const EVIL = ['https://evil.example', 'null', 'http://127.0.0.1.evil.example', 'http://localhost.evil.example', 'tauri://localhost.evil.example'];

/** host.js 의 ALLOWED 를 그 글 그대로, DEV_PARENTS 값을 주어 평가한다 */
const hostJs = readFileSync(join(HOST_SRC, 'host.js'), 'utf8');
const allowedLit = /const ALLOWED = (\[[^\n]*\]);/.exec(hostJs)![1];
const parentOk = (dev: boolean, origin: string) => (new Function('DEV_PARENTS', `return ${allowedLit};`)(dev) as RegExp[]).some((re) => re.test(origin));

let base = '';
beforeAll(async () => {
  // 편집기 묶음 없이 서버만: 중계 페이지 파일 + 스튜디오 자리
  const root = tempDir('kordoc-editor-host-');
  for (const f of ['host.html', 'host.js', 'parents.js', 'hangul-keys.js']) copyFileSync(join(HOST_SRC, f), join(root, f));
  mkdirSync(join(root, 'studio'));
  writeFileSync(join(root, 'studio', 'index.html'), '<!doctype html><title>studio</title>');
  process.env.KORDOC_AI_EDITOR_DIR = root;
  const { host_url } = await startEditorServer();
  base = new URL('./', host_url).href;
});
afterAll(() => stopEditorServer());
afterEach(() => { delete process.env.KORDOC_EDITOR_DEV; });

const get = async (path: string) => {
  const r = await fetch(new URL(path, base));
  return { csp: r.headers.get('content-security-policy') ?? '', body: await r.text(), status: r.status };
};
/** CSP 의 frame-ancestors 출처 목록 */
const ancestors = (csp: string) => /(?:^|;\s*)frame-ancestors ([^;]*)/.exec(csp)?.[1].trim().split(/\s+/) ?? null;

describe('55차: 중계 페이지 부모 출처', () => {
  it('설치본 엔진: host.html 은 앱 창 출처만 품을 수 있다 (frame-ancestors)', async () => {
    const h = await get('host.html');
    expect(h.status).toBe(200);
    expect(h.csp).toContain("default-src 'self'");
    expect(ancestors(h.csp)).toEqual(APP);
    // 스튜디오는 중계 페이지 안의 iframe 이라(조상이 둘) 붙이지 않는다
    expect(ancestors((await get('studio/index.html')).csp)).toBeNull();
  });

  it('설치본 엔진: 중계 페이지는 로컬 포트를 부모로 받지 않는다', async () => {
    const p = await get('parents.js');
    expect(p.body.trim()).toBe('export const DEV_PARENTS = false;');
    for (const o of APP) expect(parentOk(false, o), o).toBe(true);
    for (const o of [...LOCAL, ...EVIL]) expect(parentOk(false, o), o).toBe(false);
    // 서버를 거치지 않고 열 때의 기본값도 받지 않음
    expect(STATIC_DEFAULT).toBe(false);
  });

  it('개발 엔진(KORDOC_EDITOR_DEV=1): 개발 화면 서버(127.0.0.1·localhost)도 받는다, 남의 사이트는 그대로 거절', async () => {
    process.env.KORDOC_EDITOR_DEV = '1';
    expect((await get('parents.js')).body.trim()).toBe('export const DEV_PARENTS = true;');
    expect(ancestors((await get('host.html')).csp)).toEqual([...APP, 'http://127.0.0.1:*', 'http://localhost:*', 'https://127.0.0.1:*', 'https://localhost:*']);
    for (const o of [...APP, ...LOCAL]) expect(parentOk(true, o), o).toBe(true);
    for (const o of EVIL) expect(parentOk(true, o), o).toBe(false);
  });

  it('표지는 1 만 개발로 본다', () => {
    for (const v of ['0', 'true', '', 'yes']) {
      process.env.KORDOC_EDITOR_DEV = v;
      expect(hostFrameAncestors()).toBe(`frame-ancestors ${APP.join(' ')}`);
    }
  });
});
