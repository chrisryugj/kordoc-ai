/**
 * KorDoc AI v2 — 사이드카 RPC 계약 (정본)
 *
 * 프론트(src/)는 이 파일을 `import type` 으로 읽고, 사이드카 핸들러는 이 모양대로 돌려준다.
 * 메서드를 추가·변경하면 여기부터 고친다. Rust 화이트리스트(src-tauri/src/commands/sidecar_cmd.rs)도 같이.
 *
 * 공통 규칙
 * - 경로는 전부 절대 경로 문자열. 사이드카가 validatePath 로 검사한다.
 * - 오래 걸리는 호출은 params 에 `__stream: string`(프론트가 만든 고유 표지)을 붙이면
 *   진행률(`progress`)·AI 토큰(`ai_token`) 알림에 같은 `stream` 이 실려 온다.
 *   Rust 는 모든 알림을 Tauri 이벤트 `sidecar:notify` { method, params } 로 넘긴다.
 *   취소: `cancel` { stream }.
 * - 저장하는 호출은 `output_path`(파일) 또는 `output_dir`(폴더)를 받는다. 없으면
 *   설정의 출력 폴더 → 그것도 없으면 원본 옆(원본이 없으면 문서 폴더). 같은 이름이 있으면 `이름 (2).확장자` 로 피한다
 *   — output_path 를 줘도 기존 파일·원본은 덮어쓰지 않는다 (예외: 폴더 감시 결과는 같은 원본마다 갱신, write_file 은 overwrite).
 * - 실패는 JSON-RPC 오류(사람이 읽을 한국어 문장). 일부만 실패하는 일괄 작업은 결과 안에 담는다.
 */

import type { Settings } from './index.js';

// ── 공통 ──

export type DocFormat = 'hwp' | 'hwp3' | 'hwpx' | 'hwpml' | 'pdf' | 'xls' | 'xlsx' | 'docx' | 'pptx' | 'image' | 'md' | 'txt' | 'csv' | 'unknown';

export interface FileEntry {
  path: string;
  name: string;
  size: number;
  format: DocFormat;
  /** 고친 시각 (ms) */
  modified?: number;
}

export interface PagePreview {
  page: number;
  /** pt 단위 원본 크기 */
  width: number;
  height: number;
  /** data:image/png;base64,... */
  data_url: string;
}

export interface LintFinding {
  rule: string;
  severity: 'error' | 'warning' | 'info';
  message: string;
  line?: number;
  excerpt?: string;
  suggestion?: string;
  /** 바꿀 말이 정해진 지적(쉬운 말·순화어·날짜 띄어쓰기) — lint_fix 로 서식 그대로 고칠 수 있다 */
  fix?: { from: string; to: string };
  /** 화면에 보일 갈래 이름 (규칙 코드 대신, 예: 날짜 표기·금액 표기) */
  category?: string;
  /** 걸린 곳을 감싼 낱말들 (마크다운 표지를 걷어 낸 화면용 발췌) */
  context?: string;
  /** 걸린 곳이 있는 쪽 (알 때만, 1부터) */
  page?: number;
}

export type RedactRule = 'rrn' | 'phone' | 'email' | 'card' | 'account' | 'passport' | 'driver' | 'brn' | 'crn' | 'ip' | 'name' | 'address';

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface Citation {
  n: number;
  /** 빈 문자열이면 답이 없는 조각 번호를 단 것 (verified false) */
  path: string;
  page?: number;
  heading?: string;
  excerpt: string;
  /** 인용 검증: 이 번호를 단 문장들의 숫자·날짜·금액·비율이 근거 조각 원문에 모두 있음 (표기 차이는 정규화해 비교) */
  verified: boolean;
  /** 근거 조각에 없는 숫자 표현 (답에 적힌 그대로) */
  mismatch?: string[];
}

export interface BatchItemResult {
  path: string;
  ok: boolean;
  output_path?: string;
  error?: string;
  /** 결과 한 줄 (예: 한글로 바꾸기에서 고른 서식) */
  note?: string;
  /** 만들기는 했지만 사용자가 확인할 것 (예: 서식 그대로 옮기지 못해 다시 짬) */
  warnings?: string[];
}

// ── 메서드 표: 이름 → [params, result] ──

export interface RpcMethods {
  // ── 시스템 (methods/system.ts) ──
  ping: [Record<string, never>, 'pong'];
  system_info: [Record<string, never>, SystemInfo];
  engine_selftest: [{ ocr?: boolean; llama?: boolean }, { ok: boolean; steps: Array<{ name: string; ok: boolean; ms: number; detail?: string }> }];
  get_settings: [Record<string, never>, Settings];
  /** dismiss_broken: 깨진 설정 파일 안내를 닫는다(화면의 "안내 닫기"). 값을 넣은 저장도 안내를 닫고, 빈 저장({})은 닫지 않는다 */
  update_settings: [{ settings: DeepPartial<Settings>; dismiss_broken?: boolean }, Settings];
  open_folder: [{ path: string }, boolean];
  open_file: [{ path: string }, boolean];
  /** 탐색기·Finder 에서 파일을 선택한 채로 폴더 열기 */
  reveal_file: [{ path: string }, boolean];
  list_files: [{ path: string }, Array<{ name: string; is_dir: boolean; size: number }>];
  /** 파일·폴더 섞인 목록 → 지원 문서만 펼친 목록 (폴더는 하위까지, 최대 2,000개) */
  /** truncated: 문서가 2,000개를 넘었거나 폴더가 12단계보다 깊어 일부만 담았다 (나머지가 있다고 알릴 것) */
  scan_paths: [{ paths: string[] }, { files: FileEntry[]; skipped: number; truncated?: boolean }];
  read_batch_manifest: [{ path: string }, { action: string; files: string[]; created_at?: string }];
  detect_mcp_env: [Record<string, never>, McpEnv];
  /** 동봉 Node + 동봉 kordoc/dist/mcp.js 경로로 등록 (npx 불필요). env: 폐쇄망 모드면 KORDOC_OFFLINE=1, root_dir 이면 KORDOC_ROOT, 늘 KORDOC_MODEL_CACHE(앱의 OCR 모델).
   *  wider: 지금 폴더 제한(root)이 걸린 등록을 더 넓게(제한 없음·그 밖의 폴더) 바꾸려 해 쓰지 않은 것. 화면이 사용자에게 물은 뒤 allow_wider 로 다시 부른다 */
  install_mcp_config: [{ clients: string[]; root_dir?: string; allow_wider?: boolean }, { installed: string[]; failed: Array<{ client: string; error: string }>; wider?: Array<{ client: string; root: string }> }];
  /** handwriting: 손글씨 다시 읽기 모델(검사값까지 맞는지). 없으면 kordoc 에 손글씨 모델 없이 맡긴다(core/ocr/models.ts gatedOcr) */
  models_status: [Record<string, never>, { ocr: { ready: boolean; dir: string }; formula: { ready: boolean; dir: string }; handwriting: { ready: boolean; path: string; size_mb: number } }];
  /** 폐쇄망 반입: 폴더에서 OCR 모델 파일(det.onnx·rec_korean.onnx·rec_korean.yml) 가져오기 */
  models_import: [{ dir: string }, { imported: string[] }];
  /** 손글씨 다시 읽기 모델 받기 (인터넷 필요, 약 15MB, 앱의 관문·통신 기록을 거친다). 진행률은 progress 알림 */
  models_handwriting_download: [Record<string, never>, { path: string }];

  // ── 문서 (methods/documents.ts, 전부 로컬) ──
  doc_info: [{ path: string; password?: string }, DocInfo];
  /** page_texts: 쪽마다 글도 함께 (작업 도구 read_document 가 긴 문서를 쪽 단위로 잘라 이어 읽을 범위를 알리려고. md 만) */
  convert: [ConvertParams & { path: string; save?: boolean; page_texts?: boolean }, ConvertResult];
  convert_batch: [ConvertParams & { paths: string[] }, { results: BatchItemResult[]; output_dir: string }];
  /** 쪽 미리보기 — HWP·HWPX(kordoc 렌더), PDF(pdfium), 이미지. 그 밖은 오류 'NO_LAYOUT:' 로 시작 → 프론트는 글 보기로.
   *  pages 없으면 앞 5쪽, 한 번에 20쪽까지. 이미지는 width·height 가 원본 px */
  render_pages: [{ path: string; pages?: string; max_width?: number; password?: string }, { page_count: number; pages: PagePreview[] }];
  /** 한글 문서 쪽 미리보기(kordoc 조판, 쪽 다듬기·쪽 찾기와 같은 조판) — 열면 엔진이 조판 결과를 들고 있고 쪽 SVG 를 꺼내 준다.
   *  path 나 data_b64(편집기에서 내보낸 것·생성 미리보기) 중 하나. sizes 는 쪽마다 [폭, 높이] pt. 못 그리면 'NO_LAYOUT:' 오류 */
  preview_open: [{ path?: string; data_b64?: string; password?: string }, { id: string; page_count: number; sizes: number[] }];
  /** pages 는 1부터, 한 번에 12쪽까지. 닫힌 미리보기는 'PREVIEW_GONE:' 오류 → 화면이 다시 연다 */
  preview_pages: [{ id: string; pages: number[] }, { pages: Array<{ page: number; svg: string }> }];
  /** 다 봤다 (잠시 뒤 엔진이 놓는다) */
  preview_close: [{ id: string }, { ok: true }];
  /** HWP·HWPX 는 조판 그대로(rhwp 쪽 SVG → Chromium 인쇄, 실패 시 kordoc 렌더), 그 밖은 글 변환 후 인쇄용 PDF. Chromium(Edge·Chrome) 필요 — 없으면 안내 오류 */
  /** overwrite: 저장 창에서 고른 경로라 있는 파일을 바꾼다. 없으면 같은 이름이 있을 때 (2) 를 붙인다 */
  /** warnings: 원본대로 그리지 못해 대체 렌더로 만든 PDF (조판이 다를 수 있음) */
  export_pdf: [{ path: string; output_path?: string; overwrite?: boolean }, { output_path: string; warnings?: string[] }];
  /** save: false 면 읽기만 하고 .md 파일을 만들지 않는다(output_path 는 빈 글) */
  ocr: [{ input_path: string; output_path?: string; pages?: string; engine?: 'local' | 'ai'; force?: boolean; save?: boolean }, { success: boolean; output_path: string; markdown: string; page_count?: number; engine: 'local' | 'ai'; warnings?: string[]; error?: string }];
  compare: [{ old_path: string; new_path: string; export?: 'html' | 'md' | 'xlsx'; output_path?: string }, CompareResult];
  /** allow_empty: 표가 없으면 오류 대신 빈 결과(일괄 처리에서 "뽑을 것 없음"으로) */
  tables_extract: [{ path: string; format: 'xlsx' | 'csv' | 'md'; pages?: string; only_data?: boolean; output_path?: string; allow_empty?: boolean }, TablesResult];
  /** 공문서 작성 메타 — 프리셋·기관·내장 서식 */
  gongmun_meta: [Record<string, never>, GongmunMeta];
  generate_hwpx: [GenerateParams, { output_path?: string; warnings: string[]; lint: LintFinding[]; preview?: PagePreview[]; preview_hwpx_b64?: string }];
  template_fields: [{ template?: string; path?: string }, { fields: Array<{ name: string; label?: string; multiline?: boolean; value?: string }>; body_pii?: string[] }];
  /** rejected: 같은 이름 칸이 사용자 서식 여러 곳에 있어 넣지 않은 이름 */
  template_fill: [{ template?: string; path?: string; values: Record<string, string>; output_path?: string }, { output_path: string; filled: string[]; unmatched: string[]; rejected?: string[] }];
  /** 명부(xlsx·csv) 한 줄 = 문서 한 장 */
  /** org(기본 true): 명부에 없는 칸은 내 기관 정보로. 날짜·전화 열은 같은 모양으로. output_dir 는 한 장이라도 만들었을 때만(아니면 ''). 파일 번호는 1부터.
   *  rejected: 같은 이름 칸이 양식 여러 곳에 있어 넣지 않은 열 */
  mail_merge: [{ template_path?: string; template?: string; data_path: string; name_column?: string; output_dir?: string; org?: boolean }, { outputs: string[]; failed: Array<{ row: number; error: string }>; output_dir: string; rejected?: string[] }];
  /** 명부를 돌리기 전에 짝 보기 — 명부 열마다 들어갈 양식 칸, 양식 칸마다 채울 열(없으면 내 기관 정보 값) */
  mail_merge_plan: [{ template_path?: string; template?: string; data_path: string; org?: boolean }, MailMergePlan];
  /** 명부(엑셀·CSV) 읽기: 머리 줄과 값 줄(엑셀 줄 번호, 보이는 글·날짜·전화 모양 맞춤) */
  roster_read: [{ path: string }, { header: string[]; rows: Array<{ row: number; cells: string[] }> }];
  /** 새로 쓰기 작업 사본 경로 — 앱 데이터 폴더의 '작업 사본'(문서 폴더에 초안이 쌓이지 않게). 같은 이름이 있으면 (2) */
  working_path: [{ name: string }, { path: string; dir: string }];
  /** 공문서 표기법 검사 (kordoc 표기 규칙) — text 또는 path */
  lint: [{ text?: string; path?: string; numbers?: boolean; styles?: boolean; munche?: boolean }, { findings: LintFinding[]; counts: { error: number; warning: number; info: number } }];
  /** 개인정보 마스킹 — HWPX·HWP 는 서식 그대로(+잔존 재검사), 그 밖은 가린 .md */
  /** keep: 가리지 않고 남길 글(기관 대표번호·담당 공무원 이름 등). PDF·스캔·그림은 검은 상자를 칠한 쪽 그림 PDF(글자층 없음). also_pdf: 한글 문서를 가린 뒤 PDF 로도 */
  /** output_dir: output_path 가 없을 때 저장할 폴더. 이름은 <원래 이름>_공개용.<확장자>, 같은 이름이 있으면 (2) */
  redact: [{ path: string; rules?: RedactRule[]; mask_char?: string; dry_run?: boolean; output_path?: string; output_dir?: string; keep?: string[]; also_pdf?: boolean }, RedactResult];
  /** notes: 파일마다 남은 곳의 까닭 (한 장 가리기 결과의 notes 와 같다) */
  redact_batch: [{ paths: string[]; rules?: RedactRule[]; mask_char?: string; output_dir?: string; keep?: string[] }, { results: Array<BatchItemResult & { total?: number; residual?: number; notes?: string[] }>; output_dir: string }];
  /** anchor 가 "(인)" 인데 문서에 없으면 "(서명 또는 인)"·"(서명)", 그다음 발신명의(예: 가온시장)의 끝 글자에 찍는다(관인은 발신명의 끝 글자가 가운데 오게).
   *  찍을 자리가 없으면 저장하지 않고 placed: 0, output_path: '', reason(이유와 할 일). anchor: 실제로 찍은 자리 글자 */
  /** 첫 서명 자리 한 곳에만 찍는다. others: 찍지 않고 둔 (인) 자리 수 (남의 서명 자리일 수 있다) */
  seal: [{ path: string; image_path: string; anchor: string; output_path?: string }, { output_path: string; placed: number; anchor?: string; reason?: string; others?: number }];
  /** 고친 글(md)을 원본 HWPX·HWP 에 서식 그대로 반영. 글은 convert(keep_layout:true) 로 뽑은 것 */
  /** 고른 표기 지적(fix)만 문서에 반영한 사본 — 서식 그대로(kordoc 패치·무결성 검사). HWPX·HWP */
  /** fixes[].count: 점검이 지적한 곳 수. 문서에서 찾은 같은 글이 더 많으면(그 뒤 문서가 바뀜·지적 밖 같은 글) 그 고치기는 건너뛴다 */
  lint_fix: [{ path: string; fixes: Array<{ from: string; to: string; count?: number }>; output_path?: string }, { output_path: string; replaced: number; applied: number; skipped: Array<{ reason: string; excerpt?: string }> }];
  patch_document: [{ path: string; markdown: string; output_path?: string }, { output_path: string; applied: number; skipped: Array<{ reason: string; excerpt?: string }> }];
  validate_hwpx: [{ path: string }, { ok: boolean; issues: Array<{ severity: string; message: string; part?: string }> }];
  /** 폴더 감시 — 새 문서가 들어오면 자동 변환. 알림 `watch_event` { id, path, ok, output_path?, error? }.
   *  out_dir 없으면 설정 출력 폴더 → 감시 폴더 안 '변환 결과'. 하위 폴더 구조 그대로, 같은 원본은 덮어씀.
   *  결과 이름은 원래 확장자를 넣어 <이름>_<확장자>.<형식> (공문_hwpx.md). out_dir 가 감시 폴더와 같거나 그 위면 거절 */
  /** since: 다시 걸 때 처음 건 시각(started_at). 그 뒤 들어온 문서 가운데 결과가 없거나 낡은 것을 바꾼다 */
  watch_start: [{ dir: string; out_dir?: string; format?: 'md' | 'html' | 'txt'; since?: string }, { id: string }];
  watch_stop: [{ id: string }, boolean];
  watch_list: [Record<string, never>, Array<{ id: string; dir: string; out_dir: string; format: string; processed: number; started_at: string }>];
  /** failed: 합치지 못한 파일과 이유 (없으면 빈 배열). 하나도 못 합치면 오류. file_count 는 실제로 합친 파일 수 */
  merge_files: [{ files: string[]; output_path?: string; mode?: 'native' | 'markdown' }, MergeFilesResult];
  /** output_dir 를 주면 그 안에 <원래 이름>_나누기 폴더(output_dir 이름이 이미 그것이면 그 폴더). 없으면 저장 폴더의 <원래 이름>_나누기.
   *  결과 폴더가 이미 있고 비어 있지 않으면 <원래 이름>_나누기 (2) … 새 폴더 (덮어쓰지 않음). output_dir 는 실제로 쓴 폴더 */
  /** notice: 보안 설정 PDF 라 쪽을 그림으로 나눴다 */
  split_pdf: [{ input_path: string; output_dir?: string; mode?: 'each' | 'range'; ranges?: string }, { success: boolean; output_dir: string; output_files: string[]; total_pages: number; notice?: string }];
  /** output_dir 를 주면 그 안에 <원래 이름>_나누기 폴더(output_dir 이름이 이미 그것이면 그 폴더). 결과 폴더가 이미 있고 비어 있지 않으면 (2) … 새 폴더. output_dir 는 실제로 쓴 폴더 */
  split_hangul: [{ path: string; output_dir?: string; mode?: 'auto' | 'section' | 'pagebreak' }, { output_dir: string; output_files: string[]; sections: number; page_breaks: number }];
  pdf_page_count: [{ input_path: string }, { page_count: number }];
  pdf_extract_pages: [{ input_path: string; pages: string; mode?: 'include' | 'exclude'; output_path?: string }, unknown];
  /** PDF 작업 화면: 넣은 파일을 쪽 단위 원본으로. PDF 가 아니면(그림·한글·워드 …) 임시 PDF 로 바꾼다 */
  pdf_open: [{ path: string }, PdfWorkSource];
  /** 쪽 그림(JPEG data URL). pages "1-20", 한 번에 40쪽까지, width 는 그림 폭(px) */
  pdf_thumbs: [{ path: string; pages?: string; width?: number }, { page_count: number; pages: Array<{ page: number; data_url: string }> }];
  /** 쪽 조립: 결과 파일마다 넣을 쪽을 차례로 (합치기·뽑기·지우기·순서·돌리기·나누기 모두) */
  pdf_compose: [PdfComposeParams, PdfComposeResult];
  /** 쪽을 그림 파일로 (PNG·JPG, dpi 72~300): path(+pages) 의 쪽, 또는 items(작업 화면의 쪽 차례·돌린 각). PDF 가 아니면 PDF 로 바꾼 뒤.
   *  source 는 이름·기본 폴더를 정할 원래 파일 */
  pdf_to_images: [{ path?: string; pages?: string; items?: PdfComposePage[]; format?: 'png' | 'jpg'; dpi?: number; output_dir?: string; source?: string }, { output_dir: string; files: string[] }];
  /** 고른 프린터(없으면 기본)로 바로 보낸다 — 인쇄 대화상자 없음. HWP·HWPX 는 rhwp 조판 PDF 로 바꿔 보낸다 */
  /** warnings: 다른 방식으로 그렸거나(대체 렌더) 다시 짠(워드·엑셀) 문서 — "파일 이름: 알림" */
  /** warnings 는 "파일 이름: 알림", file_notes 는 같은 알림을 경로와 함께 (화면은 경로로 줄을 찾는다: 다른 폴더의 같은 이름 파일) */
  print_files: [{ files: string[]; printer?: string }, { queued: number; jobIds: string[]; failed: Array<{ file: string; reason: string }>; warnings?: string[]; file_notes?: FileNote[] }];
  list_printers: [Record<string, never>, Array<{ name: string; isDefault: boolean; status: 'ready' | 'offline' | 'error'; driver?: string }>];
  // 기존 양식·편집 세션 (FillWizard·DocEditor 그대로) — form_schema·form_fill·patch_blocks·render_preview·edit_* 는 v1 모양 유지

  // ── 받은 공문 (methods/inbox.ts) ──
  /** 받은 공문을 읽어 보낸 곳·문서번호·제목·요청 사항·기한을 뽑아 목록에 넣는다 (AI 없이, 같은 파일은 다시 읽어 갱신) */
  inbox_add: [{ paths: string[] }, { items: InboxItem[]; failed: Array<{ path: string; error: string }> }];
  inbox_list: [Record<string, never>, { items: InboxItem[] }];
  /** 사람이 고친 기한·상태·메모 (due null 이면 뽑은 기한으로 되돌림) */
  inbox_update: [{ id: string; status?: 'todo' | 'done'; due?: string | null; note?: string }, InboxItem];
  inbox_remove: [{ id: string }, boolean];
  /** 접수대장 엑셀 — 접수일·보낸 곳·문서번호·시행일·제목·요청 사항·기한·상태·메모·파일 (할 일 먼저 기한 순) */
  inbox_export: [{ output_path?: string }, { output_path: string; count: number }];

  // ── 법령 근거 확인 (methods/law.ts) ──
  /** 글·문서 속 「법령명」 제N조(제N항제N호가목) 인용을 찾아 법제처 현행 법령과 대조 (인터넷·OC 필요, 폐쇄망이면 찾기만).
   *  인용 문장과 조문 내용 맞춰 보기(낱말 겹침, ai 가 false 가 아니고 AI 가 연결돼 있으면 앞의 몇 건은 AI 판단),
   *  문서 날짜(as_of, 없으면 글의 시행일·날짜 줄) 당시 조문과 현행 비교 */
  law_check: [{ text?: string; path?: string; ai?: boolean; as_of?: string }, LawCheckResult];
  /** 설정의 OC 로 법제처에 한 번 물어 연결 확인 */
  law_test: [Record<string, never>, { ok: boolean; error?: string }];

  // ── 결재 전 점검 (methods/review.ts) ──
  /** AI 없이 빠른 검사를 한 목록으로 — 표기법·날짜와 요일·표 합계·끝. 표시·빈칸 안내 글자·남은 개인정보(정보공개 기준, keep 제외). 쪽은 알 때만 */
  precheck: [{ path: string; munche?: boolean; keep?: string[] }, PrecheckResult];
  /** 글이 처음 나오는 쪽 (한글은 rhwp 조판, PDF 는 쪽 글. 못 찾거나 쪽이 없는 형식은 null) */
  find_pages: [{ path: string; texts: string[] }, { pages: Array<number | null> }];
  /** 쪽 맞춤 다듬기: 넘친 한두 줄(줄 간격 5·10%p)·쪽 끝 제목(다음 문단과 함께)·쪽을 넘는 표의 제목 줄 반복을 고친 사본 "이름_쪽맞춤.hwpx".
   *  쪽은 kordoc 조판으로 잰다. 고칠 곳이 없으면 사본 없이(output_path 없음) 결과만. HWP 는 HWPX 로 */
  page_fit: [{ path: string; output_path?: string }, PageFitResult];

  // ── AI (methods/ai.ts) ──
  ai_status: [Record<string, never>, AiStatus];
  /** 연결 시험 — 짧은 질문 한 번 */
  ai_test: [Record<string, never>, { ok: boolean; latency_ms: number; sample?: string; error?: string }];
  /** 저장 전 설정값으로 모델 목록 (OpenAI 호환 서버). slot: 저장된 키를 꺼낼 칸 — 기관 서버(openai, 기본)·이 PC 서버(local) */
  ai_list_models: [{ base_url?: string; api_key?: string; slot?: 'openai' | 'local' | 'anthropic' | 'gemini' }, { models: string[] }];
  /** 이 PC 에서 켜진 로컬 모델 서버 찾기 — 127.0.0.1 의 잘 알려진 포트(Ollama·LM Studio·llama.cpp 서버·vLLM 등)에 /v1/models */
  ai_local_servers: [Record<string, never>, { servers: LocalModelServer[] }];
  /** 구독 프로그램(Claude Code·Codex·Antigravity CLI) 설치·로그인 상태. provider 가 없으면 모두. 폐쇄망·기관 차단이면 프로그램을 띄우지 않는다 */
  ai_subscription_status: [{ provider?: 'claude-code' | 'codex' | 'gemini-cli' }, { statuses: SubscriptionStatus[] }];
  /** 구독 프로그램이 고를 수 있게 내놓는 모델 (모델을 부르지 않음). id 가 빈 값이면 프로그램 기본 모델 */
  ai_subscription_models: [{ provider: 'claude-code' | 'codex' | 'gemini-cli' }, { models: Array<{ id: string; label: string }> }];
  /** 구독 프로그램을 그 프로그램의 공식 업데이트 명령으로 새 판으로 (전후 판 번호). 폐쇄망·기관 차단·기관이 위치를 정한 경우는 거절.
   *  (Antigravity CLI 는 `agy update`) */
  ai_subscription_update: [{ provider: 'claude-code' | 'codex' | 'gemini-cli' }, { ok: boolean; before?: string; after?: string; message: string }];
  ai_warmup: [Record<string, never>, { gpu: string | false; context_size: number }];
  llm_catalog: [Record<string, never>, LlmCatalogItem[]];
  llm_list: [Record<string, never>, Array<{ path: string; name: string; size: number }>];
  /** 추천 모델 받기 (인터넷 필요, 이어받기). 진행률은 progress 알림 */
  llm_download: [{ id: string }, { path: string }];
  /** 폐쇄망 반입: 가진 .gguf 파일을 앱 모델 폴더로 복사 */
  llm_import: [{ path: string }, { path: string }];
  llm_delete: [{ path: string }, boolean];
  ai_summarize: [{ path?: string; text?: string; style?: 'standard' | 'briefing' | 'review' | 'action'; length?: 'short' | 'medium' | 'long' }, { summary: string; redacted: number }];
  /** 문서와 대화 — 근거 조각 번호 [n] 인용 + 인용 검증. unsupported = 숫자가 있는데 [n] 을 달지 않은 문장 */
  ai_chat: [{ paths: string[]; question: string; history?: ChatMessage[] }, { answer: string; citations: Citation[]; redacted: number; unsupported?: string[] }];
  /** 공문서 초안 — 결과 markdown 은 generate_hwpx 로 바로 넣을 수 있는 모양.
   *  kind: 'reply'(받은 공문에 회신 — references[0] 이 받은 공문) · 'complaint'(민원 답변) · 'minutes'(메모 → 회의록) · 'onepage'(긴 문서 → 한 장 보고) · 'press'(보도자료). 없으면 preset 을 따른 일반 초안 */
  /** org: 우리 기관 서식 묶음에 그 갈래 문서가 있으면 구성·표현을 따름 (기본 켬, false 면 끔). 결과 org = 따른 갈래·대표 문서 */
  ai_draft: [{ instruction: string; preset?: string; kind?: 'reply' | 'complaint' | 'minutes' | 'onepage' | 'press' | 'memo'; references?: string[]; length?: 'short' | 'medium' | 'long'; org?: boolean }, { markdown: string; redacted: number; org?: { kind: string; label: string; title: string; count: number }; note?: string }];
  /** gaejosik: 개조식으로 · narrative: 서술문으로 · public: 쉬운 공공언어로(행정 용어 순화) · press: 보도자료 문체 */
  /** note: 되돌리지 못한 가림 꼴(●)이 남았다는 알림 */
  ai_rewrite: [{ text: string; mode: 'polish' | 'concise' | 'formal' | 'plain' | 'expand' | 'english' | 'gaejosik' | 'narrative' | 'public' | 'press' | 'custom'; instruction?: string }, { text: string; redacted: number; note?: string }];
  /** K팀장 검토 — AI 논리·숫자·날짜 검토 + 표기법 검사 결과를 함께 */
  ai_review: [{ path: string }, { summary: string; issues: ReviewIssue[]; lint: LintFinding[]; redacted: number }];
  /** 참고 문서·지시를 읽고 서식 칸에 넣을 값 제안. guides = 칸별 안내문(누름틀 안내 글자), instruction = 무슨 문서를 쓰는지(예: "체육대회 개최 안내 공문") */
  /** 편집기 AI 한 차례 — 대화(user·assistant·tool 결과)와 앱 도구 목록 → 글 + 도구 호출. 도구는 화면 쪽 루프가 편집기에서 실행한다 */
  ai_agent_step: [{
    system: string;
    tools: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>;
    events: Array<
      | { role: 'user'; text: string; context?: string; /** 루프가 넣은 글(되묻기) — 사용자 요청이 아니다 */ auto?: boolean }
      | { role: 'assistant'; text: string; calls: Array<{ id: string; name: string; input: Record<string, unknown> }> }
      | { role: 'tool'; results: Array<{ id: string; name: string; output: string; isError?: boolean }> }
    >;
  }, { text: string; calls: Array<{ id: string; name: string; input: Record<string, unknown>; inputError?: string }>; redacted: number }];
  /** 서식대로 새로 쓰기 — 견본·양식의 서식은 두고 내용만 AI 가 지시·참고 문서대로 (kordoc 서식 베끼기 + 공문서 게이트). HWP 견본은 HWPX 로 낸다 */
  ai_template_write: [{ path: string; instruction: string; references?: string[]; output_path?: string }, {
    output_path: string; applied: number; skipped: string[]; redacted: number; converted: boolean;
    findings: Array<{ axis: '표기법' | '문체' | '윤문' | '구성'; rule: string; line: number; match: string; message: string; severity: 'error' | 'warning' | 'info'; suggest?: string }>;
  }];
  ai_fill_suggest: [{ fields: string[]; references: string[]; note?: string; instruction?: string; guides?: Record<string, string> }, { values: Record<string, string>; redacted: number; note?: string }];
  /** 여러 문서에서 같은 항목을 뽑아 표(xlsx, output_path 가 .csv 면 csv)로. rows 맨 앞에 "파일"(문서 이름) 칸이 붙는다.
   *  partial = 길어서 항목과 가까운 대목만 읽은 문서(빈칸이 "보지 못함"일 수 있다) */
  /** masked: 되돌리지 못한 가림 꼴(●)이 칸에 남은 문서 */
  ai_extract: [{ paths: string[]; columns: string[]; output_path?: string }, { rows: Array<Record<string, string>>; output_path: string; failed: BatchItemResult[]; partial?: string[]; masked?: string[] }];
  /** 장평·자간으로도 마지막 줄이 몇 글자 넘치는 문단만 AI 가 줄여 쓴다 — generate_hwpx 와 같은 옵션 */
  ai_fit_lines: [GenerateParams, { markdown: string; changes: Array<{ before: string; after: string }>; remaining: number }];

  // ── 작업 에이전트 (methods/agent.ts, core/agent-tools) ──
  /** 지시문과 도구 목록. 같은 목록을 MCP(번들 --mcp)도 쓴다 (앱 전용 도구는 빼고) */
  agent_tools: [Record<string, never>, { system: string; tools: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }> }];
  /** 도구 하나 실행 — 결과는 늘 새 파일(원본·기존 파일을 덮지 않음). files = 만든 파일 */
  /** scope: 사용자가 맡긴 것(붙인 파일·폴더와 이 대화에서 만든 파일, 사용자가 한 말). 주면 그 밖의 파일은 열지 않는다. seen: 도구가 찾아 준 파일(다른 판) */
  agent_tool_run: [{ name: string; input: Record<string, unknown>; scope?: { files: string[]; said: string[] } }, { output: string; summary: string; isError?: boolean; files?: string[]; seen?: string[]; /** 손으로 할 때 걸릴 분(효과 집계 기준 가정치) */ saved_min?: number }];

  // ── 직장인 문서 작업 묶음 (methods/documents.ts — A) ──
  /** PDF·워드·스캔본·엑셀 → 고칠 수 있는 한글(HWPX). 레이아웃 그대로가 아니라 글·표를 다시 조판 */
  /** preset: 'auto' 면 문서 모양을 보고 갈래를 고른다(확실하지 않으면 꾸밈 없이). style = 실제로 쓴 서식 */
  to_hwpx: [{ path: string; preset?: string; ocr?: 'auto' | 'force' | 'off'; output_path?: string }, { output_path: string; warnings: string[]; style: string }];
  to_hwpx_batch: [{ paths: string[]; preset?: string; output_dir?: string }, { results: BatchItemResult[]; output_dir: string }];
  /** 신구대조표를 한글 표(현행 | 개정안)로 — 규정·조례 개정 */
  /** 두 문서를 쪽 모양 그대로 나란히 놓고 바뀐 곳에 칠할 상자 (HWP·HWPX·PDF, 그 밖의 형식은 rows 만) */
  compare_visual: [{ old_path: string; new_path: string }, CompareVisualResult];
  compare_hwpx: [{ old_path: string; new_path: string; title?: string; output_path?: string }, { output_path: string; stats: CompareResult['stats'] }];
  /** 결재·공개용 합본 PDF — 본문 + 붙임 순서대로, 워터마크("대외비"·"사본" 등)·쪽번호 선택 */
  /** overwrite: output_path 에 이미 있는 파일을 덮어쓴다 (화면이 사용자에게 확인한 뒤만. 합칠 원본 자리는 덮어쓰지 않고 (2)) */
  /** warnings: 다른 방식으로 그린·다시 짠 문서("파일 이름: 알림"), 쪽 그림으로 넣은 보안 PDF */
  bundle_pdf: [{ paths: string[]; output_path?: string; watermark?: string; page_numbers?: boolean; overwrite?: boolean }, { output_path: string; page_count: number; failed: BatchItemResult[]; warnings?: string[]; file_notes?: FileNote[] }];
  pdf_stamp: [{ path: string; watermark?: string; page_numbers?: boolean; output_path?: string }, { output_path: string; warnings?: string[] }];
  /** PDF 용량 줄이기 (결재 첨부 한도) — 그림만 줄여 글자는 그대로. target_mb 를 주면 한도 안에 들 때까지 단계를 올리고,
   *  allow_raster 면 그래도 넘을 때 쪽을 그림으로(글자 복사·검색 안 됨). 한글·워드는 PDF 로 바꾼 뒤 줄인다.
   *  원래 PDF 를 거의 못 줄였으면 저장하지 않고 output_path: null + note */
  pdf_shrink: [
    { path: string; level?: PdfShrinkLevel; target_mb?: number; allow_raster?: boolean; output_path?: string; output_dir?: string },
    PdfShrinkResult,
  ];
  /** 문서 속 그림만 폴더로 */
  /** allow_empty: 그림이 없으면 오류 대신 { count: 0, output_dir: '' } */
  extract_images: [{ path: string; output_dir?: string; allow_empty?: boolean }, { output_dir: string; count: number }];
  /** 그림 여러 장 → 한글 문서(HWPX) 하나. 받은 차례로, 그림 아래에 파일 이름. 넣지 못한 그림은 failed */
  images_to_hwpx: [{ paths: string[]; output_path?: string; output_dir?: string }, { output_path: string; count: number; failed: BatchItemResult[] }];
  /** 그림 크기·용량 줄이기 (파일마다 새 파일). shrink: 긴 변 1920px·품질 80(더 작아지지 않으면 안 만듦), 아니면 scale(%)이나 max_edge(px) */
  image_resize_batch: [{ paths: string[]; output_dir?: string; shrink?: boolean; max_edge?: number; scale?: number; quality?: number }, { results: BatchItemResult[]; output_dir: string }];
  /** 버전 찾기·최종본 찾기 — 같은 폴더·하위·바로 위 폴더에서 같은 문서의 판들을 고친 차례로 (core/versions) */
  /** root: 이 폴더 안의 파일만 견준다 (MCP 허용 폴더) */
  find_versions: [{ path: string; root?: string }, VersionsResult];
  /** 여러 문서에서 낱말 찾기 (파싱 결과 캐시) */
  search_files: [{ paths: string[]; query: string; max_hits?: number }, { results: Array<{ path: string; hits: Array<{ page?: number; excerpt: string }> }>; searched: number; failed: number; truncated?: boolean }];
  /** 취합 — 같은 서식으로 받은 문서 여러 개 → 칸 이름 후보 */
  collect_fields: [{ paths: string[] }, { fields: Array<{ label: string; count: number }> }];
  /** 취합 — 고른 칸들을 문서마다 한 줄로 엑셀 */
  collect_run: [{ paths: string[]; fields: string[]; output_path?: string }, { output_path: string; rows: number; failed: BatchItemResult[] }];
  /** 문서 수합 — 부서 명단 읽기: 붙여 넣은 글(줄·쉼표마다 하나) 또는 명단 파일(엑셀·CSV 의 부서 열, 한글·워드·PDF 의 첫 표나 줄) */
  collect_roster: [{ text?: string; path?: string }, { names: string[] }];
  /** 문서 수합 — 부서 제출물(HWPX·HWP·엑셀·CSV·PDF·워드 섞임) → 엑셀 한 장(제출물마다 한 줄·합계 행·빈 필수 칸 노란 표시 + "제출 현황" 시트)
   *  + 미제출 부서·독촉 글. 같은 서식은 칸(누름틀·라벨 표)으로, 엑셀은 열 이름을 맞춰 행으로 잇고, 다른 서식은 use_ai 면 AI 로 뽑고 아니면 separate 로.
   *  overwrite: 늦게 온 파일을 더 넣어 같은 파일을 다시 만들 때(사용자가 바꾸기를 확인함) */
  collect_gather: [CollectGatherParams, CollectGatherResult];
  /** 사용자가 고른 경로에 바이트 저장 (편집기 내보내기 등). 허용 확장자: hwp·hwpx·hml·pdf·md·txt·html·csv·xlsx·png */
  write_file: [{ path: string; data_b64: string; overwrite?: boolean }, { path: string }];
  /** preview: HWPX 의 빈 누름틀 안내문을 글로 넣은 미리보기 사본 (rhwp 가 안내문 폭을 0으로 잡아 뒤 글자가 겹치는 것 우회) */
  read_file_b64: [{ path: string; preview?: boolean }, { data_b64: string; name: string; size: number }];
  /** 내장 편집기로 열 바이트. token 은 editor_write 에 넘겨 HWP 저장 때 rhwp 가 빠뜨린 것을 원본에서 메운다(core/hwp-save).
   *  tracked: 변경 추적 문서 (rhwp 는 검토 기록이 섞인 화면용 본문을 읽는다. 저장하면 보이는 그대로 본문이 되고 추적 기록은 남지 않으며, 저장 보정을 하지 않는다). recover: 그 경로의 복구 사본을 연다 */
  /** expect_mtime_ms: 엔진이 다시 켜져 표를 다시 받을 때, 앱이 마지막으로 본 파일 수정 시각. 그사이 바깥에서 고쳤으면 그 시각을 표에 적어 다음 저장이 묻게 한다 */
  editor_open: [{ path: string; recover?: boolean; expect_mtime_ms?: number }, { data_b64: string; name: string; size: number; token: string; tracked: boolean; mtime_ms?: number }];
  /** 편집기 내보내기 저장 — HWP 는 token 의 원본으로 구역 끝 묶음·필드 글자 종류·새 탭 폭을 메우고, 편집기가 쓴 판이 아닌 파일을 덮기 전엔
   *  `.bak`(이미 있으면 날짜 백업)을 남긴다(token 이 없어도, core/files/backup).
   *  tails_lost: 되붙이지 못한 묶음이 있다 (한글에서 열어 확인하라고 알린다). backup: false 면 .bak 을 만들지 않는다 (앱 작업 사본) */
  /** force: 연 뒤 다른 프로그램이 고친 파일이라도 덮는다 (사용자가 덮어쓰기를 고른 뒤).
   *  엔진에 없는 token(엔진이 다시 켜짐, 다른 문서를 열어 원본 바이트를 놓음)으로 HWP 나 있는 파일을 쓰면 "편집기 엔진이 다시 시작돼" 로 거절한다:
   *  화면이 editor_open expect_mtime_ms 로 새 표를 받아 한 번 더 저장한다(src/lib/editor-write) */
  editor_write: [{ path: string; data_b64: string; token?: string; overwrite?: boolean; backup?: boolean; force?: boolean }, { path: string; backup_path?: string; tails_lost?: boolean; mtime_ms?: number }];
  /** 한글 편집기 복구 사본 (앱 데이터 폴더 recovery/, 문서 경로마다 하나) — 저장하지 않은 채 앱이 꺼져도 다음에 되살린다.
   *  되살리기는 editor_open recover. 지우는 건 저장했거나 사용자가 버렸을 때(recovery_discard). 목록으로 처음 보여 준 뒤 14일 지난 사본은 목록에서 지운다 */
  /** base_mtime_ms: 앱이 마지막으로 본 원본 수정 시각(열 때·저장할 때). 목록이 원본이 그 뒤 바뀌었는지(original_newer) 이것과 견준다 */
  recovery_write: [{ path: string; data_b64: string; title?: string; working?: boolean; base_mtime_ms?: number }, { ok: boolean }];
  /** path: 그 문서의 사본만 (한글 이름 조합 방식·Windows 대소문자는 같은 파일로 본다) */
  recovery_list: [{ path?: string }, { entries: RecoveryEntry[] }];
  recovery_discard: [{ path: string }, boolean];
  /** 이 PC의 작업 흔적 지우기 — 복구 사본·작업 사본·임시 폴더의 앱 파일. skipped: 쓰는 중이라 남은 것 */
  wipe_traces: [Record<string, never>, { removed: number; skipped: number }];
  /** 편집기에서 내보낸 HWPX 의 미리보기 사본 (read_file_b64 preview 와 같은 처리) */
  preview_bytes: [{ data_b64: string }, { data_b64: string }];

  // ── 서식함·내 기관 정보 (methods/documents.ts — A) ──
  /** 서식함: 내장(표준 기안문 2종 + 프리셋·기관별 시작 서식) + 사용자 등록(앱 데이터 폴더 templates/) */
  template_library: [Record<string, never>, { templates: TemplateEntry[] }];
  /** 내 기관 서식 등록 — HWP·HWPX 복사 + 분석 결과 저장 */
  template_add: [{ path: string; name?: string; category?: string }, TemplateEntry];
  template_remove: [{ id: string }, boolean];
  /** 서식 분석: 누름틀 칸(HWPX 는 kordoc, HWP 는 편집기에서 GetFieldList) · 라벨 표 칸 · 항목부호 단계 서식 */
  template_analyze: [{ path: string }, TemplateAnalysis];
  /** 내장 시작 서식 HWPX 만들기 (프리셋 + 기관 서식 + 내 기관 정보로 머리·끝 채움) */
  template_starter: [{ preset: string; agency?: string; output_path?: string }, { output_path: string }];
  /** 칸 이름 → 내 기관 정보·오늘 날짜로 채울 값 (기관명·부서·담당자·전화·시행일·결재직위1… 동의어 대응) */
  org_autofill: [{ fields: string[] }, { values: Record<string, string>; matched: string[] }];

  // ── 효과·보안 (methods/insight.ts — 리드) ──
  /** 효과 집계: 일 종류별 건수 × 기준 시간(가정치, 설정 impact.baselines 로 바꿈) — 이 PC 에만 기록 */
  usage_report: [{ range?: 'month' | 'all' }, UsageReport];
  usage_reset: [Record<string, never>, boolean];
  /** 보안 상태: 폐쇄망 모드·AI 공급자·자동 마스킹·이번 실행에서 인터넷으로 나간 횟수·최근 통신 기록 */
  security_status: [Record<string, never>, SecurityStatus];
  /** 예제로 해 보기 — 합성 예제 문서(가상의 가온시)를 앱 데이터 폴더로 복사하고 시연 흐름별 경로를 돌려준다 */
  samples_list: [Record<string, never>, { dir: string; note: string; scenarios: Array<{ id: 'precheck' | 'reply' | 'collect' | 'redact' | 'summary' | 'versions'; title: string; description: string; files: string[] }> }];

  // ── 한글 편집기(rhwp) (methods/editor.ts — 리드) ──
  /** 내장 rhwp-studio 를 127.0.0.1 임시 포트로 띄움. 프론트는 host_url 을 iframe 으로 (프로토콜: types/editor-bridge.ts) */
  editor_server: [Record<string, never>, { host_url: string; studio_version: string }];

  // ── 우리 서식으로 맞추기 (methods/style.ts — E) ──
  /** 견본 HWPX·HWP 에서 서식(용지·여백·본문 글꼴·줄 간격·항목 기호·단계별 글꼴·제목 모양·쪽 번호·표 모양) 읽기 */
  style_extract: [{ path: string }, { format: StyleFormat; warnings: string[] }];
  /** 서식 미리보기 — 가상의 짧은 글을 그 서식으로 만든 HWPX (rhwp 로 그린다) */
  style_preview: [{ style_id?: string; format?: StyleFormat }, { preview_hwpx_b64: string }];
  /** 읽은 서식을 이름 붙여 저장 (앱 데이터 폴더 styles/index.json) */
  style_save: [{ name: string; format: StyleFormat }, StyleEntry];
  style_list: [Record<string, never>, { styles: StyleEntry[] }];
  style_delete: [{ id: string }, boolean];
  /** 내용 문서(HWPX·HWP·PDF·워드·마크다운·글)를 그 서식으로 새 HWPX. "<원래 이름>_우리서식.hwpx" (덮어쓰지 않음) */
  style_apply: [{ source_paths: string[]; style_id?: string; sample_path?: string; output_dir?: string }, { results: BatchItemResult[]; output_dir: string; summary: string }];

  // ── 우리 기관 서식 묶음 (methods/style.ts) ──
  /** settle: 돌고 있는 넣기가 끝난 뒤의 목록 (멈춘 넣기도 그때까지 읽은 것은 넣는다) */
  org_corpus_list: [{ settle?: boolean }, OrgCorpusView];
  /** 한글 문서(HWP·HWPX)·폴더 넣기. 갈래는 서식 읽기로 정하고, 갈래마다 처음 넣은 문서가 대표 견본 */
  /** notice: 상한(2,000개·12단계)에 걸려 일부만 훑었을 때 */
  org_corpus_add: [{ paths: string[] }, { added: number; skipped: Array<{ path: string; reason: string }>; corpus: OrgCorpusView; notice?: string }];
  /** 갈래 바꾸기·대표 견본으로 정하기 */
  org_corpus_set: [{ id: string; kind?: string; exemplar?: boolean }, OrgCorpusView];
  org_corpus_remove: [{ id: string }, OrgCorpusView];
  /** 갈래의 대표 견본·구성·표현과 generate_hwpx 에 더할 값. 그 갈래 문서가 없으면 null */
  org_corpus_reference: [{ kind: string }, OrgReference | null];

  // ── 영수증으로 지출조서 (methods/receipt.ts, core/receipt) ──
  /** 영수증 그림(png·jpg·webp)·PDF 를 읽어 값 뽑기 (AI 없이 규칙). 글자층 PDF 는 OCR 하지 않는다.
   *  ai: AI 가 켜져 있으면 적요(용도) 한 줄·품목 정리만 AI 로 (외부 AI 면 자동 마스킹). ai_used 는 실제로 AI 를 썼는가 */
  receipt_read: [{ paths: string[]; ai?: boolean }, { receipts: ReceiptRead[]; ai_used: boolean; redacted: number; warnings: string[] }];
  /** 지출조서: 줄들 → 클립보드용 TSV·HTML 표 (+ save 면 HWPX). 등록한 기관 서식이 있으면 그 서식에 채우고(template 끄면 기본 서식),
   *  기본 서식은 합계 줄이 머리줄 바로 아래. save 가 false 면 파일 없이 표만.
   *  form_path: 이번에 고른 서식(공문에 붙일 지급조서 등, HWP·HWPX). 영수증 표가 있으면 영수증마다 한 줄, 표 밖 칸(지급총액·건수·기간·작성일·부서)도 채워
   *  "<서식 이름>_작성.hwpx" 로. 표가 없으면 표 밖 칸만. template 는 그 서식 이름 */
  receipt_report: [{ rows: ReceiptRow[]; save?: boolean; template?: boolean; form_path?: string; output_path?: string; output_dir?: string; title?: string },
    { output_path?: string; tsv: string; html: string; total: number; count: number; template?: string; warnings: string[] }];
  /** 기관 지출조서 서식(HWP·HWPX) 학습: 표 머리 칸 → 넣을 값 대응표. save 면 앱 데이터에 사본을 두고 설정(receipt)에 저장.
   *  ai: 이름으로 못 맞춘 칸을 AI 로 제안 */
  receipt_template_learn: [{ path: string; save?: boolean; ai?: boolean }, ReceiptTemplateInfo];
  /** 등록한 서식 보기 (없으면 null) */
  receipt_template_get: [Record<string, never>, ReceiptTemplateInfo | null];
  /** 대응표 고치기 (칸 차례대로 넣을 값) */
  receipt_template_set: [{ fields: Array<ReceiptColumn | ''> }, ReceiptTemplateInfo];
  /** 등록한 서식 지우기 (기본 서식으로) */
  receipt_template_clear: [Record<string, never>, boolean];
}

export type RpcMethod = keyof RpcMethods;
export type RpcParams<M extends RpcMethod> = RpcMethods[M][0];
export type RpcResult<M extends RpcMethod> = RpcMethods[M][1];

// ── 세부 타입 ──

export type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] };

export interface SystemInfo {
  app_version: string;
  kordoc_version: string;
  node_version: string;
  platform: string;
  data_dir: string;
  model_cache: string;
  ocr_models_ready: boolean;
  offline: boolean;
  ai_provider: Settings['ai']['provider'];
  llm_models: Array<{ path: string; name: string; size: number }>;
}

export interface McpEnv {
  /** stale: 등록은 있지만 지금 앱이 아닌 자리(지운 옛 설치·개발 빌드)를 가리킨다 → 다시 연결해야 한다.
   *  root: 그 등록에 걸린 폴더 제한(KORDOC_ROOT). 없으면 제한 없음 */
  clients: Array<{ id: string; name: string; installed: boolean; configured: boolean; stale?: boolean; root?: string; config_path: string }>;
}

export type PdfShrinkLevel = 'light' | 'normal' | 'strong';

/** PDF 작업 화면의 원본 하나 */
export interface PdfWorkSource {
  /** 쪽 그림·조립에 쓸 PDF (PDF 가 아닌 원본은 바꾼 임시 PDF) */
  source: string;
  converted: boolean;
  /** 보안 설정 PDF: 쪽을 그림으로 넣는다 (글자 복사·검색 안 됨) */
  secured: boolean;
  /** PDF 가 아닌 원본을 바꿀 때 엔진이 알린 것 (다른 방식으로 그림·다시 짬) */
  notice?: string;
  page_count: number;
  /** 보이는 방향 기준 크기(pt) */
  pages: Array<{ width: number; height: number }>;
}

/** 결과에 넣을 한 쪽: 원본 PDF 의 쪽(rotate 는 더 돌릴 각, 90 단위) 또는 빈 쪽(pt) */
export type PdfComposePage = { path: string; page: number; rotate?: number } | { blank: { width: number; height: number } };

export interface PdfComposeParams {
  /** 결과 파일마다: 이름(확장자 없어도 됨) 또는 경로, 넣을 쪽 차례 */
  outputs: Array<{ name?: string; output_path?: string; pages: PdfComposePage[] }>;
  /** 고른 저장 폴더 (없으면 설정 출력 폴더 → source 옆) */
  output_dir?: string;
  /** 사용자가 넣은 첫 원본 (임시 PDF 말고): 기본 저장 폴더·이름 */
  source?: string;
  watermark?: string;
  page_numbers?: boolean;
  /** 그림 줄이기 단계 (글자는 그대로) */
  shrink?: PdfShrinkLevel;
  /** 모든 쪽을 A4(보이는 방향대로 세로·가로)에 맞춰 가운데 */
  fit_a4?: boolean;
  overwrite?: boolean;
}

export interface PdfComposeResult {
  /** notice: A4 에 맞추며 입력 칸·메모를 쪽에 굳혔거나 못 넣은 것이 있을 때 화면에 띄울 알림 */
  outputs: Array<{ output_path: string; page_count: number; bytes: number; notice?: string }>;
  /** 쪽을 그림으로 넣은 보안 PDF 원본 */
  secured: string[];
}

export interface PdfShrinkResult {
  /** 저장한 파일 — 더 줄일 수 없어 저장하지 않았으면 null */
  output_path: string | null;
  before_bytes: number;
  after_bytes: number;
  /** 실제로 쓴 단계 (쪽을 그림으로 바꿨으면 'raster') */
  level_used: PdfShrinkLevel | 'raster' | null;
  images: number;
  images_shrunk: number;
  /** 한도를 줬을 때 한도 안에 들었는가 */
  under_target: boolean | null;
  /** 글자를 그대로 두었는가 (쪽을 그림으로 바꾸면 false) */
  text_kept: boolean;
  note?: string;
}

/** 한글 편집기 복구 사본 하나 (core/recovery) */
export interface RecoveryEntry {
  /** 사본이 대신하는 문서 경로 (되살린 뒤 저장할 곳) */
  path: string;
  name: string;
  format: 'hwp' | 'hwpx';
  title?: string;
  /** 앱 작업 사본(새로 쓰기 초안)이었다 */
  working?: boolean;
  saved_at: number;
  size: number;
  /** 원본 파일이 아직 있다 */
  exists: boolean;
  /** 앱이 마지막으로 본 뒤 원본이 바뀌었다 (한글 등에서 저장). 사본으로 열면 그 고침이 빠진다 */
  original_newer?: boolean;
}

export interface DocInfo {
  path: string;
  name: string;
  size: number;
  format: DocFormat;
  page_count?: number;
  title?: string;
  author?: string;
  created?: string;
  modified?: string;
  encrypted: boolean;
  /** 스캔 쪽이 있어 OCR 이 필요 */
  needs_ocr: boolean;
  /** 쪽 미리보기(render_pages) 가능 */
  has_layout: boolean;
  /** 파일을 고친 시각(ms). 화면이 디스크에서 바뀐 문서를 다시 읽는 데 쓴다 */
  mtime_ms?: number;
  /** 서식 보존 편집·채우기 가능 (HWPX) */
  editable: boolean;
  warnings: string[];
}

export interface ConvertParams {
  format?: 'md' | 'html' | 'json' | 'chunks' | 'txt';
  pages?: string;
  password?: string;
  ocr?: 'auto' | 'force' | 'off';
  /** 모든 표를 HTML 로 */
  html_tables?: boolean;
  /** 원본 표 구조 그대로 (patch_document 로 되돌릴 편집본) */
  keep_layout?: boolean;
  /** false 면 그림 파일 안 뽑음 */
  images?: boolean;
  output_dir?: string;
}

export interface ConvertResult {
  output_path?: string;
  /** md·html·txt 는 본문, json·chunks 는 JSON 문자열 */
  content: string;
  page_count?: number;
  warnings: string[];
  /** 쪽마다 글 (page_texts 를 준 md 변환, 쪽 번호를 매기는 문서만. 글이 없는 쪽은 빠질 수 있다) */
  page_texts?: Array<{ page: number; content: string }>;
}

export interface CompareResult {
  stats: { added: number; removed: number; modified: number; unchanged: number };
  /** 신구대조표 행 — 바뀐 곳 위주(unchanged 는 앞뒤 문맥 1개씩만) */
  rows: Array<{ type: 'added' | 'removed' | 'modified' | 'unchanged'; old: string; new: string }>;
  output_path?: string;
}

/** 나란히 비교의 칠할 상자 — 쪽 폭·높이에 대한 비율(0~1). del: 원본에서 빠지거나 바뀐 글자, add: 비교본에 넣거나 바뀐 글자, gap: 다른 쪽에만 있는 내용이 들어갈(빠진) 자리 */
export interface VisualMark { page: number; x: number; y: number; w: number; h: number; kind: 'del' | 'add' | 'gap'; change: number }
export interface VisualSide { pages: Array<{ width: number; height: number }>; marks: VisualMark[] }
/** 바뀐 곳 하나 — id 는 VisualMark.change 와 같다. 쪽·y 는 그 바뀜의 첫 상자 자리(못 찾았으면 없음) */
export interface VisualChange { id: number; type: 'modified' | 'added' | 'removed'; old: string; new: string; old_page?: number; old_y?: number; new_page?: number; new_y?: number }
/** 나란히 비교 — 대조표 행(rows)과 두 문서의 칠할 상자. 쪽 모양이 없는 쪽은 null 과 그 까닭 */
export interface CompareVisualResult extends CompareResult {
  changes: VisualChange[];
  old: VisualSide | null;
  new: VisualSide | null;
  old_why?: string;
  new_why?: string;
}

/** 받은 공문 한 건 — 보낸 곳·문서번호·제목·요청 사항·기한 (inbox_*) */
export interface InboxItem {
  id: string;
  path: string;
  name: string;
  added_at: string;
  sender?: string;
  doc_number?: string;
  /** 시행일 YYYY-MM-DD */
  sent_date?: string;
  title?: string;
  /** 요청 문장과 그 기한(YYYY-MM-DD) */
  requests: Array<{ text: string; due?: string }>;
  /** 가장 이른 기한 YYYY-MM-DD — 사람이 고친 값이 우선 */
  due?: string;
  status: 'todo' | 'done';
  note?: string;
}

/** 파일 하나에 붙는 알림 (print_files·bundle_pdf): path 는 요청에 준 경로 그대로 */
export interface FileNote {
  path: string;
  note: string;
}

/** 합치기 결과 (merge_files) */
export interface MergeFilesResult {
  success: boolean;
  output_path: string;
  /** 실제로 합친 파일 수 */
  file_count: number;
  /** 마크다운 방식: 글자 수, 서식 유지 방식: 바이트 수 */
  total_length: number;
  /** 합치지 못한 파일 경로 (failed 의 path 와 같음, 옛 모양) */
  failed_files: string[];
  /** 합치지 못한 파일과 이유 */
  failed: Array<{ path: string; error: string }>;
  warnings?: string[];
}

export interface CollectGatherParams {
  paths: string[];
  /** 부서 명단 (collect_roster 로 읽은 이름). 없으면 부서 칸·파일 이름에서 짐작하고 미제출은 모른다 */
  roster?: string[];
  /** 같은 서식에서 쓸 칸 (없으면 문서 절반 이상에 있는 칸) */
  fields?: string[];
  /** 독촉 글에 넣을 제출 기한 (글 그대로, 예: "10. 20.(화)") */
  deadline?: string;
  /** 서식이 다른 문서를 AI 로 뽑기 (AI 연결이 없으면 무시하고 separate 로) */
  use_ai?: boolean;
  output_path?: string;
  /** output_path 가 없을 때 저장할 폴더 (이름은 "<제목>_수합.xlsx") */
  output_dir?: string;
  overwrite?: boolean;
}

export interface CollectGatherResult {
  output_path: string;
  /** 덮은 엑셀을 그 뒤 고쳐 저장했었으면 남긴 백업 (overwrite) */
  backup_path?: string;
  /** 첫 시트 자료 행 수 (합계 행 빼고) */
  rows: number;
  /** 엑셀 열 (제출 파일·부서 빼고). required 는 빈칸을 세는 열 */
  columns: Array<{ label: string; required: boolean; total?: number }>;
  /** 같은 서식 문서·엑셀·AI 로 뽑은 문서 수 */
  by_kind: { form: number; excel: number; ai: number };
  /** 서식이 달라 따로 봐야 할 문서 */
  separate: Array<{ path: string; dept: string; reason: string }>;
  failed: BatchItemResult[];
  /** 앞서 앱이 만든 수합 결과라 입력에서 뺀 파일 (전체 경로) */
  skipped?: string[];
  /** 빈 필수 칸 수 */
  blanks: number;
  /** 제출 현황 — 명단 순서, 그 뒤 명단에 없는 부서·부서를 모르는 파일(dept '') */
  /** files 는 파일 이름, paths 는 같은 차례의 전체 경로 (하위 폴더의 같은 이름 파일을 가른다) */
  /** unreadable: 읽지 못한 파일만 냈다 (다시 받아야 함, missing 에 든다) */
  status: Array<{ dept: string; in_roster: boolean; submitted: boolean; unreadable?: boolean; files: string[]; paths: string[]; blanks: number }>;
  missing: string[];
  /** 미제출 부서에 보낼 독촉 글 (미제출이 없으면 '') */
  reminder: string;
  /** 제출물 제목 (가장 많은 서식의 첫 제목, 독촉 글에 씀) */
  title: string;
}

/** 글 속 법령 인용 한 건과 법제처 대조 결과 (law_check) */
export interface LawCitation {
  /** 원문 인용 그대로 (예: 「개인정보 보호법」 제17조제1항) */
  text: string;
  law: string;
  article?: string;
  status: 'ok' | 'not_found' | 'article_missing' | 'renamed' | 'unchecked';
  /** 이름이 바뀌었으면 현행 법령명 */
  current_name?: string;
  article_title?: string;
  /** 현행 조문 앞부분 */
  article_text?: string;
  url?: string;
  /** 인용한 항·호·목 (제1항제2호가목 → 1, "2", "가". 제2호의3 → "2의3") */
  paragraph?: number;
  item?: string;
  subitem?: string;
  /** 상태를 쉬운 말로 (예: "제17조에 제3항이 없습니다. 제17조는 제2항까지 있습니다.") */
  reason?: string;
  /** article_missing 일 때 없는 단계 (조·항·호·목) */
  missing?: 'article' | 'paragraph' | 'item' | 'subitem';
  /** 문서에서 이 인용이 든 문장 (내용이 모자라면 다음 문장까지) */
  sentence?: string;
  /** 인용한 항·호·목의 법제처 현행 원문 (항·호를 인용하지 않았으면 조 전체) */
  cited_text?: string;
  /** 조 전체 현행 원문 (줄마다 항·호·목, 길면 앞부분) */
  article_full?: string;
  /** 인용 문장과 조문 내용 맞춰 보기 (문장에 내용 낱말이 모자라면 없음) */
  match?: LawMatch;
  /** 그 당시 조문과 비교한 기준 날짜 YYYY-MM-DD (비교했을 때만) */
  as_of?: string;
  /** 기준 날짜 뒤에 바뀜: amended(개정됨, 현행과 다름) · added_later(그 당시엔 없던 조문·항) · deleted_since(그 당시엔 있었으나 지금은 삭제) */
  changed_since?: {
    kind: 'amended' | 'added_later' | 'deleted_since';
    reason: string;
    /** 그 당시 원문 (인용한 단계) */
    then_text?: string;
    /** 어절 단위 차이 (그 당시에서 빠진 것·현행에 더해진 것) */
    removed?: string[];
    added?: string[];
  };
}

/** 인용 문장과 조문 내용 — match(맞음) · check(확인 필요) · mismatch(안 맞음, AI 만). by: 낱말 겹침(words)·AI */
export interface LawMatch {
  verdict: 'match' | 'check' | 'mismatch';
  by: 'words' | 'ai';
  reason: string;
  /** 문장과 조문에 함께 있는 낱말 (AI 면 이유에 인용한 조문 낱말 중 원문에 실제로 있는 것) */
  overlap: string[];
  /** 낱말 겹침 비율 0~1 (words 일 때) */
  score?: number;
}

export interface LawCheckResult {
  citations: LawCitation[];
  /** 법제처에 실제로 물어봤는가 (폐쇄망·OC 없음이면 false, 인용 찾기만) */
  checked: boolean;
  note?: string;
  /** 그 당시 조문 비교 기준 날짜 YYYY-MM-DD 와 그 출처 */
  as_of?: string;
  as_of_source?: '시행일' | '문서 날짜' | '받은 공문 시행일';
  /** 확인한 것·확인 못 한 것 (까닭까지 쉬운 말로) */
  checks?: { done: string[]; skipped: string[] };
}

export interface TablesResult {
  tables: Array<{ index: number; page?: number; kind: 'data' | 'layout' | 'uncertain'; rows: number; cols: number; preview: string[][] }>;
  output_path?: string;
}

export interface GongmunMeta {
  presets: Array<{ id: string; label: string; description: string }>;
  /** 맨 앞이 '공통'(기관 간 공통값), 그다음 kordoc agencyNames() */
  agencies: string[];
  templates: Array<{ id: string; name: string; description: string; fields: string[] }>;
  /** AI 초안 갈래별 기본 문서 갈래 (정본 core/ai/draft-guides.ts KIND_PRESET) */
  kind_presets: Record<string, string>;
}

export interface GenerateParams {
  markdown: string;
  /** 효과 집계에서 뺀다 (효과 보고서 저장처럼 앱이 자기 기록을 문서로 낼 때) */
  no_usage?: boolean;
  output_path?: string;
  preset?: string;
  agency?: string;
  /** 견본 HWPX — 항목부호 단계별 글꼴·크기 학습 */
  levels_from?: string;
  /** 참조 HWPX — 표 서식 프로필 */
  profile_from?: string;
  cover?: { org?: string; date?: string };
  toc?: boolean;
  approval?: string[];
  page_numbers?: boolean;
  end_mark?: boolean;
  /** true 면 저장하지 않고 앞쪽 미리보기만 (작성실 실시간 미리보기) */
  preview_only?: boolean;
  preview_pages?: number;
  /** preview_only 와 함께: 쪽 그림 대신 만든 HWPX 를 base64 로 (화면이 rhwp 로 그려 출력과 같은 모양으로 보여 준다) */
  preview_hwpx?: boolean;
  /** 견본 HWPX(HWP 는 HWPX 로 바꿔 씀) — kordoc 견본 모드: 쪽·글꼴·문단·표 서식이 견본 그대로.
   *  agency·cover·toc·approval·page_numbers·end_mark·levels_from·profile_from 은 쓰지 않는다 (preset 은 표기 검사에만) */
  template_path?: string;
  /** 기안문 두문의 원훈·표어 */
  slogan?: string;
}

export interface RedactResult {
  output_path?: string;
  /** 룰별 건수 (원본 개인정보는 싣지 않음) */
  hits: Array<{ rule: RedactRule; count: number; samples: string[] }>;
  total: number;
  /** 가린 뒤 다시 검사해서 남은 건수 + 글자를 검사하지 못한 부분 수 — 0 이 아니면 사람이 확인 */
  residual: number;
  /** 서식 보존(HWPX·HWP) 여부 — false 면 .md 로 냈다 */
  preserved: boolean;
  /** also_pdf 로 함께 저장한 PDF */
  pdf_path?: string;
  /** residual 중 글자를 읽지 못한 부분(그림·스캔 쪽) 수 */
  unscanned?: number;
  /** 글자를 읽지 못한 쪽 번호 (PDF·스캔) */
  unscanned_pages?: number[];
  /** 검사·가리기를 못 한 것의 안내 (문서 안 그림·개체·문서 이력, PDF 주석 등) — 사람이 볼 곳 */
  notes?: string[];
  /** 이번에 보지 않은 개인정보 항목 — "남은 곳 없음"과 함께 밝힌다 */
  unchecked_rules?: RedactRule[];
  /** 남길 것(keep)이라 가리지 않은 곳 수 */
  kept?: number;
}

export interface PrecheckResult {
  /** 심각한 것부터 (같은 심각도는 문서 순서). rule 이 PRIVACY_* 면 개인정보, EMPTY_FIELD 는 빈 누름틀, SUM_MISMATCH 는 표 합계 */
  items: LintFinding[];
  counts: { error: number; warning: number; info: number };
  /** 바꿀 값이 정해져 lint_fix 로 서식 그대로 고칠 수 있는 지적 수 (한글 문서만) */
  fixable: number;
  /** 본 것 (화면의 "본 것" 줄) */
  checked: string[];
  /** 보지 못한 것과 까닭 */
  skipped: string[];
  page_count?: number;
  /** 쪽 나눔에서 page_fit 으로 고칠 수 있는 지적 수 (한글 문서만, 지적은 items 의 PAGE_* 규칙) */
  page_fit?: number;
}

export type PageFitKind = 'spill' | 'blank' | 'heading' | 'table';

/** 쪽 나눔 지적. spill: 덩어리 끝 쪽에 넘친 몇 줄, heading: 쪽 끝에 남은 제목, table: 쪽을 넘는데 제목 줄이 다시 안 나오는 표 */
export interface PageFitFinding {
  kind: Exclude<PageFitKind, 'blank'>;
  /** 1부터 (kordoc 조판 기준) */
  page: number;
  /** 걸린 글 (제목·넘친 첫 줄·표 머리 칸) */
  text: string;
  message: string;
}

export interface PageFitScan {
  pages: number;
  findings: PageFitFinding[];
  /** 쪽을 믿을 수 없어(앱 조판이 한글과 다름·너무 긴 문서) 보지 못한 까닭 */
  unsure?: string;
}

/** 쪽 다듬기로 바꾼 곳. blank: 넘친 쪽의 빈 줄을 지움 */
export interface PageFitChange {
  kind: PageFitKind;
  page: number;
  text: string;
  message: string;
}

export interface PageFitResult {
  /** 고친 사본 (고칠 곳이 없으면 없음) */
  output_path?: string;
  pages_before: number;
  pages_after: number;
  changes: PageFitChange[];
  /** 고치지 못한 곳과 까닭 */
  notes: string[];
  /** 이번에 다 보지 못한 곳이 남았다 (다듬은 사본에서 다시 하면 더 고친다) */
  more?: boolean;
}

export interface AiStatus {
  provider: Settings['ai']['provider'];
  configured: boolean;
  is_cloud: boolean;
  supports_vision: boolean;
  model?: string;
  offline: boolean;
  /** 내장 모델이 메모리에 올라 있음 */
  embedded_loaded: boolean;
  error?: string;
  /** 구독 프로그램을 골랐을 때: 마지막으로 확인한 설치·로그인 상태 (아직 확인한 적이 없으면 없음 → 화면이 한 번 확인한다) */
  subscription_state?: SubscriptionStatus['state'];
}

/** 이 PC 에서 찾은 로컬 모델 서버 */
export interface LocalModelServer {
  /** 포트로 짐작한 이름은 "llama.cpp 서버 등" 처럼 "등"을 붙인다 */
  name: string;
  base_url: string;
  models: string[];
}

/** 구독 프로그램 상태 — ready: 구독 로그인 · unknown-login: 로그인했지만 구독인지 모름(쓸 수는 있음) ·
 *  metered: 쓴 만큼 요금(API 키 등)이라 보내지 않음 · installed: 설치만 확인(문서 보내기를 허용하기 전엔 띄우지 않음) ·
 *  offline: 폐쇄망 모드 · disabled: 기관이 막음 */
export interface SubscriptionStatus {
  provider: 'claude-code' | 'codex' | 'gemini-cli';
  state: 'ready' | 'unknown-login' | 'metered' | 'installed' | 'signed-out' | 'not-installed' | 'needs-update' | 'error' | 'offline' | 'disabled';
  version?: string;
  plan?: string;
  /** 준비되지 않았을 때 할 일 */
  message?: string;
  /** 터미널에서 칠 로그인 명령 (claude · codex login · gemini) */
  login_command: string;
  /** 찾은 프로그램 위치 (읽기 전용. 다른 위치는 기관 배포 설정의 ai.*.cli_path 로만) */
  path?: string;
}

export interface LlmCatalogItem {
  id: string;
  name: string;
  file: string;
  size_gb: number;
  /** 권장 메모리 */
  ram_gb: number;
  url: string;
  license: string;
  description: string;
  recommended?: boolean;
  downloaded: boolean;
}

export interface ReviewIssue {
  severity: 'error' | 'warning' | 'info';
  category: string;
  location?: string;
  message: string;
  suggestion?: string;
}

export interface MailMergePlan {
  rows: number;
  columns: Array<{ name: string; fields: string[]; sample?: string }>;
  /** 명부·기관 정보로 채우지 않는 칸: clears 는 양식에 적힌 개인정보로 보이는 값을 빈칸으로 지움, value 는 그대로 남는 양식 값 */
  fields: Array<{ name: string; column?: string; org?: string; clears?: boolean; value?: string }>;
  rejected: string[];
  /** 엑셀에서 숨긴 행이라 건너뛴 줄 수 (없으면 빠짐) */
  hidden_rows?: number;
  /** 칸 밖 본문 문단에 남은 개인정보로 보이는 글 (지우지 않는다: 양식에서 고치라고 알린다) */
  body_pii?: string[];
}

export interface TemplateEntry {
  id: string;
  name: string;
  /** 보고서·기안문·보도자료·회의록·공고·서식 등 (사용자 분류 자유) */
  category: string;
  source: 'builtin' | 'starter' | 'user';
  /** 내장 표준 기안문은 kordoc 이름(gian·gian-simple), 시작 서식은 프리셋 id(template_starter 의 preset) */
  template?: string;
  path?: string;
  format: 'hwp' | 'hwpx';
  /** 누름틀 칸이 있어 칸 채우기로 완성 */
  has_fields: boolean;
  field_count: number;
  description: string;
  added_at?: string;
  /** 사용자 등록 서식만 — 등록할 때 분석한 결과 */
  analysis?: TemplateAnalysis;
}

export interface TemplateAnalysis {
  format: 'hwp' | 'hwpx';
  /** 누름틀(이름 있는 칸). HWP 는 비어 있을 수 있음 — 프론트가 편집기 GetFieldList 로 보충 */
  fields: Array<{ name: string; guide?: string; multiline?: boolean }>;
  /** 라벨-값 표 칸 (누름틀 없는 서식) — FillWizard 방식 */
  label_fields: Array<{ label: string; type?: string }>;
  /** 견본에서 읽은 항목부호 단계 서식 유무 → generate_hwpx levels_from 으로 쓸 수 있음 */
  has_levels: boolean;
  page_count?: number;
  /** 추천 작성 방식 */
  strategy: 'fill_fields' | 'fill_labels' | 'style_sample';
}

export interface UsageReport {
  range: string;
  /** 집계 시작일 (YYYY-MM-DD) */
  since: string;
  items: Array<{ key: string; label: string; unit: string; count: number; baseline_min: number; saved_min: number }>;
  total_count: number;
  total_saved_min: number;
}

export interface SecurityStatus {
  offline: boolean;
  ai_provider: Settings['ai']['provider'];
  ai_is_cloud: boolean;
  redact_before_cloud: boolean;
  /** 이번 실행에서 실제로 인터넷(사설·루프백 밖)으로 나간 요청 수 */
  external_sent: number;
  recent: Array<{ at: string; host: string; external: boolean; allowed: boolean }>;
  data_dir: string;
  /** 사용 통계 전송 — 없음 */
  telemetry: false;
}

/** 견본에서 읽은 서식 (우리 서식으로 맞추기). 길이는 mm, 글자 크기는 pt */
export interface StyleFormat {
  version: 1;
  /** 문서 갈래 (kordoc 공문서 프리셋 id) */
  preset: string;
  paper: { size: 'A4' | 'A3' | 'B4' | 'B5' | 'Letter' | 'custom'; width_mm: number; height_mm: number; landscape: boolean };
  /** header·footer 는 머리말·꼬리말 영역 */
  margins: { top: number; bottom: number; left: number; right: number; header: number; footer: number };
  body: { font: string; pt: number; line_spacing: number; gothic: boolean };
  /** standard = 1. 가. 1) / report = □ ○ - ㆍ / none = 항목 기호 없음. markers 는 단계 차례의 실제 기호 */
  numbering: { scheme: 'standard' | 'report' | 'none'; markers: string[]; bullet2?: string };
  levels: Array<{ depth: number; marker: string; font: string; pt: number; bold: boolean; count: number }>;
  /** box = 맨 위 제목 상자, center·left = 제목 줄, head = 기안문 두문(수신·제목 표) */
  title: { kind: 'box' | 'center' | 'left' | 'head' | 'none'; font?: string; pt?: number; bold?: boolean };
  /** ※ 참고 줄 */
  ref?: { glyph: string; font: string; pt: number };
  page_numbers: boolean;
  /** 표지·목차 쪽 (org = 표지의 기관 이름) */
  front?: { cover: boolean; toc: boolean; org?: string };
  /** 장(Ⅰ. Ⅱ.) — band = 장 띠 표, roman = 글 줄. 없으면 내용 문서의 장 제목을 첫 단계 항목으로 */
  chapters?: { count: number; style: 'band' | 'roman' };
  /** 표 모양 — 머리 줄·본문 칸의 글꼴·크기·굵기·음영·선 */
  table?: StyleTable;
  /** 기안문 두문의 기관 이름·표어 */
  head?: { org?: string; slogan?: string };
  /** 사람이 읽는 한 줄 요약 */
  summary: string;
  /** plain_chars = 기호 없는 서술 문단 글자 수 */
  stats: { paragraphs: number; chars: number; plain_chars?: number };
}

export interface StyleTableCell {
  font?: string;
  pt?: number;
  bold?: boolean;
  fill?: string;
  border?: { type: string; width: string; color: string };
}

export interface StyleTable {
  header: StyleTableCell;
  body: StyleTableCell;
  /** 표 바깥 선 */
  outer?: StyleTableCell['border'];
}

export interface StyleEntry {
  id: string;
  name: string;
  summary: string;
  created_at: string;
  format: StyleFormat;
}

/** 버전 찾기 — 한 판 (core/versions) */
export interface VersionEntry {
  path: string;
  name: string;
  format: DocFormat;
  size: number;
  /** 고친 시각 (ms) */
  modified: number;
  chars: number;
  /** 0~1: 이름에서 판 표시를 뗀 나머지가 닮은 정도 */
  name_score: number;
  /** 0~1: 본문 4글자 조각이 겹치는 정도 (짧은 쪽 기준) */
  text_score: number;
  /** 이름의 판 표시 (최종·수정·v3·(2)·날짜) */
  markers: string[];
  /** 바로 앞 판보다 더한 줄·뺀 줄 */
  change?: { added: number; removed: number };
  /** 사용자가 고른 문서 */
  target: boolean;
}

export interface VersionsResult {
  target: string;
  /** 고친 차례 (오래된 것 → 최근) */
  versions: VersionEntry[];
  /** 최종으로 보이는 판 */
  latest: string;
  reasons: string[];
  /** 짚어 줄 것 (이름의 '최종'보다 나중 판, 줄어든 최근 판 …) */
  notes: string[];
  /** 살펴본 문서 수 */
  searched: number;
}

export interface OrgCorpusView {
  /** 문서가 있는 갈래만 (공문 갈래 차례) */
  kinds: Array<{ kind: string; label: string; count: number; exemplar_id?: string }>;
  /** summary = 서식 한 줄 요약 (용지·글꼴·기호), missing = 앱 데이터의 사본이 지워졌다(견본·참고에서 빠짐, 다시 넣으면 됨) */
  docs: Array<{ id: string; title: string; name: string; path: string; kind: string; summary: string; added_at: string; exemplar: boolean; missing: boolean }>;
  /** 목록 파일이 깨져 새로 시작했을 때 한 번 */
  notice?: string;
}

export interface OrgReference {
  kind: string;
  label: string;
  /** 그 갈래 문서 수 */
  count: number;
  /** template_path = 앱 데이터에 둔 견본 사본(HWPX) */
  exemplar: { id: string; title: string; name: string; template_path: string };
  /** 대표 견본의 구성 뼈대 (제목·항목부호 줄) */
  skeleton: string[];
  /** 같은 갈래 둘 이상에 나온 줄 (숫자는 ○) */
  phrases: string[];
  /** generate_hwpx 에 더할 값 — 기안문은 단계 서식·표어(공문 규격 두문·결문 그대로), 그 밖은 견본 모드 */
  apply: Pick<GenerateParams, 'template_path' | 'levels_from' | 'slogan'>;
  /** AI 지시문에 넣는 글 (AI 초안·한글 편집기 AI 가 함께 쓴다) */
  text: string;
}

// ── 영수증으로 지출조서 (core/receipt) ──

/** 뽑은 값 하나: 신뢰도 0~1 (0.8 아래는 화면이 강조), 근거 줄 */
export interface ReceiptValue {
  value: string;
  confidence: number;
  source?: string;
}

export interface ReceiptItem {
  name: string;
  qty?: number;
  unit_price?: number;
  amount?: number;
}

/** 금액(total·supply·vat)은 숫자만("23800"), 날짜는 YYYY-MM-DD, 사업자등록번호는 000-00-00000.
 *  payment 는 카드·현금·계좌이체, card 는 카드번호 앞 네 자리만 두고 나머지는 가림 */
export interface ReceiptFields {
  date?: ReceiptValue;
  vendor?: ReceiptValue;
  brn?: ReceiptValue;
  owner?: ReceiptValue;
  address?: ReceiptValue;
  total?: ReceiptValue;
  supply?: ReceiptValue;
  vat?: ReceiptValue;
  payment?: ReceiptValue;
  card?: ReceiptValue;
  approval?: ReceiptValue;
}

/** 영수증 한 장 (PDF 는 쪽마다 한 장, page 는 여러 쪽일 때만) */
export interface ReceiptRead {
  path: string;
  page?: number;
  ok: boolean;
  error?: string;
  /** text: PDF 글자층을 그대로 (OCR 안 함) · ocr: 내장 글자 읽기 */
  via?: 'text' | 'ocr';
  fields: ReceiptFields;
  items: ReceiptItem[];
  /** 적요(용도) 제안: AI 를 쓰면 AI 한 줄, 아니면 품목 첫 줄 요약 */
  purpose: ReceiptValue;
  /** 읽은 줄 (확인용) */
  lines: string[];
}

/** 지출조서 한 줄 (사용자가 고친 값). 금액은 숫자만 또는 쉼표 꼴 */
export interface ReceiptRow {
  date: string;
  vendor: string;
  brn: string;
  purpose: string;
  amount: string;
  payment: string;
  note?: string;
  supply?: string;
  vat?: string;
  approval?: string;
  owner?: string;
  address?: string;
}

/** 기관 서식 표의 칸에 넣을 값 (seq 는 연번, '' 는 비워 둠) */
export type ReceiptColumn = 'seq' | 'date' | 'vendor' | 'brn' | 'purpose' | 'amount' | 'supply' | 'vat' | 'payment' | 'approval' | 'owner' | 'address' | 'note';

export interface ReceiptTemplateInfo {
  /** 서식 파일 이름 */
  name: string;
  /** 표 머리 칸마다 넣을 값. by: rule(이름으로 맞춤) · ai(AI 제안) · none(못 맞춤, 비워 둠) · user(사용자가 고침) */
  columns: Array<{ header: string; field: ReceiptColumn | ''; by: 'rule' | 'ai' | 'none' | 'user' }>;
  /** 채울 빈 줄 수 (모자라면 줄을 더한다) */
  rows: number;
  /** 서식에 합계 줄이 있다 */
  total_row: boolean;
  saved: boolean;
  /** 앱 데이터에 둔 서식 사본 (save 일 때) */
  template_path?: string;
  warnings: string[];
}
