/** 정책 파일(policy.json) 읽기: 같은 묶음 안에 두 번 적은 이름을 잃지 않는 JSON 읽기.
 *  JSON.parse 는 뒤의 것만 남긴다. 담당자가 "ai": { … } 를 한 번 더 붙여 넣으면 앞에 적은 AI 고정이 알림 없이 사라졌다(65차) */

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

export interface PolicyJson {
  value: unknown;
  /** 두 번 넘게 적은 자리 ("locked.ai" 꼴). 묶음끼리는 합쳤다 */
  repeats: string[];
  /** 그 가운데(합친 묶음 안 포함) 값이 서로 달라 뒤의 값을 쓴 자리 */
  clashes: string[];
}

/** text 는 JSON.parse 를 지난 글이어야 한다 (문법 검사는 하지 않는다) */
export function parsePolicyJson(text: string): PolicyJson {
  const repeats = new Set<string>();
  const clashes = new Set<string>();
  // 쉼표·쌍점·빈칸은 건너뛴다: 문법이 맞는 글이라 괄호·글자·값의 차례만으로 읽힌다
  const tokens = text.match(/"(?:[^"\\]|\\.)*"|[{}[\]]|[^\s,:{}[\]"]+/g) ?? [];
  let at = 0;

  const join = (a: unknown, b: unknown, path: string): unknown => {
    if (isObj(a) && isObj(b)) {
      for (const [k, v] of Object.entries(b)) a[k] = Object.hasOwn(a, k) ? join(a[k], v, `${path}.${k}`) : v;
      return a;
    }
    if (JSON.stringify(a) !== JSON.stringify(b)) clashes.add(path);
    return b;
  };
  const read = (path: string): unknown => {
    const t = tokens[at++];
    if (t === '[') {
      const list: unknown[] = [];
      while (tokens[at] !== ']') list.push(read(`${path}[]`));
      at++;
      return list;
    }
    if (t !== '{') return JSON.parse(t);
    // 원형 없는 객체: "__proto__" 도 보통 이름으로 남아 뒤의 검사(FORBIDDEN_KEYS)가 버린다
    const o = Object.create(null) as Obj;
    while (tokens[at] !== '}') {
      const k = JSON.parse(tokens[at++]) as string;
      const p = path ? `${path}.${k}` : k;
      const v = read(p);
      if (Object.hasOwn(o, k)) { repeats.add(p); o[k] = join(o[k], v, p); } else o[k] = v;
    }
    at++;
    return o;
  };
  const value = read('');
  return { value, repeats: [...repeats], clashes: [...clashes] };
}
