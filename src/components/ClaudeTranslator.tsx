"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { LevelBar } from "./MicTest";
import { type OutputLanguage, langOf } from "@/lib/languages";
import { SonioxStream } from "@/lib/soniox";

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

type Line = { id: number; src: string; tr: string; state: "pending" | "done" | "error" };

// 띄어쓰기 · 문장부호를 뺀 글자 수 (짧은 조각인지 볼 때)
const norm = (s: string) => s.replace(/[\s.,!?。、，？！·…"'“”‘’]/g, "");
// 아주 짧은 조각(「네」 같은 한두 마디) 뒤 곧바로 말이 이어지면 앞 줄에 붙여 다시 번역한다
const MERGE_MS = 2500;
const SHORT_CHARS = 4;
const NO_SPACE_LANGS = new Set(["zh", "ja"]);

type PanelProps = {
  id: string;
  source: OutputLanguage;
  target: OutputLanguage;
  /** 지금 마이크를 쓰는 패널 — 다른 패널이 시작하면 이 패널은 멈춘다 (마이크는 한 번에 하나) */
  activeId: string | null;
  onActive: (update: (current: string | null) => string | null) => void;
};

/**
 * 대화 한쪽: 「말하기」를 누르고 말하면, 문장이 끝날 때마다 (Soniox 가 판단) 원문 | 번역 2열에 번역한다.
 * 음성 인식은 Soniox 실시간 API (휴대폰 브라우저 기본 음성 인식보다 정확하고, 마이크 켜짐 소리가 나지 않는다)
 */
export default function ClaudeTranslator({ id: panelId, source, target, activeId, onActive }: PanelProps) {
  const [listening, setListening] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [draft, setDraft] = useState(""); // 이번 문장에서 확정된 글
  const [interim, setInterim] = useState(""); // 아직 바뀔 수 있는 글
  const [level, setLevel] = useState(0);
  const [lines, setLines] = useState<Line[]>([]);
  const [error, setError] = useState("");
  const supported = useSyncExternalStore(noopSubscribe, isSupported, () => true);
  const device = useSyncExternalStore(noopSubscribe, getDevice, () => DESKTOP);

  const sttRef = useRef<SonioxStream | null>(null);
  const seq = useRef(0);
  const linesRef = useRef<Line[]>([]);
  const lastCommit = useRef<{ id: number; src: string; at: number } | null>(null);
  const lineVer = useRef(new Map<number, number>()); // 줄을 다시 번역하면 이전 번역 결과는 버린다
  useEffect(() => {
    linesRef.current = lines;
  }, [lines]);

  // 다른 패널이 마이크를 쓰기 시작하면 이 패널은 듣기를 멈춘다
  useEffect(() => {
    if (activeId !== panelId && sttRef.current) sttRef.current.stop();
  }, [activeId, panelId]);
  // 화면을 떠나면 끊는다
  useEffect(() => () => sttRef.current?.abort(), []);

  const patch = (id: number, p: Partial<Line>) => setLines((prev) => prev.map((l) => (l.id === id ? { ...l, ...p } : l)));
  // 마이크 사용 표시를 내려놓는다 (다른 패널이 이미 쓰고 있으면 건드리지 않는다)
  const release = () => onActive((cur) => (cur === panelId ? null : cur));

  function listen() {
    setError("");
    setConnecting(true);
    const stt = new SonioxStream(source, {
      onText: (fin, pend) => {
        setConnecting(false);
        setDraft(fin);
        setInterim(pend);
      },
      onSentence: (text) => {
        setDraft("");
        setInterim("");
        commit(text);
      },
      onLevel: setLevel,
      onError: (m) => setError(m),
      onClose: () => {
        if (sttRef.current === stt) sttRef.current = null;
        setListening(false);
        setConnecting(false);
        setDraft("");
        setInterim("");
        setLevel(0);
        release();
      },
    });
    sttRef.current = stt;
    setListening(true);
    onActive(() => panelId);
    void stt.start().then(() => setConnecting(false));
  }

  function pause() {
    sttRef.current?.stop(); // 남은 말은 마저 받아 적어 번역한 뒤 닫힌다
  }

  /** 문장 하나를 번역에 보낸다 */
  function commit(text: string) {
    const t = text.trim();
    if (!t) return;
    const now = Date.now();
    const last = lastCommit.current;
    // 바로 앞 줄이 한두 마디 조각이고 곧바로 이어 말했으면 한 줄로 합쳐 다시 번역한다
    if (last && now - last.at < MERGE_MS && norm(last.src).length < SHORT_CHARS && linesRef.current.some((l) => l.id === last.id)) {
      const merged = last.src + (NO_SPACE_LANGS.has(source) ? "" : " ") + t;
      lastCommit.current = { id: last.id, src: merged, at: now };
      patch(last.id, { src: merged, tr: "", state: "pending" });
      void translate(last.id, merged);
      return;
    }
    const id = ++seq.current;
    lastCommit.current = { id, src: t, at: now };
    setLines((prev) => [...prev, { id, src: t, tr: "", state: "pending" }]);
    void translate(id, t);
  }

  async function translate(id: number, text: string) {
    const ver = (lineVer.current.get(id) ?? 0) + 1;
    lineVer.current.set(id, ver);
    const stale = () => lineVer.current.get(id) !== ver;
    const context = linesRef.current
      .filter((l) => l.id < id)
      .slice(-4)
      .map((l) => l.src);
    try {
      const res = await fetch("/api/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, target, context, glossary: "", mode: "sentence" }),
      });
      if (!res.ok || !res.body) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error || "번역하지 못했습니다.");
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      let out = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const msg = JSON.parse(buf.slice(0, nl)) as { t: string; v?: string };
          buf = buf.slice(nl + 1);
          if (msg.t === "delta" && msg.v) {
            out += msg.v;
            if (stale()) return;
            patch(id, { tr: out });
          } else if (msg.t === "error") {
            throw new Error(msg.v);
          }
        }
      }
      if (!stale()) patch(id, { state: "done" });
    } catch (e) {
      if (!stale()) patch(id, { state: "error", tr: e instanceof Error ? e.message : "번역하지 못했습니다." });
    }
  }

  const src = langOf(source);
  const tgt = langOf(target);
  const hasText = Boolean((draft + interim).trim());

  return (
    <section className="flex min-h-[60vh] flex-col overflow-hidden rounded-[22px] border border-line bg-surface lg:min-h-0">
      <header className="flex items-center gap-4 border-b border-line px-5 py-4 sm:px-6">
        <div className="min-w-0 flex-1">
          <p className="text-[11px] tracking-[0.28em] text-accent uppercase">{src.en}</p>
          <p className="mt-0.5 text-lg font-medium tracking-tight">
            {src.label}로 말하기 <span className="text-muted">→ {tgt.label}</span>
          </p>
        </div>
        <span className="flex items-center gap-2 text-sm text-muted">
          <span className={`size-2 rounded-full ${listening ? "animate-pulse bg-accent" : "bg-line-strong"}`} aria-hidden />
          {connecting ? "연결 중" : listening ? "듣는 중" : "대기"}
          {listening && !device.mobile && <LevelBar level={level} />}
        </span>
      </header>

      {error && (
        <p role="alert" className="mx-5 mt-4 rounded-xl bg-[#f6e9e4] px-4 py-3 text-sm text-[#8a3d2b] sm:mx-6">
          {error}
        </p>
      )}

      <Transcript lines={lines} sourceLabel={src.label} targetLabel={tgt.label} onClear={!listening && lines.length > 0 ? () => setLines([]) : undefined} />

      {/* 말하는 칸: 지금 말하고 있는 문장이 보이고, 문장이 끝나면 위 표로 올라가 번역된다 */}
      <div className="border-t border-line bg-bg/60 px-5 py-4 sm:px-6">
        <div className="min-h-[3.5rem] rounded-2xl border border-line bg-surface px-4 py-3 text-[17px] leading-relaxed">
          {hasText ? (
            <>
              {draft}
              {interim && <span className="text-muted"> {interim}</span>}
            </>
          ) : (
            <span className="text-muted">{listening ? "말씀하세요… 문장이 끝나면 바로 번역됩니다." : "「말하기」를 누르고 말씀하세요. 문장이 끝날 때마다 자동으로 번역됩니다."}</span>
          )}
        </div>
        <div className="mt-3 flex items-center gap-2">
          <button
            type="button"
            onClick={listening ? pause : listen}
            disabled={!supported}
            className={`h-12 rounded-full px-6 text-[15px] font-semibold transition-colors disabled:opacity-40 ${listening ? "border border-accent bg-surface text-accent" : "bg-accent text-white hover:bg-accent-deep"}`}
          >
            {listening ? "듣기 멈춤" : "말하기"}
          </button>
          {listening && (
            <button
              type="button"
              onClick={() => sttRef.current?.finalize()}
              disabled={!hasText}
              className="ml-auto h-12 rounded-full border border-line bg-surface px-6 text-[15px] font-semibold text-ink transition-colors hover:bg-cream disabled:opacity-40"
            >
              지금 번역
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

function Transcript({ lines, sourceLabel, targetLabel, onClear }: { lines: Line[]; sourceLabel: string; targetLabel: string; onClear?: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollTo({ top: ref.current.scrollHeight });
  }, [lines]);
  return (
    <div className="flex flex-1 flex-col">
      <div className="grid grid-cols-2 gap-4 border-b border-line px-5 py-2.5 text-xs tracking-wide text-muted sm:px-6">
        <span>원문 · {sourceLabel}</span>
        <span className="flex justify-between">
          번역 · {targetLabel}
          {onClear && (
            <button type="button" onClick={onClear} className="text-muted underline-offset-2 hover:underline">
              비우기
            </button>
          )}
        </span>
      </div>
      <div ref={ref} className="h-0 min-h-[260px] flex-1 space-y-5 overflow-y-auto px-5 py-5 sm:px-6" aria-live="polite">
        {lines.length === 0 && <p className="text-sm leading-relaxed text-muted">번역한 문장이 여기에 원문 · 번역 순서로 쌓입니다.</p>}
        {lines.map((l) => (
          <div key={l.id} className="grid grid-cols-2 gap-4">
            <p className="text-base leading-relaxed text-muted">{l.src}</p>
            <p className={`text-xl leading-snug font-medium ${l.state === "error" ? "text-[#a3442e]" : ""} ${l.state === "pending" && !l.tr ? "text-line-strong" : ""}`}>{l.tr || "번역 중…"}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
