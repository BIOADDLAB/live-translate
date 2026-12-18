// 로그인 세션: 서명한 쿠키 하나로 확인한다 (DB 없이). 프록시 · API 어디서나 쓰도록 Web Crypto 만 사용.
export const SESSION_COOKIE = "weare_session";
export const SESSION_DAYS = 90; // 태블릿에 켜 두고 쓰므로 길게

const enc = new TextEncoder();
const b64url = (buf: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(buf instanceof Uint8Array ? buf : new Uint8Array(buf))))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

/**
 * 기본 계정 (병원 공용) — 저장소가 공개라 비밀번호는 그대로 두지 않고 PBKDF2 해시만 둔다.
 * Vercel 환경변수 LOGIN_ID · LOGIN_PASSWORD 가 있으면 그 계정도 함께 쓸 수 있다.
 */
const DEFAULT_ID = "weareclinic";
const DEFAULT_PW = { salt: "5ODYhb_37NY4vFZzMaNcog", hash: "A2v3tu33wespYs0caENponqxU2bSHEL7vHE1FioMEUQ", iter: 210000 };

/** 로그인은 항상 켜져 있다 (기본 계정이 있으므로) */
export function authEnabled() {
  return true;
}

/** 쿠키 서명 키: AUTH_SECRET, 없으면 서버에만 있는 API 키에서 만든다 (저장소에 비밀값을 두지 않음) */
const signingSecret = () => process.env.AUTH_SECRET || `session:${process.env.ANTHROPIC_API_KEY ?? ""}:${process.env.SONIOX_API_KEY ?? ""}`;

async function pbkdf2(password: string, salt: string, iter: number) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: fromB64url(salt), iterations: iter }, key, 256);
  return b64url(bits);
}

/** 아이디 · 비밀번호 확인 (기본 계정 또는 환경변수 계정) */
export async function checkLogin(id: string, password: string) {
  const env = process.env.LOGIN_ID && process.env.LOGIN_PASSWORD ? safeEqual(id, process.env.LOGIN_ID) && safeEqual(password, process.env.LOGIN_PASSWORD) : false;
  const builtIn = safeEqual(id, DEFAULT_ID) && safeEqual(await pbkdf2(password, DEFAULT_PW.salt, DEFAULT_PW.iter), DEFAULT_PW.hash);
  return env || builtIn;
}

async function hmac(data: string) {
  const key = await crypto.subtle.importKey("raw", enc.encode(signingSecret()), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}

export async function createSession(user: string) {
  const payload = b64url(enc.encode(JSON.stringify({ u: user, exp: Date.now() + SESSION_DAYS * 864e5 })));
  return `${payload}.${await hmac(payload)}`;
}

export async function verifySession(token: string | undefined) {
  if (!token) return false;
  const [payload, sig] = token.split(".");
  if (!payload || !sig || (await hmac(payload)) !== sig) return false;
  try {
    const { exp } = JSON.parse(new TextDecoder().decode(fromB64url(payload))) as { exp: number };
    return Date.now() < exp;
  } catch {
    return false;
  }
}

/** 글자 하나씩 비교 시간을 같게 (비밀번호 비교) */
export function safeEqual(a: string, b: string) {
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}
