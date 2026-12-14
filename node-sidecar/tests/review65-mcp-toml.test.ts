/** 65차: Codex config.toml 의 우리 표를 손이나 다른 도구로 다듬으면(여러 줄 args, 작은따옴표 경로, 줄 끝 주석) 폴더 제한을 읽지 못해,
 *  연결 화면이 제한 없음으로 보이고 다시 연결할 때 묻지 않고 풀었다 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setupEnv } from './doc-helpers.js';
import { tempDir } from './tmp-dirs.js';
import { detectMcpEnv, installMcpConfig, removeMcpConfig } from '../src/core/mcp-setup/index.js';

const KEYS = ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'CODEX_HOME'] as const;
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
let home = '';
let root = '';
let mine = '';
const cfg = () => join(home, '.codex', 'config.toml');
const codex = async () => (await detectMcpEnv()).clients.find((c) => c.id === 'codex')!;
beforeAll(async () => {
  setupEnv();
  home = tempDir('kordoc-r65-toml-');
  root = join(home, '공개 자료 #1');
  delete process.env.CODEX_HOME;
  Object.assign(process.env, { HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local') });
  mkdirSync(join(home, '.codex'), { recursive: true });
  await installMcpConfig(['codex'], root);
  mine = readFileSync(cfg(), 'utf-8');
});
afterAll(() => {
  for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
});
beforeEach(() => writeFileSync(cfg(), mine));

/** env 한 줄을 다른 꼴로 */
const env = (f: (line: string) => string) => (t: string) => t.replace(/^env = .*$/m, (l) => f(l));
/** 작은따옴표 글은 역슬래시를 글자 그대로 둔다 (Windows 경로의 \\\\ 를 푼다) */
const literal = (_: string, key: string, v: string) => `${key}'${v.replaceAll('\\\\', '\\')}'`;
const SHAPES: Array<[string, (t: string) => string]> = [
  ['우리가 쓴 그대로', (t) => t],
  ['args 를 여러 줄로', (t) => t.replace(/^args = \[(.*)\]$/m, (_m, a: string) => `args = [\n${a.split(', ').map((x) => `  ${x}, # 인자`).join('\n')}\n]`)],
  ['경로를 작은따옴표로', (t) => t.replace(/^(command = )"(.*)"$/m, literal).replace(/(KORDOC_ROOT = )"([^"]*)"/, literal)],
  ['줄 끝에 주석', (t) => t.replace(/^(args = \[.*\])$/m, '$1 # KorDoc AI 엔진').replace(/^(command = .*)$/m, '$1 # Node')],
  ['env 하위 표', env((l) => `\n[mcp_servers.kordoc-ai.env]\n${l.replace(/^env = \{ (.*) \}$/, '$1').split(/, (?=KORDOC)/).join('\n')}`)],
  ['env 점 키', env((l) => l.replace(/^env = \{ (.*) \}$/, '$1').split(/, (?=KORDOC)/).map((x) => `env.${x}`).join('\n'))],
  ['[mcp_servers] 안의 한 줄 표', (t) => `[mcp_servers]\nkordoc-ai = { ${t.split('\n').slice(1).filter(Boolean).join(', ')} }\n`],
];

describe('다듬은 Codex 설정의 폴더 제한', () => {
  it.each(SHAPES)('%s: 제한을 알아보고, 제한 없이 다시 연결하면 먼저 묻는다', async (_, shape) => {
    const text = shape(mine);
    writeFileSync(cfg(), text);
    expect((await codex()).root).toBe(root);
    const r = await installMcpConfig(['codex']);
    expect(r.installed).toEqual([]);
    expect(r.wider).toEqual([{ client: 'codex', root }]);
    expect(readFileSync(cfg(), 'utf-8')).toBe(text);
    // 같은 폴더로 다시 연결하는 것은 묻지 않는다
    expect((await installMcpConfig(['codex'], root)).installed).toEqual(['codex']);
  });

  it.each(SHAPES.slice(0, 6))('%s: 연결됨으로 알아보고, 제거 프로그램이 이 설치의 등록을 지운다', async (_, shape) => {
    writeFileSync(cfg(), `${shape(mine)}\n[mcp_servers.other]\ncommand = "x"\n`);
    expect(await codex()).toMatchObject({ configured: true });
    expect(await removeMcpConfig()).toEqual(['Codex']);
    expect(readFileSync(cfg(), 'utf-8').trimStart()).toBe('[mcp_servers.other]\ncommand = "x"\n');
  });

  it('제한이 적혀 있는데 값을 읽지 못하면 어떤 폴더로 바꾸든 먼저 묻는다', async () => {
    writeFileSync(cfg(), mine.replace(/KORDOC_ROOT = "[^"]*"/, `KORDOC_ROOT = """${root}"""`));
    expect((await codex()).root).toBeUndefined(); // 화면이 이 값을 폴더로 미리 고르지 않게
    expect((await installMcpConfig(['codex'])).wider).toEqual([{ client: 'codex', root: '설정 파일에 적힌' }]);
    expect((await installMcpConfig(['codex'], root)).wider).toHaveLength(1);
    expect((await installMcpConfig(['codex'], root, { allowWider: true })).installed).toEqual(['codex']);
  });

  it.each([
    ['맨 위 점 키', '', 'mcp_servers.kordoc-ai.', '[mcp_servers.other]\ncommand = "x"\n'],
    ['[mcp_servers] 안의 점 키', '[mcp_servers]\n', 'kordoc-ai.', 'other.command = "x"\n'],
  ])('%s 로 적고 args 를 여러 줄로 나눈 등록을 지우거나 다시 연결해도 배열 조각을 남기지 않는다 (남으면 Codex 가 설정을 못 읽는다)', async (_, head, key, rest) => {
    const text = `${head}${SHAPES[1][1](mine).split('\n').slice(1).filter(Boolean).map((l) => (/^\w+ = /.test(l) ? key + l : l)).join('\n')}\n${rest}`;
    writeFileSync(cfg(), text);
    expect(await codex()).toMatchObject({ configured: true, root });
    expect(await removeMcpConfig()).toEqual(['Codex']);
    expect(readFileSync(cfg(), 'utf-8')).toBe(head + rest);
    writeFileSync(cfg(), text);
    expect((await installMcpConfig(['codex'], root)).installed).toEqual(['codex']);
    expect(readFileSync(cfg(), 'utf-8')).toBe(`${head}${rest}\n${mine}`);
  });

  it('다른 칸의 긴 글 속 괄호가 우리 표 너머에서 닫혀도 제한을 놓치지 않는다', async () => {
    writeFileSync(cfg(), `developer_instructions = """\nlist = [\n"""\n\n${mine}\n[notes]\ntext = """\n]\n"""\n`);
    expect((await codex()).root).toBe(root);
    expect((await installMcpConfig(['codex'])).wider).toEqual([{ client: 'codex', root }]);
  });

  it('제한이 없거나 빈 값·주석으로만 적혔으면 묻지 않는다', async () => {
    for (const to of ['', ', KORDOC_ROOT = ""']) {
      writeFileSync(cfg(), `${mine.replace(/, KORDOC_ROOT = "[^"]*"/, to)}# KORDOC_ROOT = "/예전"\n`);
      expect((await codex()).root).toBeUndefined();
      expect((await installMcpConfig(['codex'])).installed).toEqual(['codex']);
    }
  });
});
