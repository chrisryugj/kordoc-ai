/** 서식함 — 내장(표준 기안문 2종 + 프리셋별 시작 서식) + 사용자 등록(앱 데이터 폴더 templates/, index.json)
 *
 * template_analyze 로 작성 방식을 고른다: 누름틀 칸·글자로 적은 변수("{{성명}}") → fill_fields, 라벨-값 빈칸 → fill_labels, 그 밖 → style_sample(견본 서식으로 새로 작성).
 * template_starter 는 프리셋·기관 서식 + 내 기관 정보(설정 org)로 머리·끝을 채운 빈 시작 문서를 만든다.
 */

import { existsSync } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, rm, stat, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { isAbsolute, join, relative, resolve } from 'node:path';
import {
  BUILTIN_TEMPLATES, detectFormat, detectOle2Format, detectZipFormat, extractClickHereFields, extractFormSchema, markdownToHwpx, readBuiltinTemplate,
  type GongmunOptions, type GongmunPreset,
} from 'kordoc';
import { rhwpCompat } from '../gongmun/rhwp-compat.js';
import type { TemplateAnalysis, TemplateEntry } from '../../types/rpc-contract.js';
import { dataDir, getSettings } from '../../infra/config.js';
import { readListFile, serial, writeListFile } from '../../infra/list-file.js';
import { logger } from '../../infra/logger.js';
import { cleanMessage } from '../errors.js';
import { rhwpConvert } from '../render/rhwp.js';
import { parseDoc } from '../converter/index.js';
import { formatOf } from '../files/format.js';
import { atomicWriteFile } from '../files/io.js';
import { checkAgency, levelsFrom, presetOf, PRESETS } from '../gongmun/index.js';
import { outputFile, stemOf } from '../output/index.js';
import { gongmunDate, orgDocFoot } from './org.js';
import { templateFields } from './index.js';
import { anyVar, docVars } from '../fill/vars.js';

const libDir = () => join(dataDir(), 'templates');
const indexPath = () => join(libDir(), 'index.json');
/** 사본 옆 기록(그 서식의 목록 줄): 목록이 깨지면 이것으로 이름·갈래·분석을 되살린다 */
const metaPath = (id: string) => join(libDir(), `${id}.json`);
/** 서식함 사본 이름: <8자리 id>.hwpx · .hwp */
const COPY_NAME = /^([0-9a-f]{8})\.(hwpx?)$/;

type StoredEntry = TemplateEntry & { analysis?: TemplateAnalysis };

/** forWrite: 고쳐서 다시 쓸 목록. 잠깐 못 읽은 것을 빈 목록으로 받아 저장하면 등록해 둔 서식이 다 지워진다 → 그때는 던진다.
 *  목록이 깨졌거나(쓰다 끊김) 없는데 서식함 폴더에 사본이 있으면 사본으로 목록을 다시 세운다: 전에는 보기에서 말없이 빠지고
 *  다음 등록이 새 목록을 만들어, 앞서 넣은 서식이 사본만 폴더에 남은 채 다시는 보이지 않았다 */
async function readIndex(forWrite = false): Promise<StoredEntry[]> {
  const seen: { broken?: string } = {};
  const j = await readListFile(indexPath(), '서식함', forWrite, (text) => { seen.broken = text; }) as { templates?: StoredEntry[] } | null;
  if (seen.broken !== undefined || (j === null && !existsSync(indexPath()) && (await copiesIn()).length > 0)) {
    // 다시 세우기는 고치는 줄에서만: 보기에서 만나면 줄에 서서 한 번 더 읽는다(그새 등록이 목록을 썼을 수 있다)
    return forWrite ? rebuildIndex(seen.broken ?? '') : changing(() => readIndex(true));
  }
  return Array.isArray(j?.templates) ? j.templates.filter((t) => t && typeof t.id === 'string' && typeof t.path === 'string') : [];
}

async function writeIndex(templates: StoredEntry[]): Promise<void> {
  await mkdir(libDir(), { recursive: true });
  await writeListFile(indexPath(), JSON.stringify({ version: 1, templates }, null, 2));
}
/** 등록·지우기가 겹치면 한쪽이 사라졌다(같은 임시 이름이면 늦은 쪽은 ENOENT) */
const changing = serial();

/** 서식함 폴더의 사본 */
async function copiesIn(): Promise<Array<{ id: string; file: string }>> {
  const names = await readdir(libDir()).catch(() => [] as string[]);
  return names.sort().flatMap((f) => {
    const m = COPY_NAME.exec(f);
    return m ? [{ id: m[1], file: f }] : [];
  });
}

/** 깨진 목록 글에서 그 서식 줄의 값 하나 (쓰다 끊긴 목록은 앞쪽 줄이 온전하다) */
function salvage(text: string, id: string, key: 'name' | 'category'): string | undefined {
  const m = new RegExp(`"id":\\s*"user:${id}"[^{}]*?"${key}":\\s*("(?:[^"\\\\]|\\\\.)*")`).exec(text);
  try { return m ? String(JSON.parse(m[1])) : undefined; } catch { return undefined; }
}

/** 사본으로 목록을 다시 세운다. 이름·갈래·분석은 사본 옆 기록에서, 기록이 없으면(예전 판이 넣은 서식) 깨진 목록 글에서 이름·갈래를 건지고
 *  사본을 다시 분석한다(이름도 못 건지면 "되살린 서식 n"). 읽지 못하는 사본은 목록에 넣지 않고 그대로 둔다 */
async function rebuildIndex(brokenText: string): Promise<StoredEntry[]> {
  const out: StoredEntry[] = [];
  for (const { id, file } of await copiesIn()) {
    const path = join(libDir(), file);
    const kept = await readFile(metaPath(id), 'utf-8').then((t) => JSON.parse(t) as StoredEntry, () => null);
    if (kept?.id === `user:${id}` && typeof kept.name === 'string') {
      out.push({ ...kept, path });
      continue;
    }
    const analysis = await templateAnalyze(path).catch(() => null);
    if (!analysis) continue;
    const added = await stat(path).then((s) => s.mtime.toISOString(), () => undefined);
    const entry = entryOf(id, path, salvage(brokenText, id, 'name') ?? `되살린 서식 ${out.length + 1}`, salvage(brokenText, id, 'category'), analysis, added);
    // 건진 이름을 사본 옆에 남긴다 (다음에 또 다시 세울 때는 깨진 글이 없다)
    await writeListFile(metaPath(id), JSON.stringify(entry, null, 2)).catch(() => undefined);
    out.push(entry);
  }
  await writeIndex(out);
  logger.warn(`[template] 서식함 목록을 폴더의 사본 ${out.length}개로 다시 만들었습니다`);
  return out;
}

let builtinCache: Promise<TemplateEntry[]> | null = null;

function builtinEntries(): Promise<TemplateEntry[]> {
  builtinCache ??= Promise.all(BUILTIN_TEMPLATES.map(async (t): Promise<TemplateEntry> => {
    const fields = await extractClickHereFields(readBuiltinTemplate(t));
    return {
      id: `builtin:${t.id}`, name: t.aliases[0] ?? t.id, category: '기안문', source: 'builtin', template: t.id,
      format: 'hwpx', has_fields: true, field_count: fields.length, description: cleanMessage(t.title),
    };
  }));
  return builtinCache;
}

const STRATEGY_TEXT: Record<TemplateAnalysis['strategy'], string> = {
  fill_fields: '정해진 칸을 채워 완성하는 서식',
  fill_labels: '표의 빈칸을 채워 완성하는 서식',
  style_sample: '이 문서의 글꼴·항목 서식으로 새 문서를 쓰는 견본',
};

function guessCategory(name: string): string {
  const rules: Array<[RegExp, string]> = [[/기안|시행문/, '기안문'], [/보고/, '보고서'], [/계획/, '계획서'], [/보도/, '보도자료'], [/회의/, '회의록'], [/공고|안내|알림/, '공고·안내']];
  return rules.find(([re]) => re.test(name))?.[1] ?? '서식';
}

export async function templateLibrary(): Promise<{ templates: TemplateEntry[] }> {
  const starters = PRESETS.map((p): TemplateEntry => ({
    id: `starter:${p.id}`, name: `${p.label} 시작 서식`, category: p.label, source: 'starter', template: p.id,
    format: 'hwpx', has_fields: false, field_count: 0, description: `${p.description}. 내 기관 정보로 머리·끝을 채운 빈 문서`,
  }));
  const user = (await readIndex()).filter((t) => existsSync(t.path!));
  return { templates: [...(await builtinEntries()), ...starters, ...user] };
}

const SAVE_AS_HWPX = '한글에서 열어 HWPX로 저장한 뒤 넣으세요.';
const KIND_NAME: Record<string, string> = { xlsx: '엑셀', xls: '엑셀', docx: '워드', pptx: '파워포인트', odt: 'ODT', pdf: 'PDF', image: '그림' };

/** 서식으로 넣을 수 있는 파일의 내용 형식: 이름과 함께 내용(kordoc 판별)도 본다. 이름만 .hwpx 인 엑셀이 서식으로 등록됐고,
 *  한글 97 이전 판(HWP 3.0) .hwp 는 "HWP·HWPX 파일만 됩니다"로 할 일 없이 거절됐다.
 *  이름과 내용이 다른 한글 문서(이름은 .hwp 인데 내용은 HWPX, 또는 그 반대)는 내용 형식을 돌려준다(사본은 내용에 맞는 확장자로) */
async function templateFormat(path: string): Promise<'hwp' | 'hwpx'> {
  const format = formatOf(path);
  const hwp3 = `한글 97 이전 판(HWP 3.0) 문서는 서식으로 넣을 수 없습니다. ${SAVE_AS_HWPX}`;
  if (format === 'hwp3') throw new Error(hwp3);
  if (format === 'hwpml') throw new Error(`HWPML(.hml) 문서는 서식으로 넣을 수 없습니다. ${SAVE_AS_HWPX}`);
  if (format !== 'hwp' && format !== 'hwpx') throw new Error(`서식은 한글 문서(HWP·HWPX)만 넣을 수 있습니다. ${SAVE_AS_HWPX}`);
  const buf = await readFile(path);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
  const sniff = detectFormat(ab);
  const kind = sniff === 'hwpx' ? await detectZipFormat(ab) : sniff === 'hwp' ? detectOle2Format(ab) : sniff;
  if (kind === 'hwp' || kind === 'hwpx') return kind;
  if (kind === 'hwp3') throw new Error(hwp3);
  throw new Error(`이름은 ${format.toUpperCase()} 파일인데 내용은 ${KIND_NAME[kind] ?? '한글 문서가 아닌'} 파일이라 서식으로 넣지 않았습니다. 한글에서 만든 HWP·HWPX 서식을 넣으세요.`);
}

export async function templateAnalyze(path: string, signal?: AbortSignal): Promise<TemplateAnalysis> {
  const format = await templateFormat(path);
  const r = await parseDoc(path, { images: false, ocr: 'off', keepLayout: true, signal });
  const schema = extractFormSchema(r.blocks).fields;
  const seen = new Set<string>();
  const label_fields = schema
    .map((f) => ({ label: f.label.replace(/\s*\n\s*/g, ' ').trim(), type: f.type, empty: f.empty }))
    .filter((f) => f.label && !seen.has(f.label) && !!seen.add(f.label));
  let fields: TemplateAnalysis['fields'] = [];
  let has_levels = false;
  let vars = false;
  let lists: TemplateAnalysis['lists'];
  if (format === 'hwpx') {
    const buf = await readFile(path);
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
    const names = new Set<string>();
    fields = (await extractClickHereFields(ab))
      .filter((f) => !names.has(f.name) && !!names.add(f.name))
      .map((f) => ({ name: f.name, ...(f.placeholder?.trim() ? { guide: f.placeholder.trim() } : {}), ...(/본문|내용|요약|설명/.test(f.name) ? { multiline: true } : {}) }));
    vars = anyVar(await docVars(ab));
    if (vars) {
      // 변수 서식은 변수·누름틀·빈칸을 한 번에 채운다 (template_fill)
      const t = await templateFields({ path });
      fields = t.fields.map((f) => ({ name: f.name, ...(f.label ? { guide: f.label } : {}), ...(f.multiline ? { multiline: true } : {}), ...(f.check ? { check: true } : {}) }));
      lists = t.lists;
    }
    has_levels = Object.keys(await levelsFrom(path, signal).catch(() => ({}))).length > 0;
  }
  const strategy: TemplateAnalysis['strategy'] = fields.length || lists?.length ? 'fill_fields' : label_fields.filter((f) => f.empty).length >= 2 ? 'fill_labels' : 'style_sample';
  return {
    format,
    fields,
    ...(vars ? { vars } : {}),
    ...(lists?.length ? { lists } : {}),
    label_fields: label_fields.map(({ label, type }) => ({ label, type })),
    has_levels,
    page_count: r.pageCount ?? r.metadata?.pageCount,
    strategy,
  };
}

function entryOf(id: string, path: string, name: string, category: string | undefined, analysis: TemplateAnalysis, added_at?: string): StoredEntry {
  return {
    id: `user:${id}`, name, category: category?.trim() || guessCategory(name), source: 'user', path, format: analysis.format,
    has_fields: analysis.strategy === 'fill_fields', field_count: analysis.fields.length + (analysis.lists?.length ?? 0) || analysis.label_fields.length,
    description: STRATEGY_TEXT[analysis.strategy], ...(added_at ? { added_at } : {}), analysis,
  };
}

export async function templateAdd(p: { path: string; name?: string; category?: string }, signal?: AbortSignal): Promise<TemplateEntry> {
  // HWP 는 HWPX 사본으로 둔다 (기관 문서 모음과 같게): HWP 로 두면 누름틀·단계 서식을 읽지 못해 칸 채우기·명부 채우기·견본 글꼴이 모두 막혔다.
  // 바꾸지 못하면 예전처럼 HWP 그대로. 내용이 한글 문서가 아니면 바꾸기 전에 거절한다. 형식은 이름이 아니라 내용으로 고른다
  const kind = await templateFormat(p.path);
  const hwpx = kind === 'hwp' ? await rhwpConvert(new Uint8Array(await readFile(p.path)), 'hwpx', signal).catch(() => null) : null;
  // 이름과 내용이 다르면 원본 대신 내용에 맞는 확장자의 사본을 분석한다 (확장자로 길을 고르는 읽기가 있다)
  const first = hwpx || formatOf(p.path) !== kind ? null : await templateAnalyze(p.path, signal);
  return changing(async () => {
    const list = await readIndex(true);
    const id = randomUUID().slice(0, 8);
    await mkdir(libDir(), { recursive: true });
    const dest = join(libDir(), `${id}.${hwpx ? 'hwpx' : kind}`);
    if (hwpx) await atomicWriteFile(dest, hwpx);
    else await copyFile(p.path, dest);
    const analysis = first ?? await templateAnalyze(dest, signal).catch(async (err) => { await unlink(dest).catch(() => undefined); throw err; });
    const entry = entryOf(id, dest, p.name?.trim() || stemOf(p.path), p.category, analysis, new Date().toISOString());
    try {
      // 사본 옆에 목록 줄을 남긴다: 목록이 깨지면 이것으로 이름까지 되살린다
      await writeListFile(metaPath(id), JSON.stringify(entry, null, 2));
      await writeIndex([...list, entry]);
    } catch (err) {
      // 목록에 못 넣었으면 사본도 남기지 않는다 (목록이 없어질 때 다시 세우기가 실패한 등록을 되살리지 않게)
      await unlink(metaPath(id)).catch(() => undefined);
      await unlink(dest).catch(() => undefined);
      throw err;
    }
    return entry;
  });
}

export async function templateRemove(id: string): Promise<boolean> {
  if (!id.startsWith('user:')) throw new Error('내장 서식은 지울 수 없습니다.');
  return changing(async () => {
    const list = await readIndex(true);
    const hit = list.find((t) => t.id === id);
    if (!hit) return false;
    // 지우는 건 서식함 폴더에 둔 사본뿐: 목록 파일을 손으로 고쳐(또는 깨져) 사용자 문서를 가리키면 그 문서를 지울 뻔했다
    const rel = relative(libDir(), resolve(hit.path!));
    if (rel && !rel.startsWith('..') && !isAbsolute(rel)) await unlink(hit.path!).catch(() => undefined);
    const own = /^user:([0-9a-f]{8})$/.exec(id);
    if (own) await unlink(metaPath(own[1])).catch(() => undefined);
    await writeIndex(list.filter((t) => t.id !== id));
    return true;
  });
}

/** 빈 값은 빼고, 다 비면 undefined (엔진이 빈 칸을 그리지 않게) */
function compact<T extends Record<string, unknown>>(o: T): T | undefined {
  const out = Object.fromEntries(Object.entries(o).filter(([, v]) => (Array.isArray(v) ? v.length : v !== undefined && v !== '')));
  return Object.keys(out).length ? (out as T) : undefined;
}

const SKELETON: Record<GongmunPreset, string> = {
  official: '# (제목을 적으세요)\n\n1. 관련: \n\n2. (내용을 적으세요)\n',
  report: '# (제목을 적으세요)\n\n> (보고 목적을 한 문장으로 적으세요)\n\n## 추진 배경\n\n- (내용)\n\n## 추진 계획\n\n- (내용)\n\n## 행정 사항\n\n- (내용)\n',
  plan: '# (계획 이름을 적으세요)\n\n> (계획 목적을 한 문장으로 적으세요)\n\n## 추진 배경\n\n- (내용)\n\n## 추진 방향\n\n- (내용)\n\n## 세부 추진 계획\n\n- (내용)\n\n## 소요 예산\n\n- (내용)\n',
  notice: '# (제목을 적으세요)\n\n(안내 내용을 적으세요)\n\n- 일시: \n- 장소: \n- 대상: \n- 문의: \n',
  minutes: '# (회의 이름) 회의록\n\n- 일시: \n- 장소: \n- 참석: \n\n## 논의 내용\n\n1. (안건)\n\n## 결정 사항\n\n- (내용)\n',
  gaejosik: '# (보고서 제목을 적으세요)\n\n## 추진 배경\n\n- (내용)\n\n## 추진 현황\n\n- (내용)\n\n## 향후 계획\n\n- (내용)\n',
  press: '# (보도자료 제목을 적으세요)\n\n(첫 문단: 누가·언제·어디서·무엇을 했는지)\n\n(둘째 문단: 자세한 내용)\n',
  ministry: '# (업무보고 제목을 적으세요)\n\n## 추진 실적\n\n- (내용)\n\n## 중점 추진 과제\n\n- (내용)\n',
  bangchim: '# (방침 제목을 적으세요)\n\n> (요약을 적으세요)\n\n## 추진 배경\n\n- (내용)\n\n## 추진 계획\n\n- (내용)\n',
  gwangjin: '# (보고서 제목을 적으세요)\n\n2026\\. 1. 1.(목)\n\n(직위): (이름)☎(번호) 담당: (이름)☎(번호)\n\n> (요지를 한 문장으로 적으세요)\n\n## 추진 개요\n\n□ (내용)\n\n○ (내용)\n',
};

export async function templateStarter(p: { preset: string; agency?: string; output_path?: string }): Promise<{ output_path: string }> {
  const preset = presetOf(p.preset);
  const org = getSettings().org;
  const agencyName = p.agency?.trim() || org.agency?.trim();
  const today = gongmunDate();
  const gongmun: GongmunOptions = { preset, ...(agencyName ? { agency: checkAgency(agencyName) } : {}) };
  if (preset === 'official') {
    gongmun.docHead = compact({ org: org.name });
    gongmun.docFoot = orgDocFoot(org);
  } else if (preset === 'press') {
    gongmun.press = compact({ sub: ['(부제를 적으세요)'], contact: compact({ dept: org.dept, manager: org.person, phone: org.phone }) });
  } else if (preset === 'notice') {
    gongmun.noticeHead = compact({ date: today, sender: org.name });
  } else if (preset !== 'minutes') {
    if (preset === 'gaejosik' || preset === 'ministry') gongmun.cover = compact({ org: org.name, dept: org.dept, date: today }) ?? true;
    const who = [org.dept, org.position, org.person].filter(Boolean).join(' ');
    if (who) gongmun.reportInfo = `(${today}, ${who}${org.phone ? `, ☎${org.phone}` : ''})`;
    if (org.approval_line.length) gongmun.approval = org.approval_line;
  }
  const data = Buffer.from(await rhwpCompat(await markdownToHwpx(SKELETON[preset], { gongmun, warnings: [] })));
  const label = PRESETS.find((x) => x.id === preset)?.label ?? preset;
  // 이름을 먼저 잡고(같은 이름을 고른 두 작업이 서로 덮지 않게) 원자적으로 쓴다. 쓰기가 실패하면 잡아 둔 빈 파일을 지운다
  const outPath = outputFile({ output_path: p.output_path, name: `${label} 시작 서식.hwpx`, claim: true });
  await atomicWriteFile(outPath, data).catch(async (err) => { await rm(outPath, { force: true }).catch(() => undefined); throw err; });
  return { output_path: outPath };
}
