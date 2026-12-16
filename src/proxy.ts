import { NextResponse, type NextRequest } from "next/server";

import { SESSION_COOKIE, authEnabled, verifySession } from "@/lib/session";

// 로그인해야 통역 화면과 번역 · 음성 인식 API 를 쓸 수 있다 (외부에서 링크로 들어와 비용이 나가는 것도 막음)
export async function proxy(req: NextRequest) {
  if (!authEnabled()) return NextResponse.next(); // 환경변수가 없으면 로그인 없이 동작
  if (await verifySession(req.cookies.get(SESSION_COOKIE)?.value)) return NextResponse.next();
  if (req.nextUrl.pathname.startsWith("/api/")) return NextResponse.json({ error: "로그인이 필요합니다." }, { status: 401 });
  return NextResponse.redirect(new URL("/login", req.url));
}

export const config = {
  // 로그인 화면 · 로그인 API · 앱 설치 파일 · 이미지는 그대로 통과
  matcher: ["/((?!login|api/login|_next/|icons/|manifest.webmanifest|sw.js|weare-logo.png|favicon.ico).*)"],
};
