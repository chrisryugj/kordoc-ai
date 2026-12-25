import { cpus, loadavg } from 'node:os';

/** f 가 쓴 CPU 시간(ms). 걸린 시간으로 보면 다른 작업이 도는 PC 에서 상한을 넘어 실패한다.
 *  시험 파일마다 프로세스가 따로라 이 시험이 쓴 몫만 나온다 */
export function cpuMs(f: () => unknown): number {
  const from = process.cpuUsage();
  f();
  const { user, system } = process.cpuUsage(from);
  return (user + system) / 1000;
}

/** 걸린 시간의 상한 ms 를 지금 기계의 빠르기에 맞춘다. 몇 배로 느려지는 결함은 개발 PC 에서 적은 값 그대로 잡고(다른 작업이 많이 돌면 그만큼 늘린다),
 *  CI 에서는 4배로 보아 멈춤만 잡는다: GitHub 실행기는 때마다 빠르기가 달라 적은 값으로 보면 고친 것 없이 실패한다 */
export function budget(ms: number): number {
  return ms * (process.env.CI ? 4 : Math.min(4, Math.max(1, loadavg()[0] / cpus().length)));
}
