//! Windows 뒤 실행이 앞 실행에 인자를 넘길 때 기다리는 순서 (운영체제 호출은 windows_startup 이 넣는다. 이 순서만 맥에서도 시험한다).
//!
//! single-instance 플러그인(2.5.5)은 앞 실행 창에 WM_COPYDATA 를 10초(FORWARD_TIMEOUT_MS) 한 번만 보내고, 앞 실행의 주 스레드가
//! 그보다 오래 바쁘면 경고 한 줄만 남기고 끝난다: 우클릭·파일 열기로 넘긴 문서 경로·kordoc:// 주소가 말없이 버려졌다.
//! 플러그인보다 먼저 같은 창·같은 꼴로 보내되, 앞 실행이 살아 있는 동안은 받을 때까지 다시 보낸다.
//! 앞 실행이 끝나면(뮤텍스 없음) 이 실행이 처음 실행으로 켜져 제 인자를 연다

use std::time::{Duration, Instant};

/// 한 번 보낼 때 기다리는 시간 (플러그인과 같다)
pub const SEND_TIMEOUT_MS: u32 = 10_000;
/// 앞 실행이 끝내 받지 않을 때 포기하는 상한 (멈춘 앞 실행에 뒤 실행이 끝없이 매달리지 않게)
pub const GIVE_UP: Duration = Duration::from_secs(600);
/// 앞 실행 창을 아직 못 찾았을 때(막 켜는 중) 다시 볼 간격
pub const POLL: Duration = Duration::from_millis(100);

#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    /// 앞 실행이 받았다: 이 실행은 끝낸다
    Sent,
    /// 앞 실행이 없다(처음부터 없거나 기다리는 사이 끝남): 이 실행이 켜진다
    NoInstance,
    /// 상한까지 받지 않았다: 플러그인 길로 넘긴다
    GaveUp,
}

/// alive: 앞 실행의 뮤텍스가 있는가, find: 앞 실행의 받는 창, send: 그 창에 보내기(받았으면 true), wait: 쉬기
pub fn run<W: Copy>(
    give_up: Duration,
    mut alive: impl FnMut() -> bool,
    mut find: impl FnMut() -> Option<W>,
    mut send: impl FnMut(W) -> bool,
    mut wait: impl FnMut(Duration),
    now: impl Fn() -> Instant,
) -> Outcome {
    let start = now();
    let mut tries = 0u32;
    loop {
        if !alive() {
            return Outcome::NoInstance;
        }
        match find() {
            Some(w) => {
                if send(w) {
                    return Outcome::Sent;
                }
                tries += 1;
                // 앞 실행의 주 스레드가 바쁘다: 받을 때까지 다시 (보내기마다 10초를 기다리므로 따로 쉬지 않는다)
                eprintln!("KorDoc AI: 앞 실행이 {}초 안에 받지 않아 다시 보냅니다 ({tries}번째)", SEND_TIMEOUT_MS / 1000);
            }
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
            || Some(1u8),
            |_| {
                sends.set(sends.get() + 1);
                let busy = clock.get() < Duration::from_secs(25);
                clock.set(clock.get() + if busy { Duration::from_secs(10) } else { Duration::from_millis(5) });
                !busy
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
        let out = run(GIVE_UP, || true, || (clock.get() >= Duration::from_secs(3)).then_some(7u8), |w| w == 7, |d| clock.set(clock.get() + d), || t0 + clock.get());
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
            || Some(1u8),
            |_| { clock.set(clock.get() + Duration::from_secs(10)); false },
            |d| clock.set(clock.get() + d),
            || t0 + clock.get(),
        );
        assert_eq!(out, Outcome::NoInstance);
        assert_eq!(run(GIVE_UP, || false, || Some(1u8), |_| true, |_| {}, Instant::now), Outcome::NoInstance);
    }

    #[test]
    fn gives_up_after_the_limit() {
        let t0 = Instant::now();
        let clock = Cell::new(Duration::ZERO);
        let out = run(GIVE_UP, || true, || Some(1u8), |_| { clock.set(clock.get() + Duration::from_secs(10)); false }, |_| {}, || t0 + clock.get());
        assert_eq!(out, Outcome::GaveUp);
        assert!(clock.get() >= GIVE_UP && clock.get() < GIVE_UP + Duration::from_secs(11));
    }
}
