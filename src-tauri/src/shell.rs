//! 우클릭 메뉴(Windows 탐색기·macOS Finder) + 밖에서 들어온 파일 묶기.
//!
//! - Windows: HKCU\Software\Classes\SystemFileAssociations\<확장자>\shell\KorDoc 계단식 메뉴(확장자마다 맞는 항목만),
//!   폴더는 Directory\shell·Directory\Background\shell. 관리자 권한·인증서 불필요, 기본 연결 프로그램(한컴 등)은 건드리지 않는다.
//!   (Win11 상단 메뉴가 필요하면 shell/windows 의 MSIX 패키지를 따로 쓴다.)
//! - macOS: ~/Library/Services 에 Finder 빠른 동작(.workflow) — kordoc:// 주소를 연다. 메뉴가 길어지지 않게 자주 쓰는 것만.
//! - 실행 인자(`--shell <동작> <파일…>`)·kordoc:// 주소·Finder "다음으로 열기"는 전부
//!   ShellCollector 로 모아, 같은 동작으로 0.4초 안에 들어온 파일을 한 묶음으로 프론트에 넘긴다.
//!   (탐색기는 여러 파일 선택 시 명령을 파일마다 따로 부른다. 화면이 아직 구독 전이면 쌓아 두었다가
//!   화면이 shell_take_pending 으로 받아 간다)
//! - 빠른 동작(quick)은 창을 띄우지 않는다: 화면이 숨은 채로 돌리고 알림만 낸다(src/lib/quick-actions.ts).
//!   꺼진 앱이 빠른 동작으로 켜졌으면 다 끝난 뒤 화면이 shell_quick_done 을 불러 앱을 끈다. 실패하면 화면이 shell_show 로 창을 연다.
//!
//! 이 파일은 동작 표(ACTIONS)를 두고, 나머지는 주제별 하위 모듈에 있다:
//! registry(Windows .reg 글·판 표지) · menu(메뉴 넣기·빼기, 운영체제별) · quick(창 없이 돌기·끄기 판단)
//! · collect(들어온 파일 묶기·화면으로 보내기) · card(문서 카드 창·닫기 묻기) · args(실행 인자·kordoc:// 주소 풀이).
//! 밖에서는 지금처럼 `shell::이름` 으로 부른다 (아래 pub use).

mod args;
mod card;
mod collect;
mod menu;
mod quick;
mod registry;

pub use args::*;
pub use card::*;
pub use collect::*;
pub use menu::*;
pub use quick::*;

/// 우클릭 메뉴 동작 하나
pub struct Action {
    pub id: &'static str,
    /// 파일 메뉴 이름
    pub label: &'static str,
    /// 창 없이 돌고 알림만 (화면 src/lib/quick-actions.ts 의 QUICK_ACTIONS 와 같아야 한다: 시험이 맞춰 본다)
    pub quick: bool,
    /// 보일 확장자 (비면 EXTS 전부)
    only: &'static [&'static str],
    /// 안 보일 확장자
    skip: &'static [&'static str],
    /// 파일 메뉴에 (false 면 폴더 메뉴에만)
    files: bool,
    /// 폴더 메뉴 이름 (없으면 폴더 메뉴에 안 넣음)
    folder: Option<&'static str>,
    /// 묶음. 메뉴에 실제로 넣은 바로 앞 항목과 묶음이 다르면 그 앞에 구분선 (확장자마다 빠지는 항목이 있어도 구분선이 남게)
    group: Group,
    /// macOS 빠른 동작으로도 (Finder 메뉴가 길어지지 않게 자주 쓰는 것만)
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    mac: bool,
}

/// 메뉴 묶음 (차례대로, 묶음 사이에 구분선)
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Group {
    /// 맡기기·요약
    Ai,
    /// 앱·편집기·여러 파일 한꺼번에 열기
    Open,
    /// 다른 형식으로 바꾸기·저장
    Change,
    /// 합치기·나누기
    Join,
    /// 점검·가리기·찾기
    Check,
}
use Group::*;

const HANGUL: &[&str] = &[".hwp", ".hwpx"];
const DOCS: &[&str] = &[".hwp", ".hwpx", ".hml", ".hwpml", ".docx", ".pdf"];
const IMAGES: &[&str] = &[".png", ".jpg", ".jpeg", ".webp"];
/// 영수증으로 지출조서: 그림·PDF (사진·스캔·전자영수증)
const RECEIPTS: &[&str] = &[".png", ".jpg", ".jpeg", ".webp", ".pdf"];
const NONE: &[&str] = &[];

const fn act(group: Group, id: &'static str, label: &'static str, quick: bool) -> Action {
    Action { id, label, quick, only: NONE, skip: NONE, files: true, folder: None, group, mac: false }
}

pub const ACTIONS: &[Action] = &[
    // 맨 앞은 맡기기 (macOS 는 ACTIONS[0].label 의 빠른 동작으로 깔렸는지 본다: 자리를 바꾸지 말 것, 이름을 바꾸면 옛 이름을 macOS LEGACY_ASK 에)
    // 문서 카드(작은 창): 이 문서로 무엇을 할지 말로 시키기
    Action { folder: Some("KorDoc AI에게 맡기기…"), mac: true, ..act(Ai, "ask", "KorDoc AI에게 맡기기…", false) },
    Action { mac: true, ..act(Ai, "summarize", "AI로 요약하기", false) },
    // 열기
    Action { mac: true, ..act(Open, "open", "앱에서 열기", false) },
    Action { files: false, folder: Some("여러 파일 한꺼번에 열기"), ..act(Open, "tools", "여러 파일 한꺼번에 열기", false) },
    Action { only: HANGUL, ..act(Open, "edit", "한글 편집기로 고치기", false) },
    // 바꾸기 (언제나 새 파일)
    Action { skip: &[".pdf"], folder: Some("모두 PDF로 저장"), mac: true, ..act(Change, "pdf", "PDF로 저장", true) },
    Action { skip: &[".hwpx"], folder: Some("모두 한글 문서로 바꾸기"), mac: true, ..act(Change, "hwpx", "한글 문서로 바꾸기", true) },
    Action { only: &[".pdf", ".hwp", ".hwpx", ".docx"], mac: true, ..act(Change, "shrink", "PDF 용량 줄이기", true) },
    // 그림: 용량 줄이기는 창 없이(긴 변 1920px), 크기는 골라야 해서 여러 파일 화면으로
    Action { only: IMAGES, ..act(Change, "imgshrink", "그림 용량 줄이기", true) },
    Action { only: IMAGES, ..act(Change, "imgresize", "그림 크기 바꾸기…", false) },
    Action { only: &[".pdf"], ..act(Change, "pagenum", "쪽 번호 넣기", true) },
    Action { only: &[".pdf", ".hwp", ".hwpx"], ..act(Change, "pdfimages", "쪽마다 그림으로 저장", true) },
    Action { skip: &[".png", ".jpg", ".jpeg", ".webp", ".xls", ".xlsx", ".md"], ..act(Change, "tables", "표를 엑셀로 뽑기", true) },
    // 마크다운은 이미 글이다 (바꾸면 같은 글의 "이름 (2).md" 가 나온다)
    Action { skip: &[".md"], ..act(Change, "convert", "글로 바꾸기", true) },
    // 문서 카드(작은 창)에서 읽은 값을 고치고 지출조서·클립보드 표로. macOS 빠른 동작은 Finder 메뉴가 길어져 넣지 않는다
    Action { only: RECEIPTS, ..act(Change, "receipt", "영수증으로 지출조서 만들기", false) },
    // 합치기·나누기: 형식은 화면이 고른 파일을 보고 정한다 (src/lib/quick-actions.ts)
    //   하나로 합치기: 전부 한글 문서면 서식 그대로 HWPX 하나, 하나라도 다른 형식이 섞이면 PDF 한 권
    //   나누기: 한글 문서는 구역·쪽 나눔마다, PDF 는 쪽마다
    //   그림은 PDF·한글 문서 중 고르게 따로 둔다 (하나로 합치기는 그림 메뉴에서 뺀다: 그림을 PDF 하나로와 같은 일)
    Action { only: IMAGES, ..act(Join, "imgpdf", "그림을 PDF 하나로", true) },
    Action { only: IMAGES, ..act(Join, "imghwpx", "그림을 한글 문서 하나로", true) },
    Action { skip: IMAGES, folder: Some("하나로 합치기 (이름 차례)"), mac: true, ..act(Join, "join", "하나로 합치기", true) },
    // 엑셀은 파일마다 시트 하나 (.xls 는 엔진의 서식 유지 합치기가 받지 않는다)
    Action { only: &[".xlsx"], folder: Some("엑셀 하나로 합치기 (이름 차례)"), ..act(Join, "xlsxmerge", "엑셀 하나로 합치기", true) },
    Action { only: &[".pdf", ".hwp", ".hwpx"], ..act(Join, "split", "나누기", true) },
    Action { mac: true, ..act(Join, "pdfwork", "PDF 쪽 편집하기", false) },
    Action { files: false, folder: Some("문서 수합하기"), ..act(Join, "collect", "문서 수합하기", false) },
    // 옛 판 동작: 메뉴에는 없고 kordoc:// 주소·실행 인자로만 (예전에 만든 바로 가기·링크가 계속 되게)
    Action { files: false, ..act(Join, "pdfmerge", "PDF 하나로 합치기", true) },
    Action { files: false, ..act(Join, "hwpmerge", "한글 문서 하나로 합치기", true) },
    Action { files: false, ..act(Join, "pdfsplit", "PDF 쪽마다 나누기", true) },
    Action { files: false, ..act(Join, "hwpsplit", "한글 문서 나누기", true) },
    // 점검·가리기 · 같은 문서의 판들과 최종본(문서 카드) · 접수함에 넣기
    Action { only: DOCS, ..act(Check, "precheck", "결재 전 점검하기", false) },
    Action { folder: Some("개인정보 모두 가리기"), mac: true, ..act(Check, "redact", "개인정보 가리기", true) },
    Action { only: &[".hwp", ".hwpx", ".docx", ".pdf"], ..act(Check, "compare", "신구대조표 만들기", false) },
    Action { skip: IMAGES, mac: true, ..act(Check, "versions", "최종본 찾기", false) },
    Action { only: &[".hwp", ".hwpx", ".pdf"], ..act(Check, "inbox", "받은 공문 접수하기", true) },
];

/// 메뉴 판. 항목을 바꾸면 올린다 → 켤 때 깔려 있으면 다시 깐다 (옛 항목이 남지 않게)
#[cfg_attr(not(any(windows, target_os = "macos")), allow(dead_code))]
const MENU_VERSION: &str = "13";

#[cfg_attr(not(windows), allow(dead_code))]
const EXTS: &[&str] = &[
    ".hwp", ".hwpx", ".hml", ".hwpml", ".pdf", ".docx", ".xls", ".xlsx", ".pptx", ".md", ".png", ".jpg", ".jpeg", ".webp",
];

pub fn is_action(a: &str) -> bool {
    ACTIONS.iter().any(|x| x.id == a)
}

pub fn is_quick(a: &str) -> bool {
    ACTIONS.iter().any(|x| x.id == a && x.quick)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn front_lists_match_menu() {
        // 화면이 아는 동작(useDeepLink LINK_ACTIONS)과 창 없이 도는 동작(quick-actions QUICK_ACTIONS)이 이 표와 같은지
        let list = |src: &'static str, name: &str| -> Vec<String> {
            let at = src.find(name).unwrap_or_else(|| panic!("{name} 를 못 찾음"));
            let body = &src[at..];
            let body = &body[body.find('[').unwrap() + 1..body.find(']').unwrap()];
            body.split(',').map(|x| x.trim().trim_matches('"').to_string()).filter(|x| !x.is_empty()).collect()
        };
        let mut link = list(include_str!("../../src/hooks/useDeepLink.ts"), "LINK_ACTIONS = [");
        let mut quick = list(include_str!("../../src/lib/quick-actions.ts"), "QUICK_ACTIONS = [");
        let mut ids: Vec<String> = ACTIONS.iter().map(|a| a.id.to_string()).collect();
        let mut q: Vec<String> = ACTIONS.iter().filter(|a| a.quick).map(|a| a.id.to_string()).collect();
        for v in [&mut link, &mut quick, &mut ids, &mut q] {
            v.sort();
        }
        assert_eq!(link, ids, "useDeepLink.ts LINK_ACTIONS 와 shell.rs ACTIONS 가 다릅니다");
        assert_eq!(quick, q, "quick-actions.ts QUICK_ACTIONS 와 shell.rs 의 quick 동작이 다릅니다");
        assert!(ACTIONS.iter().all(|a| !a.label.contains('—') && !a.label.contains('–')));
    }
}
