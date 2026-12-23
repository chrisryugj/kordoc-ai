# 기관 배포 설정 (policy.json)

기관 정보통신 담당자가 파일 하나로 여러 PC에 같은 설정을 미리 넣는 기능. 내부 AI 서버 주소, 기관 정보 기본값, 폐쇄망 모드 등을 넣고 그중 일부는 설정 화면에서 바꾸지 못하게 고정함. 고정은 보안 경계가 아님(아래 "주의").

- `defaults`: 사용자가 아직 정하지 않은 칸의 기본값. 사용자가 바꾸면 사용자 값이 이김.
- `locked`: 항상 이 값. 설정 화면에서 칸이 잠기고 "기관에서 정함" 표시가 붙음.

## 두는 곳

앱이 켜질 때 아래 순서로 찾고, 처음으로 읽을 수 있는 파일 하나만 씀. 앞 순서의 파일을 쓸 수 없으면(소유자·권한을 믿지 못함, 형식이 깨짐) 다음 순서의 파일로 넘어감.

| 순서 | 위치 | 비고 |
| --- | --- | --- |
| 1 | Windows: `C:\ProgramData\KorDoc AI\policy.json`. 환경변수 `ProgramData` 가 다른 폴더를 가리키면 그 폴더의 `KorDoc AI\policy.json` 도 이어서 봄 | **권장.** 관리자만 고칠 수 있게 둠 |
| 1 | macOS: `/Library/Application Support/KorDoc AI/policy.json` | **권장.** 관리자 권한이 있어야 쓸 수 있는 곳 |
| 2 | 설치 폴더의 `policy.json`: `node` 폴더가 들어 있는 폴더 (Windows 는 `kordoc-ai.exe` 가 있는 폴더, macOS 는 `KorDoc AI.app/Contents/Resources/`) | 설치 파일과 함께 묶어 배포할 때 |
| 3 | 환경변수 `KORDOC_AI_POLICY` 에 적은 경로 | 시험·특수 배치용. 1·2번 파일이 없거나 믿을 수 없을 때만 읽음 |

- 고정(`locked`)을 지키려면 1번 위치에 두고 사용자에게 쓰기 권한을 주지 않음. 읽기 권한은 남겨야 함(앱이 사용자 계정으로 읽음).
- **1번 위치의 파일은 관리자만 고칠 수 있을 때만 적용함.** Windows 는 파일과 `KorDoc AI` 폴더의 소유자가 Administrators·SYSTEM 이어야 하고, 관리자·SYSTEM 이 아닌 계정에 쓰기·지우기·권한 바꾸기 권한이 없어야 함. macOS 는 소유자가 root 이고 다른 사용자가 쓸 수 없어야 함. `%ProgramData%` 는 일반 사용자도 폴더와 파일을 만들 수 있어서, 이것을 보지 않으면 여럿이 쓰는 PC 에서 한 사용자가 만들거나 고친 정책 파일이 다른 사용자에게 적용됨.
  - 배포 도구(SCCM·그룹 정책 시작 스크립트)는 SYSTEM 으로 돌므로 폴더와 파일을 함께 만들면 그대로 됨. 관리자 권한 명령 프롬프트에서 폴더를 만들고 복사해도 됨.
  - 일반 사용자가 먼저 만든 폴더에 넣었거나 탐색기로 끌어다 놓았으면 적용되지 않음. 이때 앱 설정 화면에 "소유자가 관리자가 아니거나 일반 사용자가 고칠 수 있는 권한이 있어 적용하지 않았습니다"가 뜸. 소유자만 바꾸면 그 사용자의 쓰기 권한이 남으므로, 관리자 권한 명령 프롬프트에서 아래 두 줄로 소유자와 권한을 함께 맞춤.

    ```
    icacls "C:\ProgramData\KorDoc AI" /setowner Administrators /T
    icacls "C:\ProgramData\KorDoc AI" /inheritance:r /grant:r "Administrators:(OI)(CI)F" "SYSTEM:(OI)(CI)F" "Users:(OI)(CI)RX" /T
    ```

  - 소유자·권한 확인에는 PowerShell 을 씀. PowerShell 실행이 막힌 PC 에서는 확인하지 못해 1번 위치의 파일을 적용하지 않으므로, 그런 환경은 2번 위치(MSI 로 `Program Files` 에 설치한 폴더)를 씀.
- 1·2번 위치에 쓸 수 있는 파일이 있으면 사용자 환경변수(3번)는 읽지 않음. 1번 파일을 믿을 수 없어 2·3번으로 넘어가도 1번 파일의 조이는 고정값(AI 끔 `none`, 폐쇄망 모드 켬, 구독 계정 연결 막음, 보내기 전 가리기 켬. 값이나 철자가 틀려 조이는 값으로 바꾼 것도)은 그대로 남음. `ai.provider` 를 `none` 이 아닌 값으로 고정한 것과 서버 주소는 확인되기 전까지 적용하지 않음.
- 3번 환경변수로 준 정책은 앱에서 연결한 다른 AI 프로그램(MCP)의 엔진에도 걸림. 그 프로그램은 환경변수를 엔진에 넘기지 않으므로 앱이 연결할 때 정책 파일 경로를 함께 적고, 이미 연결해 둔 것은 앱이 켜질 때 앱 데이터(`policy-path.txt`)에 적은 경로로 따라감. 환경변수를 넣은 뒤 각 PC 에서 앱을 한 번 켜야 함.
- Windows 사용자 단위 설치(NSIS)는 설치 폴더를 사용자가 고칠 수 있으므로 2번 위치의 고정은 사용자가 지울 수 있음.
- macOS 는 앱 묶음(.app) 안을 고치면 서명 검사에 걸릴 수 있어 1번 위치를 씀.
- 파일을 고친 뒤에는 앱을 끝내고(트레이 포함) 다시 켜야 적용됨.

## 형식

UTF-8 로 저장한 JSON 파일. 메모장이 붙이는 BOM 은 읽음.

```json
{
  "version": 1,
  "notice": "설정 화면 맨 위에 보일 한 줄 (선택)",
  "defaults": { "org": { "name": "가온시" } },
  "locked": { "privacy": { "offline": true } }
}
```

`defaults`·`locked` 안에는 아래 "정할 수 있는 항목"의 경로를 구획 묶음으로 적음(`privacy.offline` 은 `"privacy": { "offline": true }`).

| 키 | 필수 | 내용 |
| --- | --- | --- |
| `version` | 예 | 숫자 `1` |
| `notice` | 아니요 | 안내 한 줄. 예: 배포 부서·문의처 |
| `defaults` | 아니요 | 기본값. 모양은 아래 항목표와 같음 |
| `locked` | 아니요 | 고정값. 모양은 아래 항목표와 같음 |

예시: 레포 루트 [`policy.example.json`](../policy.example.json) (가상의 가온시 값).

## 적용 순서

`앱 기본값 < defaults < 사용자 설정 < locked`

- 사용자 설정 파일(`settings.json`)에는 사용자가 직접 바꾼 값만 저장함. 기관 기본값·고정값은 써 넣지 않음.
- 그래서 `defaults` 를 고치면 사용자가 바꾸지 않은 칸은 새 값을 따라가고, 정책 파일을 빼면 고정 전에 사용자가 쓰던 값이 돌아옴.
- 고정된 칸을 저장하려 해도 그 값은 무시하고 나머지만 저장함.

## 정할 수 있는 항목

구획은 아래 8개만(`ai`·`privacy`·`org`·`convert`·`general`·`impact`·`law`·`receipt`). 같은 자리에 같은 형식(글자·숫자·true/false·글자 목록)이어야 함.

| 경로 | 형식 | 내용 |
| --- | --- | --- |
| `ai.provider` | 글자 | AI를 돌릴 곳: `none`(쓰지 않음)·`embedded`(이 PC 안)·`local`(이 PC에서 · 켜 둔 AI 프로그램)·`openai`(기관 서버)·`gemini`·`anthropic`·`claude-code`(구독 계정, Claude Code)·`codex`(구독 계정, Codex)·`gemini-cli`(구독 계정, Antigravity CLI. 예전 Gemini CLI 자리) |
| `ai.local.base_url` · `ai.local.model` · `ai.local.api_key` | 글자 | 이 PC에 켜 둔 AI 프로그램 주소(OpenAI 호환, 예: `http://127.0.0.1:11434/v1`)·모델·키(대개 비움). 키와 주소의 고정 규칙은 `ai.openai` 와 같음 |
| `ai.allow_subscription` | true/false | 구독 계정(Claude Code·Codex·Antigravity CLI)으로 문서 보내기 허용 (기본 `false`). **`locked` 에 `false` 로 두면 구독 연결을 막음**(설정 화면 칸이 "기관에서 막음"으로 잠기고 프로그램을 띄우지 않음). 이때 앱에서 연결한 다른 AI 프로그램(MCP)의 KorDoc AI 도구 호출과 새 연결 등록도 함께 막음. 고정하지 않은 기본값 `false` 는 MCP 를 막지 않음 |
| `ai.claude_code.model` · `ai.claude_code.cli_path` · `ai.codex.model` · `ai.codex.cli_path` · `ai.gemini_cli.model` · `ai.gemini_cli.cli_path` | 글자 | 구독 프로그램이 쓸 모델(빈 글자면 프로그램 기본)·실행 파일 위치(빈 글자면 PATH 와 흔한 설치 폴더에서 찾음). **`cli_path` 는 이 배포 설정으로만 정함**: 설정 화면과 사용자 settings.json 의 값은 버림(화면이 뚫려도 아무 실행 파일이나 띄우지 않게) |
| `ai.openai.base_url` | 글자 | 기관 AI 서버 주소 (OpenAI 호환, 예: `http://10.10.1.20:8000/v1`) |
| `ai.openai.api_key` | 글자 | 기관 서버 키 (아래 주의 참고). **키를 `locked` 로 고정하면 주소(`base_url`)도 함께 고정됨**: `locked` 의 주소, 없으면 `defaults` 의 주소, 그것도 없으면 앱 기본 주소(`http://127.0.0.1:11434/v1`). 기관 키가 사용자가 바꾼 주소로 나가지 않게 하는 것이므로 키를 고정할 때는 주소도 같이 적음. 주소만 고정하면 사용자가 다른 주소에 넣어 둔 키는 고정한 주소로 보내지 않음(`defaults` 에 키가 있으면 그 키를 씀) |
| `ai.openai.model` · `ai.openai.vision_model` | 글자 | 쓸 모델·그림 읽기 모델 이름 |
| `ai.gemini.api_key` · `ai.gemini.model` | 글자 | Gemini 키·모델 |
| `ai.anthropic.api_key` · `ai.anthropic.model` | 글자 | Claude 키·모델 |
| `ai.embedded.model_path` · `ai.embedded.context_size` · `ai.embedded.gpu` | 글자·숫자·글자 | 내장 모델 파일 경로, 한 번에 읽는 길이(토큰), GPU `auto`·`off` |
| `ai.redact_before_cloud` | true/false | 외부 AI로 보내기 전 개인정보 자동 가림 |
| `ai.timeout_ms` | 숫자 | AI 응답 대기 한도(밀리초) |
| `privacy.offline` | true/false | 폐쇄망 모드 (인터넷 주소로 나가는 요청 차단. 사설·루프백 주소의 기관 서버와 이 PC 는 허용). 켜면 구독 계정 연결과 다른 AI 프로그램(MCP)의 KorDoc AI 도구 호출도 막음 |
| `org.name` · `dept` · `position` · `person` · `phone` · `fax` · `email` · `address` · `homepage` | 글자 | 내 기관 정보 |
| `org.approval_line` | 글자 목록 | 결재선 직위, 예: `["담당", "팀장", "과장"]`. 100개까지, 항목마다 200자까지 |
| `org.agency` | 글자 | 기관 서식 이름 (빈 글자면 공통 서식) |
| `org.seal_image` | 글자 | 관인·서명 PNG 경로 (각 PC에 같은 경로로 파일을 둬야 함) |
| `org.doc_number_prefix` | 글자 | 문서번호 앞부분, 예: `총무과-` |
| `org.holidays` | 글자 목록 | 받은 공문 기한의 근무일 셈에서 더 뺄 날(선거일·임시공휴일·기관 휴무일. 공휴일·대체공휴일은 앱이 계산함), 예: `["2026-06-03 지방선거"]`. 100개까지, 항목마다 200자까지 |
| `convert.output_dir` | 글자 | 결과 저장 폴더 (빈 글자면 원본 옆) |
| `convert.ocr` | 글자 | 스캔 쪽 글자 읽기: `auto`·`force`·`off` |
| `convert.backup_dir` | 글자 | 덮어쓰기 전 백업(.bak) 폴더 (빈 글자면 원본 옆. 이 폴더에 쓸 수 없으면 저장하지 않음) |
| `general.log_level` | 글자 | `debug`·`info`·`warn`·`error` |
| `impact.baselines.<일 종류>` | 숫자 | 효과 집계 기준 시간(분) |
| `law.oc` | 글자 | 법제처 Open API 아이디. `locked` 로 고정하면 설정 화면에는 가려서(`****`) 보임 |
| `receipt.template_path` · `receipt.template_name` | 글자 | 지출조서 기관 서식 HWPX 의 경로(각 PC 에 같은 경로로 파일을 둠)·화면에 보일 서식 이름. 보통은 사용자가 설정 > 내 기관 정보에서 서식을 넣으면 앱이 채우는 칸이라 비워 둠 |
| `receipt.columns` | 묶음 목록 | 서식 표의 머리 칸마다 넣을 값, 예: `[{ "header": "지출일자", "field": "date" }, { "header": "금액", "field": "amount" }]`. `field` 는 `seq`·`date`·`vendor`·`brn`·`purpose`·`amount`·`supply`·`vat`·`payment`·`approval`·`owner`·`address`·`note` 가운데 하나(빈 글자면 그 칸은 비움). 100개까지 |

- `ai.provider`·`ai.embedded.gpu`·`convert.ocr`·`general.log_level` 은 표에 적은 값만 받고(대소문자·앞뒤 빈칸은 맞춰 받음), `ai.timeout_ms`(100~3600000)와 `impact.baselines`(0~1440분)는 범위도 봄. 벗어난 값은 버리고 설정 화면에 표시함.
- 목록 칸(`org.approval_line`·`org.holidays`·`receipt.columns`)이 개수·글자 수 한도를 넘거나 항목 꼴이 다르면 그 목록만 버리고 설정 화면에 표시함.
- 글자 칸은 칸마다 4,096자까지. 넘는 값은 그 값만 버리고 설정 화면에 표시함(고정한 `ai.provider` 는 가장 조이는 값으로 고정).
- 경로 칸(`convert.output_dir`·`convert.backup_dir`·`org.seal_image`·`ai.embedded.model_path`·`receipt.template_path`·`cli_path`)은 이 PC 의 폴더나 드라이브 문자로 연결한 공유 폴더의 절대 경로로 적음(예: `Z:\서식\관인.png`). `%USERPROFILE%`·`~` 는 풀어 쓰지 않음: 그렇게 적은 `convert.output_dir`·`convert.backup_dir` 는 그 값만 버리고(설정 화면에 표시) 나머지 경로 칸은 값을 둔 채 설정 화면에 알림. 사용자마다 다른 저장 폴더가 필요하면 `convert.output_dir` 를 빼면 각자 문서 폴더의 `KorDoc AI 결과` 에 저장함. `\\서버\공유\…` 꼴의 네트워크 경로(UNC)도 적지 않음: `convert.output_dir` 는 그 값만 버리고(설정 화면에 표시) 사용자가 고른 폴더나 기본 폴더(문서 폴더의 `KorDoc AI 결과`)에 저장하고, `convert.backup_dir` 도 그 값만 버려 백업을 원본 옆에 두며, `org.seal_image` 는 날인할 때 오류가 남. Windows 의 시스템 폴더(`C:\Windows`·`Program Files`·`ProgramData`)를 적은 `convert.output_dir`·`convert.backup_dir` 도 그 값만 버림.
- 설정 화면에서 잠금 표시가 붙는 칸: 내 기관 정보 전체, AI 연결(AI를 돌릴 곳·주소·키·모델·자동 가림), 보안의 폐쇄망 모드, 첫 실행 안내의 같은 칸. 내장 모델 설정은 한 줄 안내만 보임. 저장 폴더·백업 폴더·글자 읽기 기본값(저장과 연결), 법령 아이디(법령 확인), 효과 집계 기준 시간(효과 화면)에도 잠금 표시가 붙음. `general.log_level`·`ai.timeout_ms` 는 화면에 칸이 없어 엔진에서만 고정되고, `receipt` 는 고정해도 화면에 잠금 표시가 없음(저장하려 하면 엔진이 그 값을 무시함).

## 잘못됐을 때

| 상황 | 동작 |
| --- | --- |
| 파일을 못 읽음, UTF-8 아님, JSON 문법 오류, `version` 이 1이 아님 | 파일 전체를 무시하고 사용자 설정으로 엶. 설정 화면 맨 위에 "기관 배포 설정 파일을 읽지 못했습니다: (까닭과 할 일)" 과 파일 경로 표시 |
| 정책 파일이나 그 폴더에 사용자 읽기 권한이 없음 | 위와 같이 무시하고 사용자 설정으로 엶. 설정 화면에 "이 계정에 읽기 권한이 없어 파일을 열 수 없습니다" 표시. 쓰기는 관리자만, 읽기는 사용자에게도 허용해야 함(위 `icacls` 두 줄의 `Users:(OI)(CI)RX`) |
| 앱이나 앱에서 연결한 AI 프로그램(MCP)이 도는 중에 잘 읽던 정책 파일을 열 수 없게 됨 | 끌 때까지 앞서 읽은 값을 그대로 적용하고 설정 화면에 까닭을 알림. 다시 켜면 위 줄과 같음 |
| 앞 순서 파일을 쓸 수 없어 뒤 순서 파일을 씀 | 뒤 순서 파일을 적용하고, 앞 순서 파일의 경로와 쓰지 못한 까닭을 설정 화면에 함께 표시 |
| 같은 묶음 안에 같은 이름을 두 번 적음(`"ai": { … }` 를 두 번 등) | 두 곳을 합쳐 적용하고 설정 화면에 알림. 같은 칸의 값이 서로 다르면 뒤의 값을 쓰되, 고정한 `ai.provider`·`privacy.offline`·`ai.allow_subscription`·`ai.redact_before_cloud` 는 가장 조이는 값으로 고정 |
| 모르는 구획·항목, 형식이 다른 값, `__proto__`·`constructor`·`prototype` 같은 금지 이름 | 그 값만 버리고 나머지는 적용. 설정 화면에 "기관 배포 설정에서 고칠 곳 N개를 찾았습니다" 와 항목별 까닭 표시(8개까지, 나머지는 수만. 엔진 로그에는 모두 남음) |
| `locked` 의 보안 칸(`ai.provider`·`privacy.offline`·`ai.allow_subscription`·`ai.redact_before_cloud`)이 틀린 값이거나 이름 철자가 가까움, `locked` 이름 자체의 철자가 틀림 | 버리지 않고 가장 조이는 값(AI 끔, 폐쇄망 모드 켬, 구독 계정 연결 막음, 보내기 전 가리기 켬)으로 고정하고 설정 화면에 표시 |

JSON 문법 오류는 몇째 줄 몇째 칸 근처인지 알려 줌. 흔한 원인은 마지막 항목 뒤 쉼표, 작은따옴표, 닫는 괄호 빠짐.

## 확인 방법

1. 정책 파일을 두고 앱을 다시 켬.
2. 설정 화면 맨 위 안내 확인: "기관 배포 설정이 적용됐습니다: (notice)" 와 읽은 파일 경로.
3. 고정한 칸마다 "기관에서 정함" 표시와 잠김 확인. 표시가 없으면 경로 철자와 형식(글자·숫자·true/false)을 확인함. 쓰지 않은 값과 그 까닭은 설정 화면의 "고칠 곳" 안내에 항목별로 나옴.
4. 기본값을 넣은 칸에 그 값이 들어 있는지 확인 (사용자가 이미 바꾼 칸은 사용자 값이 보임).

## 주의

- 정책 파일은 PC 사용자가 읽을 수 있음. `api_key` 를 넣으면 화면에서는 가려도 파일을 열면 보이므로 기관 내부 서버용 키만 넣음.
- 고정은 설정 화면과 엔진에서 값을 바꾸지 못하게 하는 장치이며 보안 경계가 아님. PC 관리자 권한이 있으면 정책 파일 자체도 고칠 수 있음.

## 우클릭 메뉴 (Windows 탐색기)

- 메뉴는 사용자 계정마다 따로 들어감: `HKCU\Software\Classes\SystemFileAssociations\<확장자>\shell\KorDoc`. 관리자 권한은 필요 없고, 설치 파일(NSIS·MSI)은 메뉴를 넣지 않음.
- 사용자가 직접 넣을 때: 설정 > 저장과 연결 > 탐색기 우클릭 메뉴 > 메뉴 넣기.
- 여러 PC에 넣을 때: 사용자마다 그 사용자 계정으로 아래 명령을 실행함(로그온 스크립트 등). MSI 를 관리자 계정으로 일괄 설치해도 각 사용자의 메뉴는 이 명령을 그 사용자로 돌려야 들어감.

| 명령 | 하는 일 |
| --- | --- |
| `kordoc-ai.exe --shell-menu install` | 메뉴 넣기 (메뉴는 이 명령을 실행한 `kordoc-ai.exe` 경로를 가리킴) |
| `kordoc-ai.exe --shell-menu uninstall` | 메뉴 빼기 |
| `kordoc-ai.exe --shell-menu status` | 들어 있는지 확인 |

- 창 없이 처리하고 끝남. 성공하면 종료 코드 0, 실패하면 1. 배포판은 창 앱이라 명령 프롬프트가 끝나길 기다리지 않고 안내 글도 보이지 않으므로, PowerShell 에서 끝날 때까지 기다린 뒤 종료 코드와 레지스트리로 확인함.

```powershell
# 사용자 단위 설치(NSIS) 기본 위치. MSI 로 깔았으면 그 설치 폴더의 kordoc-ai.exe
$exe = "$env:LOCALAPPDATA\KorDoc AI\kordoc-ai.exe"
$p = Start-Process -FilePath $exe -ArgumentList '--shell-menu', 'install' -Wait -PassThru
if ($p.ExitCode -ne 0) { Write-Error "우클릭 메뉴를 넣지 못했습니다(종료 코드 $($p.ExitCode)). 앱을 한 번 켜서 설정 > 저장과 연결에서 메뉴 넣기를 눌러 보세요." }
Test-Path 'HKCU:\Software\Classes\SystemFileAssociations\.hwpx\shell\KorDoc'   # True 면 들어 있음
```

- 지울 때: 사용자 단위 설치(NSIS)의 제거 프로그램은 제거가 끝난 뒤 제거하는 사용자의 메뉴를 지움(켜 둔 앱을 닫을지 묻는 창에서 취소하면 메뉴도 그대로 둠). MSI 제거는 지금 사용자와 불러온 모든 사용자 하이브에서 이 설치가 건 메뉴(KorDocExe 표지가 이 설치이거나 표지 없는 옛 키)와 kordoc:// 키를 지움(파일 사용 검사 뒤). MSI 로 판을 올릴 때(옛 판 제거 → 새 판 설치)는 지우지 않음.
- 불러오지 않은 사용자(제거 때 로그온하지 않은 사용자)의 메뉴는 남을 수 있음. 남은 메뉴를 누르면 "프로그램을 찾을 수 없음"이 뜨므로 그 사용자로 저장소의 `docs/remove-explorer-menu.reg` 를 실행함(`reg import remove-explorer-menu.reg`, 관리자 권한 필요 없음. 메뉴 키만 지움).
- macOS 는 Finder 빠른 동작(`~/Library/Services/KorDoc - … .workflow`)으로 들어가고, 같은 명령을 `"/Applications/KorDoc AI.app/Contents/MacOS/kordoc-ai" --shell-menu install` 로 실행함.

## 공유 폴더 (네트워크 경로)

- 앱은 `\\서버\공유\…` 꼴의 네트워크 경로(UNC)를 열거나 저장하지 않음(NTLM 릴레이 같은 공격을 막으려는 것). 문서 열기·저장 위치·폴더 감시·관인 그림 모두 같음.
- 공유 폴더는 드라이브 문자(예: `Z:`)로 연결한 뒤 그 경로로 고름. 정책 파일의 경로 칸도 같음(위 "정할 수 있는 항목").

## PC 준비

- PDF 내보내기(한글·글 문서를 PDF 로, 합본 PDF)는 Microsoft Edge 나 Google Chrome 으로 인쇄해서 만듦. Windows 10·11 은 보통 Edge 가 들어 있음. macOS 는 Chrome(또는 Edge)을 응용 프로그램 폴더에 설치함. 둘 다 없으면 "PDF로 내보내려면 Microsoft Edge나 Chrome이 필요합니다" 오류가 남.
- 내장 AI 모델 파일(.gguf, 기본 추천 모델 약 2.3GB)은 설치 파일에 없음. PC 마다 설정 > AI 연결에서 한 번 받거나, 받은 파일을 USB 로 옮겨 가져옴. 정책의 `ai.embedded.model_path` 로 가리키려면 각 PC 의 같은 경로에 파일을 둠.
