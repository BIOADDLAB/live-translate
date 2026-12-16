"use client";

import Image from "next/image";
import { useState } from "react";

export default function LoginPage() {
  const [id, setId] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const res = await fetch("/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, password }) });
    if (res.ok) {
      location.replace("/");
      return;
    }
    const d = (await res.json().catch(() => ({}))) as { error?: string };
    setError(d.error || "로그인하지 못했습니다.");
    setBusy(false);
  }

  const input = "h-13 w-full rounded-2xl border border-line bg-surface px-5 text-[16px] text-ink outline-none focus:border-accent";
  return (
    <main className="flex min-h-dvh items-center justify-center bg-bg px-5">
      <form onSubmit={submit} className="flex w-full max-w-sm flex-col items-center gap-4 rounded-[28px] border border-line bg-surface px-7 py-10">
        <Image src="/weare-logo.png" alt="위아르여성의원 WEARÉ" width={240} height={58} priority className="h-10 w-auto" />
        <p className="font-display mb-4 text-[12px] tracking-[0.42em] text-accent">LIVE INTERPRETER</p>
        <label htmlFor="login-id" className="sr-only">
          아이디
        </label>
        <input id="login-id" value={id} onChange={(e) => setId(e.target.value)} placeholder="아이디" autoComplete="username" autoCapitalize="none" className={input} required />
        <label htmlFor="login-pw" className="sr-only">
          비밀번호
        </label>
        <input id="login-pw" type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="비밀번호" autoComplete="current-password" className={input} required />
        {error && <p role="alert" className="w-full text-sm text-[#a3442e]">{error}</p>}
        <button type="submit" disabled={busy} className="mt-2 h-13 w-full rounded-full bg-accent text-[16px] font-semibold text-white transition-colors hover:bg-accent-deep disabled:opacity-50">
          {busy ? "확인 중…" : "로그인"}
        </button>
      </form>
    </main>
  );
}
