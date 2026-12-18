import { NextResponse } from "next/server";

import { SESSION_COOKIE, SESSION_DAYS, checkLogin, createSession } from "@/lib/session";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const { id, password } = (await req.json().catch(() => ({}))) as { id?: string; password?: string };
  const ok = typeof id === "string" && typeof password === "string" && (await checkLogin(id.trim(), password));
  if (!ok) {
    await new Promise((r) => setTimeout(r, 600)); // 무작위 대입을 늦춘다
    return NextResponse.json({ error: "아이디 또는 비밀번호가 맞지 않습니다." }, { status: 401 });
  }
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, await createSession(id.trim()), { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: SESSION_DAYS * 86400 });
  return res;
}

/** 로그아웃 */
export async function DELETE() {
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, "", { path: "/", maxAge: 0 });
  return res;
}
