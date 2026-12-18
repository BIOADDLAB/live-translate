// 휴대폰 · 태블릿 (아이패드는 데스크톱 UA 로 보이므로 터치 여부로 판별)
export type Device = { mobile: boolean; android: boolean; inApp: "kakao" | "other" | null };
export const DESKTOP: Device = { mobile: false, android: false, inApp: null };
let deviceCache: Device | null = null;
export function getDevice(): Device {
  if (typeof navigator === "undefined") return DESKTOP;
  if (deviceCache) return deviceCache;
  const ua = navigator.userAgent;
  const android = /Android/i.test(ua);
  const mobile = android || /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  // 카카오톡 · 인스타그램 · 네이버 앱 등 앱 안 브라우저는 마이크가 막혀 있는 경우가 많다
  const inApp = /KAKAOTALK/i.test(ua) ? "kakao" : /Instagram|FBAN|FBAV|NAVER\(inapp|Line\/|DaumApps|everytimeApp|; wv\)/i.test(ua) ? "other" : null;
  deviceCache = { mobile, android, inApp };
  return deviceCache;
}

/** 마이크 녹음 + WebSocket 을 쓸 수 있는 브라우저인지 */
export function isSupported() {
  if (typeof window === "undefined") return true;
  return Boolean(typeof navigator.mediaDevices?.getUserMedia === "function" && typeof AudioWorkletNode !== "undefined" && typeof WebSocket !== "undefined");
}

export const noopSubscribe = () => () => {};
