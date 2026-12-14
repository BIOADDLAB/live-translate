"use client";

import { useState } from "react";

import ClaudeTranslator from "./ClaudeTranslator";
import LiveTranslator from "./LiveTranslator";

const MODES = [
  { id: "claude", label: "Claude 번역", desc: "문장 단위 번역 · 용어집 · 정확도 우선 (Claude API)" },
  { id: "openai", label: "실시간 음성 통역", desc: "말하는 동안 바로 번역 음성 · 언어 자동 감지 (OpenAI)" },
] as const;

export default function Shell() {
  const [mode, setMode] = useState<(typeof MODES)[number]["id"]>("claude");
  const current = MODES.find((m) => m.id === mode)!;
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-6 px-4 py-8 sm:px-6">
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">실시간 음성 번역</h1>
        <p className="text-sm text-neutral-500">말하면 바로 번역된 자막과 음성이 나옵니다.</p>
      </header>
      <div role="tablist" aria-label="번역 방식" className="flex flex-col gap-2">
        <div className="flex w-full rounded-xl bg-neutral-200/70 p-1 sm:w-fit dark:bg-neutral-800">
          {MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              role="tab"
              aria-selected={mode === m.id}
              onClick={() => setMode(m.id)}
              className={`flex-1 rounded-lg px-4 py-2 text-sm font-semibold sm:flex-none ${mode === m.id ? "bg-white shadow-sm dark:bg-neutral-950" : "text-neutral-600 dark:text-neutral-400"}`}
            >
              {m.label}
            </button>
          ))}
        </div>
        <p className="text-xs text-neutral-500">{current.desc}</p>
      </div>
      {mode === "claude" ? <ClaudeTranslator /> : <LiveTranslator />}
    </div>
  );
}
