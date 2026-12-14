//! Windows 뒤 실행이 앞 실행에 인자를 넘길 때 기다리는 순서 (운영체제 호출은 windows_startup 이 넣는다. 이 순서만 맥에서도 시험한다).
//!
//! single-instance 플러그인(2.5.5)은 앞 실행 창에 WM_COPYDATA 를 10초(FORWARD_TIMEOUT_MS) 한 번만 보내고, 앞 실행의 주 스레드가
//! 그보다 오래 바쁘면 경고 한 줄만 남기고 끝난다: 우클릭·파일 열기로 넘긴 문서 경로·kordoc:// 주소가 말없이 버려졌다.
//! 플러그인보다 먼저 같은 창에 보내되, 앞 실행이 살아 있는 동안은 받을 때까지 다시 보낸다.
//! 앞 실행이 끝나면(뮤텍스 없음) 이 실행이 처음 실행으로 켜져 제 인자를 연다

use std::time::{Duration, Instant};

/// 한 번 보낼 때 기다리는 시간 (플러그인과 같다)
pub const SEND_TIMEOUT_MS: u32 = 10_000;
/// 앞 실행이 끝내 받지 않을 때 포기하는 상한 (멈춘 앞 실행에 뒤 실행이 끝없이 매달리지 않게)
pub const GIVE_UP: Duration = Duration::from_secs(600);
/// 앞 실행 창을 아직 못 찾았을 때(막 켜는 중) 다시 볼 간격
pub const POLL: Duration = Duration::from_millis(100);

/// 앞 실행에 보내는 글 (dwData, 바이트). parts: 작업 폴더와 인자들.
/// 앞 실행이 옛 판일 수 있다(알림 영역에 남은 2.3.3 옆에 다른 폴더로 깐 새 판): 그 플러그인(2.4.0)은 1542('|' 로 잇고 끝에 NUL)만 알고
/// 2.5.5 의 1543(NUL 로 잇기)은 버리면서 받았다고 답해, 창도 문서도 열리지 않았다. 2.5.5 도 1542 를 받으므로 그 꼴로 보낸다.
/// Windows 파일 이름에는 '|' 가 올 수 없다: '|' 가 든 주소만 1543 으로 (1542 로는 잘린다)
pub fn payload(parts: &[String]) -> (usize, Vec<u8>) {
    if parts.iter().any(|p| p.contains('|')) {
        return (1543, parts.join("\0").into_bytes());
    }
    (1542, (parts.join("|") + "\0").into_bytes())
}

#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    /// 앞 실행이 받았다: 이 실행은 끝낸다
    Sent,
    /// 앞 실행이 없다(처음부터 없거나 기다리는 사이 끝남): 이 실행이 켜진다
    NoInstance,
    /// 상한까지 받지 않았거나 받을 수 없는 앞 실행이다: 플러그인 길로 넘긴다
    GaveUp,
}

/// 앞 실행 창에 한 번 보낸 결과
#[derive(Debug, PartialEq, Eq)]
pub enum Reply {
    /// 받았다
    Taken,
    /// 이번에는 못 받았다(바쁨 등): 다시 보낸다
    NotYet,
    /// Windows 가 보내기를 막았다: 다시 보내도 같다
    Refused,
}

/// SendMessageTimeoutW 의 결과와 그 오류 번호 → Reply. 관리자 권한으로 켠 앱의 창에는 일반 권한 실행이 보낼 수 없고(UIPI)
/// 기다리지 않고 바로 5(접근 거부)로 실패한다
pub fn reply(result: isize, error: u32) -> Reply {
    match (result, error) {
        (0, 5) => Reply::Refused,
        (0, _) => Reply::NotYet,
        _ => Reply::Taken,
    }
}

/// alive: 앞 실행의 뮤텍스가 있는가, find: 앞 실행의 받는 창(준 창의 다음 것), send: 그 창에 보내기, wait: 쉬기
pub fn run<W: Copy>(
    give_up: Duration,
    mut alive: impl FnMut() -> bool,
    mut find: impl FnMut(Option<W>) -> Option<W>,
    mut send: impl FnMut(W) -> Reply,
    mut wait: impl FnMut(Duration),
    now: impl Fn() -> Instant,
) -> Outcome {
    let start = now();
    let mut tries = 0u32;
    let mut refused = None;
    loop {
        if !alive() {
            return Outcome::NoInstance;
        }
        match find(refused) {
            Some(w) => {
                let began = now();
                match send(w) {
                    Reply::Taken => return Outcome::Sent,
                    // 관리자 권한으로 켠 앱이다: 그 옆에 따로 켜져 있는 앱의 창이 있으면 거기로 보낸다
                    Reply::Refused => {
                        refused = Some(w);
                        continue;
                    }
                    Reply::NotYet => {}
                }
                tries += 1;
                // 앞 실행의 주 스레드가 바쁘다: 받을 때까지 다시. 보내기가 10초를 기다렸으면 따로 쉬지 않고, 바로 실패했으면 쉰다
                // (쉬지 않으면 상한 10분 동안 CPU 한 코어를 다 쓴다)
                if now().duration_since(began) < POLL {
                    wait(POLL);
                } else {
                    eprintln!("KorDoc AI: 앞 실행이 {}초 안에 받지 않아 다시 보냅니다 ({tries}번째)", SEND_TIMEOUT_MS / 1000);
                }
            }
            // 보낼 수 있는 창이 없다: 이 실행이 따로 켜진다 (플러그인도 관리자 권한 앱의 뮤텍스를 쥘 수 없어 처음 실행으로 본다)
            None if refused.is_some() => return Outcome::GaveUp,
            None => wait(POLL),
        }
        if now().duration_since(start) >= give_up {
            return Outcome::GaveUp;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    /// 앞 실행이 받은 글 → 작업 폴더와 인자들. 플러그인 2.4.0(앱 2.3.3)은 1542 만 알고 나머지는 버리면서 받았다고 답한다.
    /// 2.5.5 는 1543(NUL 로 이은 것)도 안다
    fn received(knows_nul: bool, (kind, bytes): &(usize, Vec<u8>)) -> Option<Vec<String>> {
        let split = |b: &[u8], by: char| String::from_utf8_lossy(b).split(by).map(String::from).collect();
        match kind {
            1542 => Some(split(bytes.split(|b| *b == 0).next().unwrap(), '|')),
            1543 if knows_nul => Some(split(bytes, '\0')),
            _ => None,
        }
    }

    #[test]
    fn an_older_running_app_gets_the_document_too() {
        // 65차 rust-shell-3: 알림 영역에 2.3.3 이 켜져 있으면 새 판은 그 앱이 모르는 번호로 보내고 "받았다"는 답에 끝나, 창도 문서도 열리지 않았다
        let to = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        for parts in [
            to(&["C:\\Windows\\system32", "C:\\Program Files\\KorDoc AI\\kordoc-ai.exe", "D:\\가온시\\보고 초안.hwpx"]),
            to(&["C:\\", "kordoc-ai.exe", "--shell", "convert", "\\\\공유\\문서\\가 나.hwp"]),
            to(&["C:\\", "kordoc-ai.exe", "kordoc://convert?path=C%3A%5Ca%7Cb.hwp"]),
            to(&["C:\\", "kordoc-ai.exe"]),
            to(&["C:\\", "kordoc-ai.exe", ""]),
        ] {
            let data = payload(&parts);
            assert_eq!(received(false, &data).as_ref(), Some(&parts), "2.3.3");
            assert_eq!(received(true, &data).as_ref(), Some(&parts), "지금 판");
            // 옛 앱은 NUL 이 나올 때까지 읽는다: 끝에 없으면 남의 메모리까지 읽는다
            assert_eq!(data.1.last(), Some(&0));
        }
        // '|' 가 든 주소는 옛 꼴로 보내면 잘린다: 지금 판끼리는 온전히
        let bar = to(&["C:\\", "kordoc-ai.exe", "kordoc://convert?path=a|b.hwp"]);
        assert_eq!(received(true, &payload(&bar)), Some(bar));
    }

    // 시계는 가짜(clock): 보내기 한 번에 10초, 쉬기는 준 만큼 지난다

    #[test]
    fn keeps_sending_while_the_first_instance_is_busy() {
        // 앞 실행이 25초 바쁘다: 플러그인은 10초에 포기했다. 세 번째 보내기에 받는다
        let t0 = Instant::now();
        let clock = Cell::new(Duration::ZERO);
        let sends = Cell::new(0);
        let out = run(
            GIVE_UP,
            || true,
            |_| Some(1u8),
            |_| {
                sends.set(sends.get() + 1);
                let busy = clock.get() < Duration::from_secs(25);
                clock.set(clock.get() + if busy { Duration::from_secs(10) } else { Duration::from_millis(5) });
                if busy { Reply::NotYet } else { Reply::Taken }
            },
            |d| clock.set(clock.get() + d),
            || t0 + clock.get(),
        );
        assert_eq!(out, Outcome::Sent);
        assert_eq!(sends.get(), 4);
    }

    #[test]
    fn waits_for_the_window_of_a_starting_instance() {
        let t0 = Instant::now();
        let clock = Cell::new(Duration::ZERO);
        let out = run(GIVE_UP, || true, |_| (clock.get() >= Duration::from_secs(3)).then_some(7u8), |w| if w == 7 { Reply::Taken } else { Reply::NotYet }, |d| clock.set(clock.get() + d), || t0 + clock.get());
        assert_eq!(out, Outcome::Sent);
    }

    #[test]
    fn starts_itself_when_the_first_instance_goes_away() {
        // 앞 실행이 바쁘다가 끝났다(사용자가 끔): 이 실행이 켜져 제 인자를 연다
        let t0 = Instant::now();
        let clock = Cell::new(Duration::ZERO);
        let out = run(
            GIVE_UP,
            || clock.get() < Duration::from_secs(30),
            |_| Some(1u8),
            |_| { clock.set(clock.get() + Duration::from_secs(10)); Reply::NotYet },
            |d| clock.set(clock.get() + d),
            || t0 + clock.get(),
        );
        assert_eq!(out, Outcome::NoInstance);
        assert_eq!(run(GIVE_UP, || false, |_| Some(1u8), |_| Reply::Taken, |_| {}, Instant::now), Outcome::NoInstance);
    }

    #[test]
    fn gives_up_after_the_limit() {
        let t0 = Instant::now();
        let clock = Cell::new(Duration::ZERO);
        let out = run(GIVE_UP, || true, |_| Some(1u8), |_| { clock.set(clock.get() + Duration::from_secs(10)); Reply::NotYet }, |_| {}, || t0 + clock.get());
        assert_eq!(out, Outcome::GaveUp);
        assert!(clock.get() >= GIVE_UP && clock.get() < GIVE_UP + Duration::from_secs(11));
    }

    #[test]
    fn a_send_that_fails_at_once_does_not_spin() {
        // 65차 rust-shell-4: 보내기가 10초를 기다리지 않고 바로 실패하면 쉬지 않고 다시 보내 10분 동안 CPU 한 코어를 다 썼다(5초에 81만 번)
        let t0 = Instant::now();
        let clock = Cell::new(Duration::ZERO);
        let sends = Cell::new(0);
        let out = run(
            Duration::from_secs(5),
            || true,
            |_| Some(1u8),
            |_| { sends.set(sends.get() + 1); clock.set(clock.get() + Duration::from_micros(6)); Reply::NotYet },
            |d| clock.set(clock.get() + d),
            || t0 + clock.get(),
        );
        assert_eq!(out, Outcome::GaveUp);
        assert!(sends.get() <= 51, "5초 동안 {}번 보냈다", sends.get());
    }

    #[test]
    fn an_elevated_first_instance_is_left_alone_at_once() {
        // 보내기를 막는 앞 실행(관리자 권한): 한 번 보내 보고 곧바로 플러그인 길로 (이 실행이 따로 켜져 문서를 연다)
        let sends = Cell::new(0);
        let out = run(GIVE_UP, || true, |after| after.is_none().then_some(1u8), |_| { sends.set(sends.get() + 1); reply(0, 5) }, |_| panic!("쉬지 않는다"), Instant::now);
        assert_eq!((out, sends.get()), (Outcome::GaveUp, 1));
        // 그 뒤의 실행: 관리자 권한 앱(1)의 창이 먼저 찾아져도, 따로 켜져 있는 앱(2)이 바쁘다가 받으면 거기로 넘긴다.
        // 첫 창만 보면 탐색기에서 고른 파일마다 앱이 하나씩 더 켜진다
        let sent = std::cell::RefCell::new(Vec::new());
        let next = |after: Option<u8>| match after { None => Some(1), Some(1) => Some(2), _ => None };
        let send = |w: u8| { sent.borrow_mut().push(w); if w == 1 { reply(0, 5) } else { reply((sent.borrow().len() > 2) as isize, 1460) } };
        assert_eq!(run(GIVE_UP, || true, next, send, |_| {}, Instant::now), Outcome::Sent);
        assert_eq!(*sent.borrow(), [1, 2, 2]);
        // 시간 초과(1460, 옛 Windows 는 0)·그 밖의 실패는 다시 보낸다
        assert_eq!([reply(0, 1460), reply(0, 0), reply(0, 1400)], [Reply::NotYet, Reply::NotYet, Reply::NotYet]);
        // 받았으면 남아 있던 오류 번호는 보지 않는다
        assert_eq!(reply(1, 5), Reply::Taken);
    }
}
