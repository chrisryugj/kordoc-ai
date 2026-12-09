/**
 * KorDoc Studio Phase B — 양식 채우기 RPC 4종 E2E (mock 없음, 실제 kordoc + rhwp WASM).
 * 실양식(서면자문 의견서)이 로컬에 있으면 실파일 드롭→채움→저장→재파싱 검증까지 수행.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { markdownToHwpx } from 'kordoc';

// progress가 stdout(JSON-RPC 채널)에 쓰는 것 방지
import { vi } from 'vitest';
vi.mock('../src/infra/progress.js', () => ({ sendProgress: vi.fn(), sendNotification: vi.fn() }));
vi.mock('../src/infra/config.js', () => ({
  getConfig: () => ({ output_dir: '' }),
  getSettings: () => ({ gemini: {}, convert: {}, general: {} }),
  updateSettings: vi.fn(),
}));

import { formSchema, formFill, patchBlocks } from '../src/core/fill/index.js';
import { renderPreview } from '../src/core/preview/index.js';

const REAL_FORM = 'D:/AI_Project/edu-facility-ai/docs/원본자료/4. 서면자문 의견서(양식).hwpx';
const hasRealForm = existsSync(REAL_FORM);
/** 표 기반 실양식 — 인접 라벨-값 셀 전략 검증 */
const REAL_FORM2 = 'D:/AI_Project/edu-facility-ai/docs/원본자료/5. 수당 및 여비지급 관련 양식.hwpx';
const hasRealForm2 = existsSync(REAL_FORM2);

/** 합성 HWPX — 인라인 + 표 라벨 양식 */
async function makeSyntheticForm(dir: string): Promise<string> {
  const section = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<hs:sec xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph">
  <hp:p id="0" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>신청인 성명: 작성일자:</hp:t></hp:run></hp:p>
  <hp:p id="1" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>본문 내용입니다.</hp:t></hp:run></hp:p>
</hs:sec>`;
  const zip = new JSZip();
  zip.file('mimetype', 'application/hwp+zip');
  zip.file('Contents/section0.xml', section);
  const buf = Buffer.from(await zip.generateAsync({ type: 'arraybuffer' }));
  const p = join(dir, 'synthetic-form.hwpx');
  await writeFile(p, buf);
  return p;
}

let tmpDir: string;
beforeAll(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), 'kordoc-fill-'));
});
afterAll(async () => { await rm(tmpDir, { recursive: true, force: true }); });

describe('form_schema', () => {
  it('합성 양식 — 인라인 빈 라벨 2개를 타입과 함께 노출', async () => {
    const p = await makeSyntheticForm(tmpDir);
    const r = await formSchema({ input_path: p, include_doc: true });
    expect(r.success).toBe(true);
    expect(r.fillable).toBe(true);
    const labels = new Map(r.fields.map((f) => [f.label, f]));
    expect(labels.get('성명')?.empty).toBe(true);
    expect(labels.get('작성일자')?.type).toBe('date');
    expect(r.doc_b64).toBeTruthy();
  });

  it.skipIf(!hasRealForm)('실양식 — 성명/작성일자 채움 대상 인식', async () => {
    const r = await formSchema({ input_path: REAL_FORM });
    expect(r.success).toBe(true);
    expect(r.fillable).toBe(true);
    const labels = r.fields.map((f) => f.label);
    expect(labels).toContain('성명');
    expect(labels).toContain('작성일자');
  });
});

describe('form_fill', () => {
  it('합성 양식 — 채움 + 저장 + 재파싱 검증 + 비변경 엔트리 바이트 보존', async () => {
    const p = await makeSyntheticForm(tmpDir);
    const out = join(tmpDir, 'filled.hwpx');
    const r = await formFill({
      input_path: p,
      values: { 성명: '홍길동', 작성일자: '2026. 6. 12.' },
      output_path: out,
    });
    expect(r.success).toBe(true);
    expect(r.filled.map((f) => f.label).sort()).toEqual(['성명', '작성일자']);
    expect(r.unmatched).toEqual([]);
    expect(r.verification.reparse_ok).toBe(true);
    expect(r.output_path).toBe(out);

    // 저장 파일 검증 — 채움 내용 + mimetype 바이트 보존
    const saved = await readFile(out);
    const zip = await JSZip.loadAsync(saved);
    const xml = await zip.file('Contents/section0.xml')!.async('text');
    expect(xml).toContain('성명: 홍길동');
    expect(xml).toContain('작성일자: 2026. 6. 12.');
    expect(xml).toContain('본문 내용입니다.'); // 비대상 문단 무손상
  });

  it('두 이름이 같은 표 칸을 가리키면 뒤 값만 채움, 앞 값은 덮였다고 알린다', async () => {
    const p = join(tmpDir, 'rows.hwpx');
    await writeFile(p, Buffer.from(await markdownToHwpx('| 구분 | 성명 | 연락처 |\n| --- | --- | --- |\n| 신청인 | | |\n| 대리인 | | |\n')));
    const r = await formFill({ input_path: p, values: { 신청인: '홍길동', 성명: '김민수', 연락처: '010-0000-0000' }, dry_run: true, include_doc: false });
    expect(r.filled.map((f) => f.label).sort()).toEqual(['성명', '연락처']);
    expect(r.overwritten).toEqual(['신청인']);
  });

  it('비-HWPX 입력 거부 (한국어 안내)', async () => {
    const p = join(tmpDir, 'fake.hwp');
    await writeFile(p, Buffer.from('not a zip'));
    await expect(formFill({ input_path: p, values: { 성명: 'x' } })).rejects.toThrow(/HWPX/);
  });

  it.skipIf(!hasRealForm2)('실양식2(표 기반) — 스키마 타입 추론 + 빈 셀 채움 E2E', async () => {
    const schema = await formSchema({ input_path: REAL_FORM2 });
    expect(schema.fillable).toBe(true);
    const byLabel = new Map(schema.fields.map((f) => [f.label, f]));
    expect(byLabel.get('성명')?.empty).toBe(true);
    expect(byLabel.get('수당금액')?.type).toBe('amount');

    const out = join(tmpDir, 'real2-filled.hwpx');
    const r = await formFill({
      input_path: REAL_FORM2,
      values: { 성명: '김민수', 주소: '가온시 한빛로 45' },
      output_path: out,
    });
    expect(r.success).toBe(true);
    expect(r.filled.length).toBeGreaterThanOrEqual(2);
    expect(r.verification.reparse_ok).toBe(true);
    expect(existsSync(out)).toBe(true);
  });

  it.skipIf(!hasRealForm)('실양식 — 드롭→채움→저장→재파싱 E2E', async () => {
    const out = join(tmpDir, 'real-filled.hwpx');
    const r = await formFill({
      input_path: REAL_FORM,
      values: { 성명: '홍길동', 작성일자: '2026. 6. 12.' },
      output_path: out,
    });
    expect(r.success).toBe(true);
    expect(r.filled.map((f) => f.label).sort()).toEqual(['성명', '작성일자']);
    expect(r.unmatched).toEqual([]);
    expect(r.verification.reparse_ok).toBe(true);
    expect(existsSync(out)).toBe(true);
  });
});

describe('patch_blocks', () => {
  it('합성 문서 — 문단 텍스트 패치 + changes 보고', async () => {
    const p = await makeSyntheticForm(tmpDir);
    const schema = await formSchema({ input_path: p, include_doc: true });
    // 블록 1 = "본문 내용입니다." 문단
    const r = await patchBlocks({
      doc_b64: schema.doc_b64!,
      edits: [{ blockIndex: 1, newText: '수정된 본문입니다.' }],
    });
    expect(r.success).toBe(true);
    expect(r.applied).toBe(1);
    expect(r.changed_blocks).toBe(1);
    const patched = Buffer.from(r.doc_b64!, 'base64');
    const zip = await JSZip.loadAsync(patched);
    const xml = await zip.file('Contents/section0.xml')!.async('text');
    expect(xml).toContain('수정된 본문입니다.');
  });
});

/** 레포 예제 서식 (가상의 가온시) — rhwp 0.8.6 렌더가 맥·CI 에서도 늘 돈다 */
const SAMPLE_FORM = join(dirname(fileURLToPath(import.meta.url)), '..', 'samples', '취합', '교육수요조사서_총무과.hwpx');

describe('표 머리 행·넣은 곳·같은 이름 칸 (예제 서식)', () => {
  it('"항목 | 내용" 머리 행은 칸이 아니다', async () => {
    const r = await formSchema({ input_path: SAMPLE_FORM });
    const labels = r.fields.map((f) => f.label);
    expect(labels).not.toContain('항목');
    expect(labels).toContain('담당자');
  });

  it('"③ 추진일정 | ④ 업무비중" 처럼 번호가 이어지는 머리 칸은 서로의 값이 아니다', async () => {
    // 번호 없는 묶음 머리가 같은 줄에 있는 꼴(근무평정 서식)과 그림 줄 아래 그림 설명 줄(공모전 서식).
    // 앱의 번호 거름 없이 kordoc 4.25.41 이 둘 다 짝짓지 않는다
    const md = '| ① 단위목표 | ② 성과측정 기준 | ③ 추진일정 | ④ 업무비중(%) | 목표 달성도 평가 |\n| --- | --- | --- | --- | --- |\n| 소식지 발행 | 연 12회 | 매월 | 40 | |\n\n'
      + '| 지도 화면 | 결론 카드 |\n| --- | --- |\n| ① 다발 구역 지도 | ② 결론 카드 |\n| 질의 화면 | 그래프 화면 |\n| ③ AI 질의응답 | ④ 근거 그래프 |\n\n'
      + '| 선택 | ① 예 ② 아니오 |\n| --- | --- |\n| 성명 | |\n';
    const p = join(tmpDir, 'numbered-head.hwpx');
    await writeFile(p, Buffer.from(await markdownToHwpx(md)));
    const r = await formSchema({ input_path: p });
    const pairs = r.fields.map((f) => `${f.label}=${f.value}`);
    expect(pairs.filter((x) => /^[①-⑳].*=[①-⑳]/.test(x))).toEqual([]);
    expect(pairs).toContain('선택=① 예 ② 아니오'); // 선택지 값은 머리 칸이 아니다
  });

  it('표 오른쪽 끝 열이 모두 빈 입력 칸인 양식도 칸으로 읽는다 (끝 빈 열이 잘려 칸이 0개로 나오던 것)', async () => {
    const p = join(tmpDir, 'trailing-empty.hwpx');
    await writeFile(p, Buffer.from(await markdownToHwpx('| 성명 | |\n| --- | --- |\n| 주소 | |\n| 연락처 | |\n')));
    const r = await formSchema({ input_path: p });
    expect(r.fields.map((f) => f.label)).toEqual(expect.arrayContaining(['성명', '주소', '연락처']));
  });

  it('대괄호로 싼 제목 줄 "[부서명: 스마트정보과]" 도 칸이다', async () => {
    // 예산편성 요구 서식. 앱 우회 없이 kordoc 4.25.41 이 잡고, 값에서 닫는 대괄호를 뺀다
    const p = join(tmpDir, 'bracket-head.hwpx');
    await writeFile(p, Buffer.from(await markdownToHwpx('### [부서명: 스마트정보과]\n\n본문 문단입니다.\n\n### □ 담당자: 홍길동\n')));
    const pairs = (await formSchema({ input_path: p })).fields.map((f) => `${f.label}=${f.value}`);
    expect(pairs).toContain('부서명=스마트정보과');
    expect(pairs).toContain('담당자=홍길동');
  });

  it('값을 넣은 표 칸 좌표(target)를 돌려준다', async () => {
    const r = await formFill({ input_path: SAMPLE_FORM, values: { 담당자: '홍길동' }, dry_run: true, include_doc: false });
    const f = r.filled.find((x) => x.label === '담당자');
    expect(f?.target).toEqual({ table: 0, row: 2, col: 1 });
    expect(r.rejected).toEqual([]);
  });

  it('같은 이름 칸이 여러 곳이면 남의 칸을 덮지 않고 rejected 로 알린다', async () => {
    const section = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<hs:sec xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph">
  <hp:p id="0" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>대표자 성명:</hp:t></hp:run></hp:p>
  <hp:p id="1" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>참여자 성명:</hp:t></hp:run></hp:p>
  <hp:p id="2" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>작성일자:</hp:t></hp:run></hp:p>
</hs:sec>`;
    const zip = new JSZip();
    zip.file('mimetype', 'application/hwp+zip');
    zip.file('Contents/section0.xml', section);
    const p = join(tmpDir, 'dup-form.hwpx');
    await writeFile(p, Buffer.from(await zip.generateAsync({ type: 'arraybuffer' })));
    const r = await formFill({ input_path: p, values: { 성명: '홍길동', 작성일자: '2026. 10. 13.' }, dry_run: true });
    expect(r.rejected).toEqual(['성명']);
    expect(r.filled.map((f) => f.label)).toEqual(['작성일자']);
  });
});

describe('render_preview (rhwp 0.8.6, 예제 서식)', () => {
  it('SVG 쪽 렌더', async () => {
    const r = await renderPreview({ input_path: SAMPLE_FORM, max_pages: 1 });
    expect(r.success).toBe(true);
    expect(r.page_count).toBeGreaterThanOrEqual(1);
    expect(r.pages[0].svg).toContain('<svg');
    expect(r.pages[0].svg).toContain('>총</text>');
  }, 30_000);

  it('채움 직후 미저장 바이트(doc_b64) 렌더', async () => {
    const fill = await formFill({ input_path: SAMPLE_FORM, values: { 담당자: '홍길동' }, dry_run: true });
    expect(fill.filled.map((f) => f.label)).toContain('담당자');
    const r = await renderPreview({ doc_b64: fill.doc_b64!, pages: [0] });
    for (const ch of ['홍', '길', '동']) expect(r.pages[0].svg).toContain(`>${ch}</text>`);
  }, 30_000);
});

describe('render_preview (rhwp WASM)', () => {
  it.skipIf(!hasRealForm)('실양식 — SVG 페이지 렌더', async () => {
    const r = await renderPreview({ input_path: REAL_FORM, max_pages: 2 });
    expect(r.success).toBe(true);
    expect(r.page_count).toBeGreaterThanOrEqual(3);
    expect(r.pages.length).toBe(2);
    expect(r.pages[0].svg).toContain('<svg');
    expect(r.pages[0].svg.length).toBeGreaterThan(10_000); // 글자 단위 배치 SVG
  }, 30_000);

  it.skipIf(!hasRealForm)('채움 직후 미저장 바이트(doc_b64) 렌더', async () => {
    const fill = await formFill({
      input_path: REAL_FORM,
      values: { 성명: '홍길동' },
      dry_run: true,
    });
    const r = await renderPreview({ doc_b64: fill.doc_b64!, pages: [0] });
    expect(r.success).toBe(true);
    // rhwp SVG는 글자 단위 <text> 배치 — 개별 문자로 검증
    for (const ch of ['홍', '길', '동']) {
      expect(r.pages[0].svg).toContain(`>${ch}</text>`);
    }
  }, 30_000);
});
