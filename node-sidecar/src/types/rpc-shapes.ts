/**
 * KorDoc AI v2 사이드카 RPC 의 매개변수·결과 모양 타입.
 * 메서드 목록(정본)은 rpc-contract.ts 의 RpcMethods 이고, 이 파일은 그 모양만 담는다. 프론트는 rpc-contract.ts 로 읽는다.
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
  /** 바꿀 말이 정해진 지적(쉬운 말·순화어·날짜 띄어쓰기) — lint_fix 로 서식 그대로 고칠 수 있다.
   *  from·to 는 문서 글(파싱한 마크다운, 물결이 "\~" 로 적힌다) 그대로라 lint_fix 에 그대로 넘긴다.
   *  shown: 화면·편집기 AI 에 보일 글(원문 글자 표기를 푼 것). 문서 글과 같으면 없다 */
  fix?: { from: string; to: string; shown?: { from: string; to: string } };
  /** 화면에 보일 갈래 이름 (규칙 코드 대신, 예: 날짜 표기·금액 표기) */
  category?: string;
  /** 걸린 곳을 감싼 낱말들 (마크다운 표지를 걷어 낸 화면용 발췌) */
  context?: string;
  /** 걸린 곳이 있는 쪽 (알 때만, 1부터) */
  page?: number;
}

export type RedactRule = 'rrn' | 'phone' | 'email' | 'card' | 'account' | 'passport' | 'driver' | 'brn' | 'crn' | 'ip' | 'name' | 'address' | 'birth' | 'vehicle';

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
  /** 넣을 때 읽은 원본 PDF의 지문. 엔진이 다시 켜져도 쪽을 저장할 때 확인한다. */
  sha256?: string;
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
export type PdfComposePage = { path: string; page: number; rotate?: number; sha256?: string } | { blank: { width: number; height: number } };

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
  /** output_path 의 있는 파일을 덮는다 (화면·작업 도구는 보내지 않는다). 읽기 전용이면 거절하고, 앱이 마지막으로 쓴 판이 아니면 앞 판을 백업한다 */
  overwrite?: boolean;
}

export interface PdfComposeResult {
  /** notice: A4 에 맞추며 입력 칸·메모를 쪽에 굳혔거나 못 넣은 것이 있을 때 화면에 띄울 알림. backup_path: overwrite 로 덮으며 남긴 앞 판 백업 */
  outputs: Array<{ output_path: string; backup_path?: string; page_count: number; bytes: number; notice?: string }>;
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
  /** 한글이 저장한 줄 배치 정보도 없고 너무 커서 줄을 다시 짜지도 않은 한글 문서(HWP·HWPX)라 page_count 가 어림(구역 수나 글 양). 화면은 "약 n쪽"으로,
   *  쪽 수로 판단할 때는 doc_info exact_pages 로 다시 센다 */
  page_estimated?: boolean;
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
  /** 화면에 보이지 않는 글(흰 글자·아주 작은 글자, 한글이 열지 않는 구역)이 든 문서의 알림 한 줄 */
  unseen?: string;
  warnings: string[];
}

export interface DocWeight {
  /** 풀린 본문(XML)이 아주 큰 문서(30MB~): 읽기·점검·미리보기 하나가 메모리 2GB 안팎을 쓴다(2만 행 표 문서 실측).
   *  ZIP 끝의 목록만 보고 정한다: HWPX·DOCX 같은 ZIP 문서만 알 수 있고 HWP·PDF 는 늘 false */
  heavy: boolean;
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
  /** 요청 문장과 그 기한(YYYY-MM-DD), 공문에 적힌 기한 시각(HH:MM) */
  requests: Array<{ text: string; due?: string; due_time?: string }>;
  /** 가장 이른 기한 YYYY-MM-DD — 사람이 고친 값이 우선 */
  due?: string;
  status: 'todo' | 'done';
  note?: string;
}

/** 근무일 셈에서 빼는 쉬는 날 (inbox_list holidays): 관공서 공휴일·대체공휴일과 설정 org.holidays 의 기관 휴일 */
export interface InboxHoliday {
  /** YYYY-MM-DD */
  date: string;
  name: string;
}

/** 받은 공문 목록 파일(inbox.json)이 깨져 옆으로 옮기고 새로 시작했다 (inbox_list). file 은 옮겨 둔 파일, at 은 틀린 곳(줄·칸),
 *  empty 는 빈 파일(되살릴 내용 없음). 안내 닫기(inbox_dismiss_broken)까지 남는다 */
export interface InboxBroken {
  file: string;
  at?: string;
  empty?: boolean;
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
  /** 실제로 모은 제출 파일 수 (못 읽음·따로 볼 문서·같은 부서가 다시 내 뺀 판 제외). 효과 집계는 이 수를 센다 */
  submissions: number;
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
  /** check: 값을 하나도 옮기지 못한 문서(separate)만 냈다 (따로 확인, submitted 는 false 지만 missing 에는 들지 않는다) */
  status: Array<{ dept: string; in_roster: boolean; submitted: boolean; unreadable?: boolean; check?: boolean; files: string[]; paths: string[]; blanks: number }>;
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
  /** 대조하지 못한 인용 수 (status unchecked: 묻지 못함·조문을 받지 못함·자치법규·상한). 엔진은 늘 채운다.
   *  고칠 것이 0 이어도 이것이 있으면 다 확인한 것이 아니다 */
  unchecked?: number;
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

/** 그 갈래의 서식에 자리가 있는 것. 표지·목차는 처음에 켜 두는지(빠졌으면 자리가 없다), 결재란은 자리가 있는지 */
export interface PresetParts { cover?: boolean; toc?: boolean; approval: boolean }

export interface GongmunMeta {
  presets: Array<{ id: string; label: string; description: string; parts: PresetParts }>;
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
  /** 안 주면 그 갈래의 처음 값(개조식 보고서·업무보고는 표지가 있다), false 면 표지 없이 */
  cover?: { org?: string; date?: string } | false;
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
  /** 심각한 것부터 (같은 심각도는 문서 순서). rule 이 PRIVACY_* 면 개인정보, EMPTY_FIELD 는 빈 누름틀, SUM_MISMATCH 는 표 합계, RATIO_MISMATCH 는 비율·증감 */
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
  /** 받다 만 조각(이름.gguf.part): 다시 받으면 여기서 이어 받는다. 화면이 크기를 보이고 지울 수 있게 */
  part?: { path: string; size: number };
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
  /** list: 이 열이 들어가는 목록 이름. groups: 서로 다른 값의 수(목록이 있는 서식만: 이 열로 모으면 나올 문서 수) */
  columns: Array<{ name: string; fields: string[]; sample?: string; list?: string; groups?: number }>;
  /** 줄마다 반복하는 목록과 항목마다 넣을 명부 열(없으면 비운다). 열이 하나라도 맞으면 명부 여러 줄이 문서 한 장이다 */
  lists?: Array<{ name: string; fields: Array<{ name: string; column?: string }> }>;
  /** 명부·기관 정보로 채우지 않는 칸: clears 는 양식에 적힌 개인정보로 보이는 값을 빈칸으로 지움, value 는 그대로 남는 양식 값.
   *  열·기관 정보가 있는 칸의 clears·value 는 같은 이름의 다른 칸(보호자 줄) 이야기다: 명부 값은 앞 칸에만 들어간다.
   *  이름이 앞부분만 같은 명부 열이 그 칸의 글을 지워 막은 칸은 열·기관 정보·clears 없이 value 만(만든 문서에서도 그대로 남는다) */
  fields: Array<{ name: string; column?: string; org?: string; clears?: boolean; value?: string }>;
  rejected: string[];
  /** 넣을 칸에 다른 칸 이름(label)이 적혀 있어 넣지 않는 명부 열(key). form_fill 의 label_cells 와 같다 */
  label_cells?: Array<{ key: string; label: string }>;
  /** 같은 이름의 빈칸이 더 있어 앞 칸에만 넣는 명부 열. form_fill 의 same_left 와 같다 */
  same_left?: string[];
  /** 엑셀에서 숨긴 행이라 건너뛴 줄 수 (없으면 빠짐) */
  hidden_rows?: number;
  /** 만든 문서에 남는, 칸 값이 아닌 개인정보로 보이는 글(본문 문단·한 칸 틀 안 문장. 지우지 않는다: 양식에서 고치라고 알린다) */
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
  fields: Array<{ name: string; guide?: string; multiline?: boolean; check?: boolean }>;
  /** "{{성명}}" 처럼 글자로 적은 변수가 있는 서식: fields 는 변수와 빈칸을 함께 담고, 채우기는 template_fill 로(편집기는 누름틀만 채운다) */
  vars?: boolean;
  /** 줄마다 반복하는 목록과 항목 이름 */
  lists?: Array<{ name: string; fields: string[] }>;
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
  /** 단위별 처리 수 (문서·건은 '건' 하나로, 쪽·장·파일은 따로. 0 은 뺌). 쪽·장을 건수와 더하면 스캔 300쪽 하나가 "처리 문서 300건"이 됐다 */
  unit_counts: Array<{ unit: string; count: number }>;
  /** 처리 건수 (unit_counts 의 '건': 문서·건 단위 일만, 쪽·장·파일은 빼고) */
  total_count: number;
  total_saved_min: number;
  /** 기록 파일(usage.json)이 깨져 옆으로 옮기고 새로 시작했다 (받은 공문 목록과 같은 꼴). 안내 닫기(usage_dismiss_broken)까지 남는다 */
  broken?: InboxBroken;
}

export interface SecurityStatus {
  offline: boolean;
  ai_provider: Settings['ai']['provider'];
  ai_is_cloud: boolean;
  redact_before_cloud: boolean;
  /** 이번 엔진 실행에서 허용한 외부 요청 수. 실제 전송 여부는 알 수 없다. */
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

// ── 바뀐 값 맞추기 ──

/** 여러 문서에 함께 나오는 값 */
export interface CommonValue { value: string; kind: 'date' | 'time' | 'money'; docs: number; count: number }

/** 바뀔 자리 하나. at: 문서 안의 차례(뺄 자리를 가리킬 때), left·right: 앞뒤 글 */
export interface ValueHit { at: number; before: string; after: string; left: string; right: string; note?: string }

export interface ValueDoc {
  path: string;
  ok: boolean;
  error?: string;
  /** 바꿀 수 있는 자리 수 (hits 는 앞 200곳까지) */
  found: number;
  hits: ValueHit[];
  /** 옛 값이 있지만 직접 고쳐야 하는 자리 */
  manual: Array<{ text: string; reason: string }>;
  output_path?: string;
  replaced?: number;
  warnings?: string[];
}
