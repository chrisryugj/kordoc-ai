//! 엔진을 멈추게 한 호출 장부. 멈춤 감시(manager.rs spawn_watchdog)가 ping 에 답하지 않는 엔진을 다시 켤 때,
//! 멈춤 전에 보낸 호출 가운데 멈춤을 부른 호출을 가려 "엔진이 멈췄습니다(프로세스 종료)" 대신 ENGINE_HUNG 으로 끝낸다.
//! 화면(src/lib/rpc.ts DEAD)은 "프로세스 종료" 표지를 보면 읽기 호출을 새 엔진에 그대로 다시 보내, 엔진을 멈추게 한 그 읽기가
//! 새 엔진도 같은 자리에서 멈추게 했다(감시가 2분 넘게 기다린 뒤 또 죽이고, 그사이 시작한 다른 일까지 같이 죽었다).
//! 같은 요청이 잇달아 엔진을 멈추게 하면(사용자가 다시 눌러도) 엔진에 보내지 않고 ENGINE_KILLER 로 막는다.

use std::collections::{HashMap, HashSet};
use std::time::Instant;

/// 엔진을 멈추게 했을 호출이 받는 오류. "프로세스 종료" 표지(화면이 다시 보내는 표지)를 넣지 않는다
pub(super) const ENGINE_HUNG: &str = "이 문서를 처리하다 문서 엔진이 멈춰 엔진을 다시 켰습니다. 같은 문서로 다시 하면 또 멈출 수 있습니다. 한글에서 열어 다른 이름으로 저장한 뒤 그 파일로 해 보세요.";

/// 멈춤 감시가 엔진을 다시 켤 때 걸려 있던 호출 가운데 탓을 하나로 정하지 못한 것이 받는 오류. 화면이 다시 보내지 않는 문장이다
/// (탓을 정하지 못한 호출 가운데 멈춤을 부른 호출이 있을 수 있다: 다시 보내면 새 엔진도 같은 자리에서 멈췄다)
pub(super) const ENGINE_RESET_CALL: &str = "문서 엔진이 오래 답하지 않아 다시 켰습니다. 하던 일을 다시 해 보세요. 같은 문서에서 또 그러면 한글에서 열어 다른 이름으로 저장한 뒤 그 파일로 해 보세요.";

/// 끝난 호출이 멈춤 감시의 다시 켜기와 어떤 사이였나
#[derive(Debug, PartialEq, Eq)]
pub(super) enum Ended {
    /// 다시 켜기와 상관없다
    Plain,
    /// 다시 켤 때 걸려 있었다 (탓을 하나로 정하지 못함)
    Restarted,
    /// 멈춤의 탓으로 정해졌다
    Hung,
}

/// 같은 요청을 하다 엔진이 잇달아 멈췄다: 엔진에 보내지 않고 바로 끝낸다 (그 요청이 한 번이라도 끝까지 답을 받으면 풀린다)
pub(super) const ENGINE_KILLER: &str = "이 문서를 처리하다 문서 엔진이 잇달아 멈춰 이 작업은 다시 하지 않았습니다. 한글에서 열어 다른 이름으로 저장한 뒤 그 파일로 해 보거나, 앱을 다시 켠 뒤 해 보세요.";

/// 매개변수 없이 부른 요청(목록·설정 읽기처럼 문서를 지목하지 않은 호출)이 멈춤의 탓일 때: "이 문서를 처리하다…한글에서 열어 다른 이름으로
/// 저장" 은 엉뚱한 안내다. 화면(src/lib/engine-back.ts HUNG)이 알아보는 "문서 엔진이 멈춰 엔진을 다시 켰습니다" 는 그대로 둔다
pub(super) const ENGINE_HUNG_PLAIN: &str = "이 작업을 하다 문서 엔진이 멈춰 엔진을 다시 켰습니다. 다시 해 보고, 또 멈추면 앱을 다시 켠 뒤 해 보세요.";
pub(super) const ENGINE_KILLER_PLAIN: &str = "이 작업을 하다 문서 엔진이 잇달아 멈춰 다시 하지 않았습니다. 앱을 다시 켠 뒤 해 보고, 계속되면 PC를 다시 시작하세요.";

/// 매개변수가 없는 호출인가 (화면이 호출마다 붙이는 __stream 은 세지 않는다)
fn bare(params: Option<&serde_json::Value>) -> bool {
    match params {
        None | Some(serde_json::Value::Null) => true,
        Some(serde_json::Value::Object(m)) => m.keys().all(|k| k == "__stream"),
        Some(_) => false,
    }
}

/// 멈춤의 탓으로 정해진 호출이 받는 문장
pub(super) fn hung_words(params: Option<&serde_json::Value>) -> &'static str {
    if bare(params) { ENGINE_HUNG_PLAIN } else { ENGINE_HUNG }
}

/// 잇달아 엔진을 멈추게 해 막힌 호출이 받는 문장
pub(super) fn killer_words(params: Option<&serde_json::Value>) -> &'static str {
    if bare(params) { ENGINE_KILLER_PLAIN } else { ENGINE_KILLER }
}

/// 같은 요청이 이만큼 잇달아 엔진을 멈추게 했으면 막는다 (한 번은 다른 까닭의 멈춤일 수 있어 사용자가 한 번 더 해 볼 수 있다)
const KILLS_BEFORE_BLOCK: u32 = 2;

/// 요청 지문: 메서드와 매개변수(화면이 호출마다 새로 붙이는 __stream 빼고). 긴 글은 길이와 앞뒤 4KB 만 본다
/// (큰 저장 요청의 문서 바이트를 통째로 훑지 않게)
pub(super) fn fingerprint(method: &str, params: Option<&serde_json::Value>) -> u64 {
    use std::hash::{Hash, Hasher};
    fn walk(v: &serde_json::Value, h: &mut std::collections::hash_map::DefaultHasher, top: bool) {
        match v {
            serde_json::Value::Null => 0u8.hash(h),
            serde_json::Value::Bool(b) => (1u8, b).hash(h),
            serde_json::Value::Number(n) => (2u8, n.to_string()).hash(h),
            serde_json::Value::String(s) => {
                let b = s.as_bytes();
                (3u8, b.len()).hash(h);
                if b.len() <= 8192 {
                    b.hash(h);
                } else {
                    b[..4096].hash(h);
                    b[b.len() - 4096..].hash(h);
                }
            }
            serde_json::Value::Array(a) => {
                (4u8, a.len()).hash(h);
                for x in a {
                    walk(x, h, false);
                }
            }
            serde_json::Value::Object(m) => {
                5u8.hash(h);
                for (k, x) in m {
                    if top && k == "__stream" {
                        continue;
                    }
                    k.hash(h);
                    walk(x, h, false);
                }
            }
        }
    }
    let mut h = std::collections::hash_map::DefaultHasher::new();
    method.hash(&mut h);
    if let Some(p) = params {
        walk(p, &mut h, true);
    }
    h.finish()
}

#[derive(Default)]
pub(super) struct HangBook(std::sync::Mutex<Book>);

#[derive(Default)]
struct Book {
    /// 기다리는 호출: id → (요청 지문, 보낸 때)
    calls: HashMap<u64, (u64, Instant)>,
    /// 멈춤 감시가 멈춤의 탓으로 표시한 호출 id
    hung: HashSet<u64>,
    /// 멈춤 감시가 다시 켤 때 걸려 있던 호출 id (탓을 하나로 정하지 못한 것)
    restarted: HashSet<u64>,
    /// 요청 지문 → 그 요청을 하다 엔진을 다시 켠 횟수
    killers: HashMap<u64, u32>,
    /// 엔진이 마지막으로 답한 ping 을 보낸 때 (엔진을 켠 때 포함)
    last_answered: Option<Instant>,
}

impl HangBook {
    fn book(&self) -> std::sync::MutexGuard<'_, Book> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// 이 요청이 잇달아 엔진을 멈추게 해 막혔나
    pub fn blocked(&self, fp: u64) -> bool {
        self.book().killers.get(&fp).is_some_and(|n| *n >= KILLS_BEFORE_BLOCK)
    }

    /// 호출을 보낸다
    pub fn sent(&self, id: u64, fp: u64) {
        self.book().calls.insert(id, (fp, Instant::now()));
    }

    /// 호출이 끝났다. answered: 엔진이 답을 줬다(그 요청은 엔진을 멈추게 하는 요청이 아니다: 셈을 지운다).
    /// 돌려주는 값: 멈춤 감시가 이 호출을 멈춤의 탓으로 표시했나, 다시 켤 때 걸려 있었나
    pub fn finished(&self, id: u64, fp: u64, answered: bool) -> Ended {
        let mut b = self.book();
        b.calls.remove(&id);
        if answered {
            b.killers.remove(&fp);
        }
        let restarted = b.restarted.remove(&id);
        if b.hung.remove(&id) {
            Ended::Hung
        } else if restarted {
            Ended::Restarted
        } else {
            Ended::Plain
        }
    }

    /// 엔진이 ping 에 답했다 (그 ping 을 보낸 때)
    pub fn answered(&self, at: Instant) {
        self.book().last_answered = Some(at);
    }

    /// 엔진이 멈춰 다시 켠다: 답하지 않은 ping 을 보낸 때(asked) 전에 보낸 호출 가운데 탓을 정한다 (그 뒤에 보낸 호출은 멈춘 엔진이
    /// 읽지도 않았다). 마지막으로 답한 ping 뒤에 보낸 호출이 있으면 그것만(그 앞의 호출은 엔진이 ping 에 답할 때까지 읽고 넘어갔다),
    /// 없으면 멈춤 전에 보낸 호출 모두(일을 하다 멈췄을 수 있다). 후보가 하나일 때만 탓으로 표시하고 센다: 몇 분 ping 에 답하던 긴 호출이
    /// 나중에 엔진을 막으면 그사이 들어온 짧은 호출(받기 화면의 1.5초 확인·복구 사본 쓰기)이 후보가 되어, 엉뚱한 호출이 탓을 받고 진짜 원인은
    /// "프로세스 종료" 로 끝나 화면이 다시 보냈다. 그래서 asked 전에 보낸 호출은 탓이 아니어도 모두 다시 보내지 않는 문장으로 끝낸다.
    /// 후보 수를 돌려준다
    pub fn blame(&self, asked: Instant) -> usize {
        let mut b = self.book();
        let before: Vec<(u64, u64, Instant)> = b.calls.iter().filter(|(_, (_, at))| *at < asked).map(|(id, (fp, at))| (*id, *fp, *at)).collect();
        let since = b.last_answered;
        let fresh: Vec<(u64, u64, Instant)> = before.iter().copied().filter(|(_, _, at)| since.is_none_or(|s| *at > s)).collect();
        let suspects = if fresh.is_empty() { before.clone() } else { fresh };
        if let [(id, fp, _)] = suspects.as_slice() {
            b.hung.insert(*id);
            *b.killers.entry(*fp).or_insert(0) += 1;
        }
        for (id, _, _) in &before {
            b.restarted.insert(*id);
        }
        suspects.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn fingerprint_ignores_the_stream_and_reads_long_text_cheaply() {
        let a = serde_json::json!({ "path": "/가온/보고.hwpx", "__stream": "kd-1" });
        let b = serde_json::json!({ "path": "/가온/보고.hwpx", "__stream": "kd-2" });
        assert_eq!(fingerprint("doc_info", Some(&a)), fingerprint("doc_info", Some(&b)));
        assert_ne!(fingerprint("doc_info", Some(&a)), fingerprint("preview_open", Some(&a)));
        assert_ne!(fingerprint("doc_info", Some(&a)), fingerprint("doc_info", Some(&serde_json::json!({ "path": "/가온/다른.hwpx" }))));
        // 큰 글은 길이와 앞뒤로 가른다
        let big = |mid: char| serde_json::json!({ "data_b64": format!("{}{}{}", "A".repeat(5000), mid, "B".repeat(5000)) });
        assert_eq!(fingerprint("write_file", Some(&big('x'))), fingerprint("write_file", Some(&big('y'))));
        assert_ne!(fingerprint("write_file", Some(&big('x'))), fingerprint("write_file", Some(&serde_json::json!({ "data_b64": "A".repeat(10_001) }))));
    }

    #[test]
    fn blame_picks_calls_sent_after_the_last_answer() {
        let book = HangBook::default();
        // 긴 AI 호출(1) → ping 답 → 문서 읽기(2) → 답하지 않은 ping → 멈춘 뒤 보낸 목록 읽기(3)
        book.sent(1, 100);
        std::thread::sleep(Duration::from_millis(2));
        book.answered(Instant::now());
        std::thread::sleep(Duration::from_millis(2));
        book.sent(2, 200);
        std::thread::sleep(Duration::from_millis(2));
        let asked = Instant::now();
        std::thread::sleep(Duration::from_millis(2));
        book.sent(3, 300);
        assert_eq!(book.blame(asked), 1);
        assert_eq!(book.finished(1, 100, false), Ended::Restarted, "답한 ping 앞에 보낸 호출은 탓이 아니지만 다시 보내지 않는다");
        assert_eq!(book.finished(2, 200, false), Ended::Hung, "멈춤을 부른 호출");
        assert_eq!(book.finished(3, 300, false), Ended::Plain, "멈춘 뒤에 보낸 호출은 엔진이 읽지도 않았다");
        // 마지막 답 뒤에 보낸 호출이 없으면 멈춤 전에 보낸 호출 모두
        book.sent(4, 400);
        let asked = Instant::now();
        std::thread::sleep(Duration::from_millis(2));
        assert_eq!(book.blame(asked), 1);
        assert_eq!(book.finished(4, 400, false), Ended::Hung);
    }

    #[test]
    fn several_suspects_blame_none_and_none_is_resent() {
        // 오래 도는 호출(1)이 ping 에 답하다 나중에 엔진을 막고, 그사이 짧은 호출 둘(2·3)이 들어왔다: 탓을 하나로 못 정한다
        let book = HangBook::default();
        book.sent(1, 100);
        std::thread::sleep(Duration::from_millis(2));
        book.answered(Instant::now());
        std::thread::sleep(Duration::from_millis(2));
        book.sent(2, 200);
        book.sent(3, 300);
        std::thread::sleep(Duration::from_millis(2));
        assert_eq!(book.blame(Instant::now()), 2);
        for (id, fp) in [(1, 100), (2, 200), (3, 300)] {
            assert_eq!(book.finished(id, fp, false), Ended::Restarted);
            assert!(!book.blocked(fp), "탓을 정하지 못한 호출은 세지 않는다");
        }
    }

    #[test]
    fn same_request_blocked_after_two_kills_until_it_answers() {
        let book = HangBook::default();
        for id in [1, 2] {
            assert!(!book.blocked(7));
            book.sent(id, 7);
            std::thread::sleep(Duration::from_millis(2));
            book.blame(Instant::now());
            assert_eq!(book.finished(id, 7, false), Ended::Hung);
        }
        assert!(book.blocked(7));
        // 다른 요청은 막지 않는다
        assert!(!book.blocked(8));
        // 한 번이라도 끝까지 답을 받으면 풀린다 (사이에 답을 받은 요청은 잇단 멈춤이 아니다)
        book.finished(3, 7, true);
        assert!(!book.blocked(7));
    }

    /// 97차 k17: 매개변수 없는 호출(받은 공문 목록·설정 읽기)이 멈춤의 탓이 되거나 막혔을 때도 "이 문서를 처리하다…한글에서 열어 다른 이름으로
    /// 저장한 뒤 그 파일로" 라고 안내했다: 지목한 문서가 없다
    #[test]
    fn calls_without_a_document_are_not_told_about_this_document() {
        let stream_only = serde_json::json!({ "__stream": "kd-1" });
        for params in [None, Some(&serde_json::Value::Null), Some(&serde_json::json!({})), Some(&stream_only)] {
            for msg in [hung_words(params), killer_words(params)] {
                assert!(!msg.contains("이 문서") && !msg.contains("그 파일"), "{params:?}: {msg}");
                assert!(msg.contains("앱을 다시 켠 뒤"), "{msg}");
            }
            // 화면(src/lib/engine-back.ts HUNG)이 멈춤 감시의 다시 켜기로 알아보는 글
            assert!(hung_words(params).contains("문서 엔진이 멈춰 엔진을 다시 켰습니다"));
        }
        let doc = serde_json::json!({ "path": "/가온/보고.hwpx", "__stream": "kd-1" });
        assert_eq!((hung_words(Some(&doc)), killer_words(Some(&doc))), (ENGINE_HUNG, ENGINE_KILLER));
        let back = include_str!("../../../src/lib/engine-back.ts");
        assert!(back.contains("const HUNG = /문서 엔진이 멈춰 엔진을 다시 켰습니다/;"), "engine-back.ts 의 HUNG 이 바뀌었다");
    }

    #[test]
    fn hung_words_do_not_carry_the_screen_retry_marker() {
        // 화면(src/lib/rpc.ts)의 DEAD 표지가 들면 엔진을 멈추게 한 읽기 호출을 새 엔진에 다시 보낸다
        let rpc = include_str!("../../../src/lib/rpc.ts");
        let at = rpc.find("const DEAD = /").expect("rpc.ts DEAD") + "const DEAD = /".len();
        let words: Vec<String> = rpc[at..at + rpc[at..].find("/i;").unwrap()].split('|').map(|w| w.to_lowercase()).collect();
        assert!(words.len() >= 3, "{words:?}");
        for msg in [ENGINE_HUNG, ENGINE_KILLER, ENGINE_RESET_CALL, ENGINE_HUNG_PLAIN, ENGINE_KILLER_PLAIN] {
            assert!(words.iter().all(|w| !msg.to_lowercase().contains(w.as_str())), "{msg}");
            assert!(!msg.contains('—') && !msg.contains('–'));
        }
    }
}
