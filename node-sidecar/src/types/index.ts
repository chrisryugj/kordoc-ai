/** 공유 타입 정의 */

export type AiProviderId = 'none' | 'embedded' | 'openai' | 'local' | 'gemini' | 'anthropic' | 'claude-code' | 'codex' | 'gemini-cli';

/** 설정 파일 구조 (v2 — JSON, 앱 데이터 폴더) */
export interface Settings {
  version: 2;
  ai: {
    provider: AiProviderId;
    /** 내장 엔진 (node-llama-cpp, GGUF) */
    embedded: { model_path: string; context_size: number; gpu: 'auto' | 'off' };
    /** OpenAI 호환 주소 — Ollama·LM Studio·vLLM·기관 서버·OpenAI */
    openai: { base_url: string; api_key: string; model: string; vision_model: string };
    gemini: { api_key: string; model: string };
    anthropic: { api_key: string; model: string };
    /** 이 PC 의 로컬 모델 서버 — Ollama·LM Studio·llama.cpp 서버·vLLM 등 (OpenAI 호환, 보통 127.0.0.1) */
    local: { base_url: string; api_key: string; model: string };
    /** 구독 계정(Claude Code) — PC 에 설치해 로그인해 둔 프로그램. model 이 비면 프로그램 기본, cli_path 가 비면 자동으로 찾음 */
    claude_code: { model: string; cli_path: string };
    /** 구독 계정(ChatGPT/Codex) — 같은 방식 */
    codex: { model: string; cli_path: string };
    /** 구독 계정(Google/Antigravity CLI, 예전 Gemini CLI 자리) — 같은 방식 */
    gemini_cli: { model: string; cli_path: string };
    /** 구독 계정으로 문서 보내기 허용 — 인터넷으로 나가니 기본 꺼짐. 기관이 false 로 고정하면 구독 연결을 막는다 */
    allow_subscription: boolean;
    /** 클라우드 공급자로 보내기 전 개인정보 자동 마스킹 */
    redact_before_cloud: boolean;
    timeout_ms: number;
  };
  privacy: {
    /** 폐쇄망 모드 — 외부 통신 전면 차단 (사설·루프백 주소만 허용) */
    offline: boolean;
  };
  /** 내 기관 정보 — 서식 칸 자동 채움·공문 머리/끝·결재란·도장 */
  org: {
    name: string;
    dept: string;
    position: string;
    person: string;
    phone: string;
    fax: string;
    email: string;
    address: string;
    homepage: string;
    /** 결재 라인 직위 (예: 담당, 팀장, 과장) */
    approval_line: string[];
    /** kordoc 기관 서식 이름 (agencyNames) — 비면 공통 */
    agency: string;
    /** 관인·서명 이미지 경로 (PNG) */
    seal_image: string;
    /** 문서번호 앞부분 (예: 총무과-) */
    doc_number_prefix: string;
    /** 받은 공문 기한 셈에서 더 뺄 쉬는 날: 선거일·임시공휴일처럼 계산할 수 없는 날. 한 줄에 "2026-06-03" 또는 "2026-06-03 지방선거" */
    holidays: string[];
  };
  convert: {
    output_dir: string;
    /** 스캔 쪽 OCR: auto(필요한 쪽만) · force(전 쪽) · off */
    ocr: 'auto' | 'force' | 'off';
    /** 덮어쓰기 전 백업(.bak)을 둘 폴더. 비면 원본 옆 (공유 폴더에 .bak 이 쌓이지 않게 고른다) */
    backup_dir: string;
  };
  general: {
    log_level: 'debug' | 'info' | 'warn' | 'error';
  };
  /** 효과 집계 — 일 종류별 "손으로 할 때 걸리는 분" 가정치를 기관 실정에 맞게 덮어씀 (비면 기본값) */
  impact: {
    baselines: Record<string, number>;
  };
  /** 법령 근거 확인 — 법제처 Open API 아이디(OC). 비면 확인하지 않는다 */
  law: { oc: string };
  /** 지출조서 기관 서식 (core/receipt) — template_path 는 앱 데이터에 둔 서식 사본(비면 기본 서식), columns 는 서식 표 칸마다 넣을 값 */
  receipt: {
    template_path: string;
    template_name: string;
    columns: Array<{ header: string; field: string; by: string }>;
  };
  /** 기관 배포 설정(읽기 전용, get_settings 가 채움): 파일 위치·안내·고정된 항목 경로("privacy.offline" 꼴).
   *  problems 는 파일은 읽었지만 쓰지 않은 값(없는 항목·틀린 꼴·모르는 값·범위 밖, "locked.ai.provider: 모르는 값 …"),
   *  failsafe 는 그 가운데 고정한 값이 틀려 가장 조이는 값으로 대신 고정한 칸("ai.provider" 꼴: AI 끔·폐쇄망 모드 켬 등) */
  policy?: { source: string; notice?: string; locked: string[]; error?: string; problems?: string[]; failsafe?: string[] };
  /** settings.json 이 깨져 옆으로 옮기고 기본값으로 열었다(읽기 전용, get_settings 가 채움). file 은 옮겨 둔 파일, at 은 틀린 곳(줄·칸),
   *  offline 은 깨진 파일에서 폐쇄망 모드를 찾아 그대로 켬, empty 는 빈 파일(되살릴 내용 없음). 화면에서 값을 넣어 저장하거나
   *  안내를 닫거나(update_settings dismiss_broken) 되살리면 없어진다. 내부 저장(서식 학습·키 암호화)은 남긴다.
   *  unreadable 은 깨진 것이 아니라 읽을 수 없는 파일(권한): 옮기거나 덮어쓰지 않고 폐쇄망 모드만 켠 기본값으로 열었다(다시 읽히면 없어진다) */
  broken?: { file: string; at?: string; offline?: boolean; empty?: boolean; unreadable?: boolean };
}

/** Progress notification 데이터 */
export interface ProgressData {
  current: number;
  total: number;
  message: string;
  /** 일괄 작업에서 방금 끝난 한 파일의 결과. 사용자가 중간에 멈춰도 화면이 끝난 파일(만든 파일 경로)을 안다 */
  item?: { path: string; ok: boolean; output_path?: string; error?: string; note?: string };
}
