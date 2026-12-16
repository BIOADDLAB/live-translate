"use client";

import Image from "next/image";
import { useEffect, useState, useSyncExternalStore } from "react";

import ClaudeTranslator, { DESKTOP, getDevice, isSupported, noopSubscribe } from "./ClaudeTranslator";
import { OUTPUT_LANGUAGES, type OutputLanguage } from "@/lib/languages";

/** 두 사람이 마주 보고 쓰는 대화형 통역 — 왼쪽은 A 언어로 말하는 사람, 오른쪽은 B 언어로 말하는 사람 */
export default function Shell({ showLogout = false }: { showLogout?: boolean }) {
  const [left, setLeft] = useState<OutputLanguage>("zh");
  const [right, setRight] = useState<OutputLanguage>("ko");
  const [activeId, setActiveId] = useState<string | null>(null);
  const device = useSyncExternalStore(noopSubscribe, getDevice, () => DESKTOP);
  const supported = useSyncExternalStore(noopSubscribe, isSupported, () => true);
  const busy = activeId !== null;

  // 「앱으로 설치」 버튼: 크롬이 설치 가능하다고 알려 주면(beforeinstallprompt) 버튼을 보여 준다
  type InstallPrompt = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
  const [installEvt, setInstallEvt] = useState<InstallPrompt | null>(null);
  useEffect(() => {
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setInstallEvt(e as InstallPrompt);
    };
    const onInstalled = () => setInstallEvt(null);
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  const select = "h-11 rounded-full border border-line bg-surface px-4 text-[15px] text-ink disabled:opacity-50";

  return (
    <div className="mx-auto flex w-full max-w-[1480px] flex-1 flex-col gap-5 px-4 py-6 sm:px-8 sm:py-8 lg:h-dvh">
      <header className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
        <div className="flex items-center gap-5">
          {/* 위아르여성의원 로고 */}
          <Image src="/weare-logo.png" alt="위아르여성의원 WEARÉ" width={240} height={58} priority className="h-9 w-auto sm:h-11" />
          <span className="h-10 w-px bg-line-strong" aria-hidden />
          <div>
            <p className="font-display text-[11px] tracking-[0.3em] whitespace-nowrap text-accent sm:text-[12px] sm:tracking-[0.42em]">LIVE INTERPRETER</p>
            <h1 className="text-[20px] font-light tracking-[-0.02em] sm:text-[24px]">실시간 음성 통역</h1>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="sr-only" htmlFor="lang-left">
            왼쪽 언어
          </label>
          <select id="lang-left" value={left} disabled={busy} onChange={(e) => setLeft(e.target.value as OutputLanguage)} className={select}>
            {OUTPUT_LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setLeft(right);
              setRight(left);
            }}
            className="grid size-11 place-items-center rounded-full border border-line bg-surface text-accent disabled:opacity-40"
            aria-label="양쪽 언어 바꾸기"
          >
            ⇄
          </button>
          <label className="sr-only" htmlFor="lang-right">
            오른쪽 언어
          </label>
          <select id="lang-right" value={right} disabled={busy} onChange={(e) => setRight(e.target.value as OutputLanguage)} className={select}>
            {OUTPUT_LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.label}
              </option>
            ))}
          </select>
          {/* 로그인 기능이 켜져 있을 때만 (Vercel 환경변수 LOGIN_ID · LOGIN_PASSWORD · AUTH_SECRET) */}
          {showLogout && (
            <button
              type="button"
              onClick={async () => {
                await fetch("/api/login", { method: "DELETE" });
                location.replace("/login");
              }}
              className="h-11 rounded-full px-3 text-sm text-muted hover:text-ink"
            >
              로그아웃
            </button>
          )}
        </div>
      </header>

      {installEvt && !device.inApp && (
        <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-cream px-5 py-3 text-sm text-ink">
          <p className="flex-1">이 화면을 태블릿에 앱으로 설치하면 주소창 없이 전체 화면으로 쓸 수 있습니다.</p>
          <button
            type="button"
            onClick={async () => {
              await installEvt.prompt();
              await installEvt.userChoice.catch(() => null);
              setInstallEvt(null);
            }}
            className="rounded-full bg-accent px-5 py-2.5 font-semibold text-white"
          >
            앱으로 설치
          </button>
        </div>
      )}
      {device.inApp && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-2xl bg-cream px-5 py-4 text-sm text-ink">
          <p className="flex-1">앱 안의 브라우저에서는 마이크가 잘 동작하지 않습니다. 기본 브라우저(Chrome · Safari)에서 열어 주세요.</p>
          {device.inApp === "kakao" ? (
            <a href={`kakaotalk://web/openExternal?url=${encodeURIComponent(typeof location === "undefined" ? "" : location.href)}`} className="rounded-full bg-accent px-5 py-2.5 font-semibold text-white">
              기본 브라우저로 열기
            </a>
          ) : (
            <p className="text-muted">오른쪽 위 메뉴(⋯) → 「다른 브라우저로 열기」</p>
          )}
        </div>
      )}
      {!supported && !device.inApp && (
        <p role="alert" className="rounded-2xl bg-cream px-5 py-4 text-sm text-ink">
          이 브라우저에서는 마이크를 쓸 수 없습니다. 최신 Chrome · Safari · Edge에서 열어 주세요.
        </p>
      )}

      {/* 왼쪽: left 언어로 말함 → right 언어로 번역 / 오른쪽: 반대. key 로 언어를 바꾸면 새로 시작 */}
      <div className="grid flex-1 gap-5 lg:min-h-0 lg:grid-cols-2">
        <ClaudeTranslator key={`a-${left}-${right}`} id="a" source={left} target={right} activeId={activeId} onActive={setActiveId} />
        <ClaudeTranslator key={`b-${left}-${right}`} id="b" source={right} target={left} activeId={activeId} onActive={setActiveId} />
      </div>
      <p className="text-center text-xs text-muted">문장이 끝날 때마다 자동으로 번역됩니다. 마이크는 한쪽씩 사용합니다.</p>
    </div>
  );
}
