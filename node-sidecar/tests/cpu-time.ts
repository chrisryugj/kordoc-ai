/** f 가 쓴 CPU 시간(ms). 걸린 시간으로 보면 다른 작업이 도는 PC 에서 상한을 넘어 실패한다.
 *  시험 파일마다 프로세스가 따로라 이 시험이 쓴 몫만 나온다 */
export function cpuMs(f: () => unknown): number {
  const from = process.cpuUsage();
  f();
  const { user, system } = process.cpuUsage(from);
  return (user + system) / 1000;
}
