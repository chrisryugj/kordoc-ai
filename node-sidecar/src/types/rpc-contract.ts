/**
 * KorDoc AI v2 — 사이드카 RPC 계약 (정본)
 *
 * 프론트(src/)는 이 파일을 `import type` 으로 읽고, 사이드카 핸들러는 이 모양대로 돌려준다.
 * 메서드를 추가·변경하면 여기부터 고친다. Rust 화이트리스트(src-tauri/src/commands/sidecar_cmd.rs)도 같이.
 *
 * 공통 규칙
 * - 경로는 전부 절대 경로 문자열. 사이드카가 validatePath 로 검사한다.
 * - 오래 걸리는 호출은 params 에 `__stream: string`(프론트가 만든 고유 표지)을 붙이면
 *   진행률(`progress`)·AI 토큰(`ai_token`)·받은 토큰 글 바꾸기(`ai_replace`) 알림에 같은 `stream` 이 실려 온다.
 *   Rust 는 모든 알림을 Tauri 이벤트 `sidecar:notify` { method, params } 로 넘긴다.
 *   취소: `cancel` { stream }.
 * - 저장하는 호출은 `output_path`(파일) 또는 `output_dir`(폴더)를 받는다. 없으면
 *   설정의 출력 폴더 → 그것도 없으면 원본 옆(원본이 없으면 문서 폴더). 같은 이름이 있으면 `이름 (2).확장자` 로 피한다
 *   — output_path 를 줘도 기존 파일·원본은 덮어쓰지 않는다 (예외: 폴더 감시 결과는 같은 원본마다 갱신, write_file 은 overwrite).
 * - 실패는 JSON-RPC 오류(사람이 읽을 한국어 문장). 일부만 실패하는 일괄 작업은 결과 안에 담는다.
 */

import type { Settings } from './index.js';
import type {
  FileEntry, PagePreview, LintFinding, RedactRule, ChatMessage, Citation,
  BatchItemResult, DeepPartial, SystemInfo, McpEnv, PdfShrinkLevel, PdfWorkSource,
  PdfComposePage, PdfComposeParams, PdfComposeResult, PdfShrinkResult, RecoveryEntry, DocInfo, DocWeight,
  ConvertParams, ConvertResult, CompareResult, CompareVisualResult, InboxItem, InboxBroken, InboxHoliday, FileNote,
  MergeFilesResult, CollectGatherParams, CollectGatherResult, LawCheckResult, TablesResult, GongmunMeta,
  GenerateParams, RedactResult, PrecheckResult, PageFitResult, AiStatus, LocalModelServer,
  SubscriptionStatus, LlmCatalogItem, ReviewIssue, MailMergePlan, TemplateEntry, TemplateAnalysis,
  UsageReport, SecurityStatus, StyleFormat, StyleEntry, VersionsResult, OrgCorpusView,
  OrgReference, ReceiptRead, ReceiptRow, ReceiptColumn, ReceiptTemplateInfo,
  CommonValue, ValueDoc,
} from './rpc-shapes.js';

// 매개변수·결과 모양 타입은 rpc-shapes.ts 에 둔다(이 파일이 1,200줄을 넘어 나눔). 가져다 쓰는 곳은 그대로 이 파일에서 읽는다
export type * from './rpc-shapes.js';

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
  /** pictures: 그림 도구만 받는 BMP 도 그림으로 담는다 (여러 파일 화면) */
  scan_paths: [{ paths: string[]; pictures?: boolean }, { files: FileEntry[]; skipped: number; truncated?: boolean }];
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
  /** exact_pages: 한글 문서 쪽 수가 어림(page_estimated)이면 kordoc 조판으로 다시 센다(3,000쪽 넘는 어림은 그대로).
   *  편집기 열기 전 1,000쪽 묻기처럼 쪽 수로 판단할 때 쓴다. 문서 크기에 따라 수백 ms 이상 걸린다 */
  doc_info: [{ path: string; password?: string; exact_pages?: boolean }, DocInfo];
  /** 풀린 본문이 아주 큰 문서인가. 문서를 읽지 않고 파일 끝의 목록만 봐서 가볍다: 화면이 무거운 일을 시작할 때 한 번 알리는 데 쓴다 */
  doc_weight: [{ path: string }, DocWeight];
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
  export_pdf: [{ path: string; output_path?: string; overwrite?: boolean }, { output_path: string; backup_path?: string; warnings?: string[] }];
  /** save: false 면 읽기만 하고 .md 파일을 만들지 않는다(output_path 는 빈 글) */
  ocr: [{ input_path: string; output_path?: string; pages?: string; engine?: 'local' | 'ai'; force?: boolean; save?: boolean }, { success: boolean; output_path: string; markdown: string; page_count?: number; engine: 'local' | 'ai'; warnings?: string[]; error?: string }];
  compare: [{ old_path: string; new_path: string; export?: 'html' | 'md' | 'xlsx'; output_path?: string }, CompareResult];
  /** allow_empty: 표가 없으면 오류 대신 빈 결과(일괄 처리에서 "뽑을 것 없음"으로) */
  tables_extract: [{ path: string; format: 'xlsx' | 'csv' | 'md'; pages?: string; only_data?: boolean; output_path?: string; allow_empty?: boolean }, TablesResult];
  /** 공문서 작성 메타 — 프리셋·기관·내장 서식 */
  gongmun_meta: [Record<string, never>, GongmunMeta];
  generate_hwpx: [GenerateParams, { output_path?: string; warnings: string[]; lint: LintFinding[]; preview?: PagePreview[]; preview_hwpx_b64?: string }];
  /** lists: 서식에 "{{#명단}} … {{/명단}}" 으로 적은, 줄마다 반복하는 목록과 항목 이름 (template_fill rows 로 채운다) */
  template_fields: [{ template?: string; path?: string }, { fields: Array<{ name: string; label?: string; multiline?: boolean; /** 켜야 들어가는 글: 값은 "예" 나 빈 글 */ check?: boolean; value?: string }>; lists?: Array<{ name: string; fields: string[] }>; body_pii?: string[] }];
  /** rejected: 같은 이름 칸이 사용자 서식 여러 곳에 있어 넣지 않은 이름. elsewhere: 보낸 이름(key)과 다른 이름의 칸(label)에 넣은 값 (form_fill 과 같다).
   *  label_cells: 넣을 칸에 다른 칸 이름·고르기 표지(label)가 적혀 있어 넣지 않은 이름(key). same_left: 같은 이름의 빈칸이 더 있어 앞 칸에만 넣은 이름 */
  /** check: 채운 뒤 아직 빈 칸 이름(left), 서식에 적혀 있던 개인정보가 남은 칸 이름(kept), 쪽 수가 달라졌으면 전후 쪽 수(pages)를 함께 준다 (작업 AI·MCP).
   *  rows: 목록 이름 → 줄들. filled_lists: 넣은 목록과 줄 수. 값을 받지 못해 "{{이름}}" 글자가 남은 변수는 check 없이도 left 로. var_notes: 서식의 변수 표기를 고쳐야 하는 곳 */
  template_fill: [{ template?: string; path?: string; values: Record<string, string>; rows?: Record<string, Array<Record<string, string>>>; output_path?: string; check?: boolean }, { output_path: string; filled: string[]; unmatched: string[]; rejected?: string[]; left?: string[]; kept?: string[]; pages?: { before: number; after: number }; elsewhere?: Array<{ key: string; label: string }>; label_cells?: Array<{ key: string; label: string }>; same_left?: string[]; filled_lists?: Array<{ name: string; rows: number }>; var_notes?: string[] }];
  /** 명부(xlsx·csv) 한 줄 = 문서 한 장. 줄마다 반복하는 목록이 있는 서식은 명부 여러 줄이 한 장이다: group_column 의 값이 같은 줄끼리, 없으면 명부 전체.
   *  mixed: 그때 줄마다 값이 달라 목록 밖의 칸에 넣지 않은 열 */
  /** org(기본 true): 명부에 없는 칸은 내 기관 정보로. 날짜·전화 열은 같은 모양으로. output_dir 는 한 장이라도 만들었을 때만(아니면 ''). 파일 번호는 1부터
   *  (이름 열을 고르면 그 열 값, 그 줄이 비면 명부 줄 번호). failed: row 는 명부(엑셀) 줄 번호, seq 는 몇 번째 문서인지(순번 이름의 번호).
   *  rejected: 같은 이름 칸이 양식 여러 곳에 있어 넣지 않은 열. label_cells: 넣을 칸에 다른 칸 이름·고르기 표지(label)가 적혀 있어 넣지 않은 열(key).
   *  same_left: 같은 이름의 빈칸이 더 있어 앞 칸에만 넣은 열 */
  mail_merge: [{ template_path?: string; template?: string; data_path: string; name_column?: string; group_column?: string; output_dir?: string; org?: boolean }, { outputs: string[]; failed: Array<{ row: number; seq: number; error: string }>; output_dir: string; rejected?: string[]; label_cells?: Array<{ key: string; label: string }>; same_left?: string[]; mixed?: string[] }];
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
  seal: [{ path: string; image_path: string; anchor: string; output_path?: string }, { output_path: string; placed: number; anchor?: string; reason?: string; others?: number; /** 도장이 글자에서 벗어났을 수 있을 때의 알림 */ note?: string }];
  /** 열기 암호를 건 사본(이름_암호.hwpx)·푼 사본(이름_암호해제.hwpx). HWP 는 HWPX 로 바꿔 저장한다. 새 암호는 영문·숫자·기호 5~44자 */
  lock_doc: [{ path: string; password: string; output_path?: string }, { output_path: string; warnings: string[] }];
  unlock_doc: [{ path: string; password: string; output_path?: string }, { output_path: string; warnings: string[] }];
  /** 고친 글(md)을 원본 HWPX·HWP 에 서식 그대로 반영. 글은 convert(keep_layout:true) 로 뽑은 것 */
  /** 고른 표기 지적(fix)만 문서에 반영한 사본 — 서식 그대로(kordoc 패치·무결성 검사). HWPX·HWP */
  /** fixes[].count: 점검이 지적한 곳 수. 문서에서 찾은 같은 글이 더 많으면(그 뒤 문서가 바뀜·지적 밖 같은 글) 그 고치기는 건너뛴다 */
  lint_fix: [{ path: string; fixes: Array<{ from: string; to: string; count?: number }>; output_path?: string }, { output_path: string; replaced: number; applied: number; skipped: Array<{ reason: string; excerpt?: string }> }];
  patch_document: [{ path: string; markdown: string; output_path?: string }, { output_path: string; applied: number; skipped: Array<{ reason: string; excerpt?: string }> }];
  validate_hwpx: [{ path: string }, { ok: boolean; issues: Array<{ severity: string; message: string; part?: string }> }];
  /** 폴더 감시 — 새 문서가 들어오면 자동 변환. 알림 `watch_event` { id, path, ok, output_path?, backup_path?, error? }.
   *  out_dir 없으면 설정 출력 폴더 → 감시 폴더 안 '변환 결과'. 하위 폴더 구조 그대로, 같은 원본은 덮어씀.
   *  backup_path: 덮을 자리의 파일이 앱이 마지막으로 쓴 판이 아니어서(미리 있던 같은 이름 파일·사용자가 고친 결과) 덮기 전에 남긴 백업
   *  결과 이름은 원래 확장자를 넣어 <이름>_<확장자>.<형식> (공문_hwpx.md). out_dir 가 감시 폴더와 같거나 그 위면 거절 */
  /** since: 다시 걸 때 처음 건 시각(started_at). 그 뒤 들어온 문서 가운데 결과가 없거나 낡은 것을 바꾼다. 다시 건 지켜보기의 started_at 은 since 그대로.
   *  skipped: since 로 다시 걸 때, 바꾸는 동안 엔진이 두 번 멈춘 문서 (그 판은 바꾸지 않는다: 엔진 다시 켜기 고리를 끊는다) */
  watch_start: [{ dir: string; out_dir?: string; format?: 'md' | 'html' | 'txt'; since?: string }, { id: string; skipped?: string[] }];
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
  /** 받은 공문을 읽어 보낸 곳·문서번호·제목·요청 사항·기한을 뽑아 목록에 넣는다 (AI 없이, 같은 파일은 다시 읽어 갱신).
   *  added: 새로 생긴 줄 수 (다시 넣어 갱신했거나 같은 공문이라 있는 줄을 그대로 둔 것은 빼고, 효과 집계가 센다) */
  inbox_add: [{ paths: string[] }, { items: InboxItem[]; failed: Array<{ path: string; error: string }>; added: number }];
  /** broken: 목록 파일이 깨져 옆으로 옮기고 새로 시작했다 (화면이 되살리기를 안내한다).
   *  holidays: 근무일 셈에서 뺄 쉬는 날(지난해~두 해 뒤 관공서 공휴일·대체공휴일 + 설정 org.holidays) */
  inbox_list: [Record<string, never>, { items: InboxItem[]; broken?: InboxBroken; holidays: InboxHoliday[] }];
  /** 깨진 목록 안내 닫기 (되살리지 않고 이대로 씀). 닫은 것이 없으면 false */
  inbox_dismiss_broken: [Record<string, never>, boolean];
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
  /** 받는 중인 추천 모델 (어느 창에서 시작했든). 진행 알림은 시작한 창에만 가서, 다른 창은 이것으로 보고 멈춘다 */
  llm_downloads: [Record<string, never>, Array<{ id: string; current: number; total: number; message: string }>];
  /** 받는 중인 모델을 id 로 멈춘다 (받은 조각은 남김). 그 받기가 없으면 false */
  llm_download_stop: [{ id: string }, boolean];
  /** 폐쇄망 반입: 가진 .gguf 파일을 앱 모델 폴더로 복사 */
  llm_import: [{ path: string }, { path: string }];
  llm_delete: [{ path: string }, boolean];
  ai_summarize: [{ path?: string; text?: string; style?: 'standard' | 'briefing' | 'review' | 'action'; length?: 'short' | 'medium' | 'long' }, { summary: string; redacted: number }];
  /** 문서와 대화 — 근거 조각 번호 [n] 인용 + 인용 검증. unsupported = 숫자가 있는데 [n] 을 달지 않은 문장.
   *  partial = 문서가 길어 질문과 가까운 조각만 읽고 답했다 (화면이 답 아래에 알린다: "문서에서 찾지 못했습니다" 가 전체를 본 답이 아니다).
   *  unseen = 문서에 화면에 보이지 않는 글(흰 글자 등)이 있다는 알림 (그 글도 AI 가 읽었다) */
  ai_chat: [{ paths: string[]; question: string; history?: ChatMessage[] }, { answer: string; citations: Citation[]; redacted: number; unsupported?: string[]; partial?: boolean; unseen?: string }];
  /** 공문서 초안 — 결과 markdown 은 generate_hwpx 로 바로 넣을 수 있는 모양.
   *  kind: 'reply'(받은 공문에 회신 — references[0] 이 받은 공문) · 'complaint'(민원 답변) · 'objection'(이의신청 결과 통지, 이의신청서 필요) · 'appeal'(행정심판 답변서, 심판청구서 필요) · 'minutes'(메모 → 회의록) · 'onepage'(긴 문서 → 한 장 보고) · 'press'(보도자료). 없으면 preset 을 따른 일반 초안 */
  /** pages: 이 쪽 수 안에 들어가게 쓰게 한다 (length 대신). 실제로 들어갔는지는 ai_fit_pages 가 재고 줄인다 */
  /** org: 우리 기관 서식 묶음에 그 갈래 문서가 있으면 구성·표현을 따름 (기본 켬, false 면 끔). 결과 org = 따른 갈래·대표 문서 */
  ai_draft: [{ instruction: string; preset?: string; kind?: 'reply' | 'complaint' | 'objection' | 'appeal' | 'minutes' | 'onepage' | 'press' | 'memo'; references?: string[]; length?: 'short' | 'medium' | 'long'; pages?: number; org?: boolean }, { markdown: string; redacted: number; org?: { kind: string; label: string; title: string; count: number }; note?: string }];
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
  }, { text: string; calls: Array<{ id: string; name: string; input: Record<string, unknown>; inputError?: string }>; redacted: number; /** 한 차례 호출 상한(25개)을 넘어 하지 않은 호출 수 */ dropped?: number }];
  /** 서식대로 새로 쓰기 — 견본·양식의 서식은 두고 내용만 AI 가 지시·참고 문서대로 (kordoc 서식 베끼기 + 공문서 게이트). HWP 견본은 HWPX 로 낸다 */
  ai_template_write: [{ path: string; instruction: string; references?: string[]; output_path?: string }, {
    output_path: string; applied: number; skipped: string[]; redacted: number; converted: boolean;
    /** 참고 문서를 일부만 읽고 썼을 때의 알림 (화면이 결과 아래에 보인다) */
    note?: string;
    findings: Array<{ axis: '표기법' | '문체' | '윤문' | '구성'; rule: string; line: number; match: string; message: string; severity: 'error' | 'warning' | 'info'; suggest?: string }>;
  }];
  ai_fill_suggest: [{ fields: string[]; references: string[]; note?: string; instruction?: string; guides?: Record<string, string> }, { values: Record<string, string>; redacted: number; note?: string }];
  /** 여러 문서에서 같은 항목을 뽑아 표(xlsx, output_path 가 .csv 면 csv)로. rows 맨 앞에 "파일"(문서 이름) 칸이 붙는다.
   *  partial = 길어서 항목과 가까운 대목만 읽은 문서(빈칸이 "보지 못함"일 수 있다) */
  /** masked: 되돌리지 못한 가림 꼴(●)이 칸에 남은 문서. blanked: AI 가 글자가 아닌 값을 줘 비운 칸(빈칸이 "문서에 없음"이 아니다).
   *  unseen: 화면에 보이지 않는 글이 든 문서(뽑은 값이 그 글에서 왔을 수 있다) */
  ai_extract: [{ paths: string[]; columns: string[]; output_path?: string }, { rows: Array<Record<string, string>>; output_path: string; failed: BatchItemResult[]; partial?: string[]; masked?: string[]; blanked?: Array<{ path: string; columns: string[] }>; unseen?: string[] }];
  /** 장평·자간으로도 마지막 줄이 몇 글자 넘치는 문단만 AI 가 줄여 쓴다 — generate_hwpx 와 같은 옵션 */
  ai_fit_lines: [GenerateParams, { markdown: string; changes: Array<{ before: string; after: string }>; remaining: number }];
  /** 초안이 정한 쪽 수를 넘으면 AI 가 덜 중요한 줄부터 골라 빼거나 줄인다 (들어갈 만큼만). changes 의 after 가 빈 글이면 뺀 줄.
   *  pages 가 정한 수보다 크면 다 줄이지 못한 것, stuck 이면 표지·목차·표가 쪽을 차지해 줄일 줄이 모자란 것 */
  ai_fit_pages: [GenerateParams & { pages: number }, { markdown: string; pages_before: number; pages: number; changes: Array<{ before: string; after: string }>; stuck?: true }];

  // ── 작업 에이전트 (methods/agent.ts, core/agent-tools) ──
  /** 지시문과 도구 목록. 같은 목록을 MCP(번들 --mcp)도 쓴다 (앱 전용 도구는 빼고) */
  agent_tools: [Record<string, never>, { system: string; tools: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }> }];
  /** 도구 하나 실행 — 결과는 늘 새 파일(원본·기존 파일을 덮지 않음). files = 만든 파일 */
  /** scope: 사용자가 맡긴 것(붙인 파일·폴더와 이 대화에서 만든 파일, 사용자가 한 말). 주면 그 밖의 파일은 열지 않는다. seen: 도구가 찾아 준 파일(다른 판).
   *  made: 이 대화에서 앱이 만든 파일(앞선 도구 결과의 files 를 화면이 모은 것). 결과 열기(open_result)는 이것만 연다 */
  agent_tool_run: [{ name: string; input: Record<string, unknown>; scope?: { files: string[]; said: string[]; made?: string[] } }, { output: string; summary: string; isError?: boolean; files?: string[]; seen?: string[]; /** 손으로 할 때 걸릴 분(효과 집계 기준 가정치) */ saved_min?: number }];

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
  bundle_pdf: [{ paths: string[]; output_path?: string; watermark?: string; page_numbers?: boolean; overwrite?: boolean }, { output_path: string; backup_path?: string; page_count: number; failed: BatchItemResult[]; warnings?: string[]; file_notes?: FileNote[] }];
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
  /** 바뀐 값 맞추기: 여러 문서에 함께 나오는 날짜·시각·금액 (옛 값 고르기) */
  values_scan: [{ paths: string[] }, { values: CommonValue[]; failed: number }];
  /** 옛 값을 새 값으로 고친 사본 (자리마다 표기 그대로). dry_run: 바뀔 자리만. except: 사람이 뺀 자리(dry_run 결과의 at·before) */
  values_replace: [{ paths: string[]; changes: Array<{ from: string; to: string }>; dry_run?: boolean; except?: Array<{ path: string; at: number; before: string }>; output_dir?: string }, { results: ValueDoc[]; output_dir: string }];
  collect_fields: [{ paths: string[] }, { fields: Array<{ label: string; count: number }> }];
  /** 취합 — 고른 칸들을 문서마다 한 줄로 엑셀 */
  collect_run: [{ paths: string[]; fields: string[]; output_path?: string }, { output_path: string; rows: number; failed: BatchItemResult[] }];
  /** 문서 수합 — 부서 명단 읽기: 붙여 넣은 글(줄·쉼표마다 하나) 또는 명단 파일(엑셀·CSV 의 부서 열, 한글·워드·PDF 의 첫 표나 줄) */
  collect_roster: [{ text?: string; path?: string }, { names: string[] }];
  /** 문서 수합 — 부서 제출물(HWPX·HWP·엑셀·CSV·PDF·워드 섞임) → 엑셀 한 장(제출물마다 한 줄·합계 행·빈 필수 칸 노란 표시 + "제출 현황" 시트)
   *  + 미제출 부서·독촉 글. 같은 서식은 칸(누름틀·라벨 표)으로, 엑셀은 열 이름을 맞춰 행으로 잇고, 다른 서식은 use_ai 면 AI 로 뽑고 아니면 separate 로.
   *  overwrite: 늦게 온 파일을 더 넣어 같은 파일을 다시 만들 때(사용자가 바꾸기를 확인함) */
  collect_gather: [CollectGatherParams, CollectGatherResult];
  /** 사용자가 고른 경로에 바이트 저장 (편집기 내보내기 등). 허용 확장자: hwp·hwpx·hml·pdf·md·txt·html·csv·xlsx·png.
   *  overwrite 로 있는 파일을 덮을 때 앱이 마지막으로 쓴 판이 아니면 앞 판을 백업(.bak)으로 남기고 backup_path 로 알린다 */
  write_file: [{ path: string; data_b64: string; overwrite?: boolean }, { path: string; backup_path?: string }];
  read_file_b64: [{ path: string }, { data_b64: string; name: string; size: number }];
  /** 내장 편집기로 열 바이트. token 은 editor_write 에 넘겨 HWP 저장 때 rhwp 가 빠뜨린 것을 원본에서 메운다(core/hwp-save).
   *  tracked: 변경 추적 문서 (rhwp 는 검토 기록이 섞인 화면용 본문을 읽는다. 저장하면 보이는 그대로 본문이 되고 추적 기록은 남지 않으며, 저장 보정을 하지 않는다). recover: 그 경로의 복구 사본을 연다 */
  /** expect_mtime_ms: 엔진이 다시 켜져 표를 다시 받을 때, 앱이 마지막으로 본 파일 수정 시각. 그사이 바깥에서 고쳤으면 그 시각을 표에 적어 다음 저장이 묻게 한다 */
  /** with_bytes: false 면 문서 바이트를 싣지 않는다(data_b64 는 빈 글자, size 는 그대로). 표만 다시 받을 때(엔진 다시 켜짐·저장 거절 뒤) 쓴다:
   *  96MB 문서면 응답 한 줄이 128MB 였다. 빠지면 true */
  editor_open: [{ path: string; recover?: boolean; expect_mtime_ms?: number; expect_sha256?: string; with_bytes?: boolean }, { data_b64: string; name: string; size: number; token: string; tracked: boolean; mtime_ms?: number; sha256?: string }];
  /** 편집기 내보내기 저장 — HWP 는 token 의 원본으로 구역 끝 묶음·필드 글자 종류·새 탭 폭을 메우고, 편집기가 쓴 판이 아닌 파일을 덮기 전엔
   *  `.bak`(이미 있으면 날짜 백업)을 남긴다(token 이 없어도, core/files/backup).
   *  tails_lost: 되붙이지 못한 묶음이 있다 (한글에서 열어 확인하라고 알린다). backup: false 면 .bak 을 만들지 않는다 (앱 작업 사본) */
  /** force: 연 뒤 다른 프로그램이 고친 파일이라도 덮는다 (사용자가 덮어쓰기를 고른 뒤).
   *  엔진에 없는 token(엔진이 다시 켜짐, 다른 문서를 열어 원본 바이트를 놓음)으로 HWP 나 있는 파일을 쓰면 "편집기 엔진이 다시 시작돼" 로 거절한다:
   *  화면이 editor_open expect_mtime_ms 로 새 표를 받아 한 번 더 저장한다(src/lib/editor-write) */
  editor_write: [{ path: string; data_b64: string; token?: string; overwrite?: boolean; backup?: boolean; force?: boolean }, { path: string; backup_path?: string; tails_lost?: boolean; mtime_ms?: number; sha256?: string }];
  /** 한글 편집기 복구 사본 (앱 데이터 폴더 recovery/, 문서 경로마다 하나) — 저장하지 않은 채 앱이 꺼져도 다음에 되살린다.
   *  되살리기는 editor_open recover. 지우는 건 저장했거나 사용자가 버렸을 때(recovery_discard). 목록으로 처음 보여 준 뒤 14일 지난 사본은 목록에서 지운다 */
  /** base_mtime_ms: 앱이 마지막으로 본 원본 수정 시각(열 때·저장할 때). 목록이 원본이 그 뒤 바뀌었는지(original_newer) 이것과 견준다 */
  recovery_write: [{ path: string; data_b64: string; title?: string; working?: boolean; base_mtime_ms?: number; base_sha256?: string }, { ok: boolean }];
  /** path: 그 문서의 사본만 (한글 이름 조합 방식·Windows 대소문자는 같은 파일로 본다) */
  recovery_list: [{ path?: string }, { entries: RecoveryEntry[] }];
  recovery_discard: [{ path: string }, boolean];
  /** 이 PC의 작업 흔적 지우기 — 복구 사본·작업 사본·임시 폴더의 앱 파일. skipped: 쓰는 중이라 남은 것 */
  wipe_traces: [Record<string, never>, { removed: number; skipped: number }];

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
  /** 깨진 기록 파일 안내 닫기 (되살리지 않고 이대로 씀). 닫은 것이 없으면 false */
  usage_dismiss_broken: [Record<string, never>, boolean];
  /** 보안 상태: 폐쇄망 모드·AI 공급자·자동 마스킹·이번 엔진 실행에서 허용한 외부 요청 수·최근 통신 기록 */
  security_status: [Record<string, never>, SecurityStatus];
  /** 예제로 해 보기 — 합성 예제 문서(가상의 가온시)를 앱 데이터 폴더로 복사하고 시연 흐름별 경로를 돌려준다.
   *  backups: 이번 실행에서 예제를 새 판으로 바꾸며, 사용자가 고쳐 저장한 예제를 남긴 백업 경로 (엔진이 꺼질 때까지 실린다) */
  samples_list: [Record<string, never>, { dir: string; note: string; scenarios: Array<{ id: 'precheck' | 'reply' | 'collect' | 'redact' | 'summary' | 'versions'; title: string; description: string; files: string[] }>; backups?: string[] }];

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
