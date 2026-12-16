"use client";

import Image from "next/image";
import { useState, useSyncExternalStore } from "react";

import ClaudeTranslator, { DESKTOP, getDevice, getRecognition, noopSubscribe } from "./ClaudeTranslator";
import { OUTPUT_LANGUAGES, type OutputLanguage } from "@/lib/languages";

const MODES = [
  { id: "live", label: "실시간 동시통역", desc: "말하는 중에 구절마다 바로 번역하고 읽어 줍니다" },
  { id: "sentence", label: "문장 번역", desc: "문장이 끝날 때마다 번역합니다" },
] as const;

/** 두 사람이 마주 보고 쓰는 대화형 통역 — 왼쪽은 A 언어로 말하는 사람, 오른쪽은 B 언어로 말하는 사람 */
export default function Shell() {
  const [mode, setMode] = useState<(typeof MODES)[number]["id"]>("live");
  const [left, setLeft] = useState<OutputLanguage>("zh");
  const [right, setRight] = useState<OutputLanguage>("ko");
  const [activeId, setActiveId] = useState<string | null>(null);
  const device = useSyncExternalStore(noopSubscribe, getDevice, () => DESKTOP);
  const supported = useSyncExternalStore(noopSubscribe, () => getRecognition() !== null, () => true);
  const busy = activeId !== null;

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
          <div role="tablist" aria-label="번역 방식" className="flex rounded-full bg-cream p-1">
            {MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                role="tab"
                aria-selected={mode === m.id}
                disabled={busy}
                title={m.desc}
                onClick={() => setMode(m.id)}
                className={`rounded-full px-4 py-2 text-sm transition-colors disabled:cursor-not-allowed ${mode === m.id ? "bg-surface font-semibold text-ink shadow-[0_1px_4px_rgba(55,44,38,0.08)]" : "text-muted"}`}
              >
                {m.label}
              </button>
            ))}
          </div>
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
        </div>
      </header>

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
          이 브라우저는 음성 인식을 지원하지 않습니다. 안드로이드는 Chrome, 아이폰은 Safari, PC는 Chrome · Edge에서 열어 주세요.
        </p>
      )}

      {/* 왼쪽: left 언어로 말함 → right 언어로 번역 / 오른쪽: 반대. key 로 방식 · 언어를 바꾸면 새로 시작 */}
      <div className="grid flex-1 gap-5 lg:min-h-0 lg:grid-cols-2">
        <ClaudeTranslator key={`a-${mode}-${left}-${right}`} id="a" live={mode === "live"} source={left} target={right} activeId={activeId} onActive={setActiveId} />
        <ClaudeTranslator key={`b-${mode}-${left}-${right}`} id="b" live={mode === "live"} source={right} target={left} activeId={activeId} onActive={setActiveId} />
      </div>
      <p className="text-center text-xs text-muted">마이크는 한쪽씩 사용합니다. 한쪽에서 「말하기」를 누르면 다른 쪽은 자동으로 멈춥니다.</p>
    </div>
  );
}
