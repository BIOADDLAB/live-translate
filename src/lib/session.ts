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

/** 로그인 기능이 켜져 있는지 (Vercel 환경변수에 아이디 · 비밀번호 · 비밀값이 모두 있을 때) */
export function authEnabled() {
  return Boolean(process.env.LOGIN_ID && process.env.LOGIN_PASSWORD && process.env.AUTH_SECRET);
}

async function hmac(data: string) {
  const key = await crypto.subtle.importKey("raw", enc.encode(process.env.AUTH_SECRET ?? ""), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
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
