"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { LevelBar, useMicLevel } from "./MicTest";
import { type OutputLanguage, langOf } from "@/lib/languages";

// 브라우저 음성 인식 (Chrome · Edge · Safari). TS 기본 타입에 없어 필요한 만큼만 적는다.
type RecognitionResult = { isFinal: boolean; 0: { transcript: string } };
type RecognitionEvent = { resultIndex: number; results: ArrayLike<RecognitionResult> };
type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: RecognitionEvent) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};
type RecognitionCtor = new () => Recognition;

export function getRecognition(): RecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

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
  // 카카오톡 · 인스타그램 · 네이버 앱 등 앱 안 브라우저는 음성 인식 · 마이크가 막혀 있는 경우가 많다
  const inApp = /KAKAOTALK/i.test(ua) ? "kakao" : /Instagram|FBAN|FBAV|NAVER\(inapp|Line\/|DaumApps|everytimeApp|; wv\)/i.test(ua) ? "other" : null;
  deviceCache = { mobile, android, inApp };
  return deviceCache;
}

export const noopSubscribe = () => () => {};

type Line = { id: number; src: string; tr: string; state: "pending" | "done" | "error" };

/** 인식 결과에서 확정된 문장들을 모은다. 안드로이드 크롬은 앞 결과를 포함한 문장을 다시 보내므로 겹치면 바꿔 끼운다 */
function collectFinals(results: ArrayLike<RecognitionResult>) {
  const finals: string[] = [];
  let interim = "";
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    const t = r[0].transcript.trim();
    if (!t) continue;
    if (!r.isFinal) {
      interim += (interim ? " " : "") + t;
      continue;
    }
    const prev = finals[finals.length - 1];
    if (prev && (t.startsWith(prev) || prev.startsWith(t))) finals[finals.length - 1] = t.length >= prev.length ? t : prev;
    else finals.push(t);
  }
  return { finals: finals.join(" "), interim };
}

type PanelProps = {
  id: string;
  source: OutputLanguage;
  target: OutputLanguage;
  /** 지금 마이크를 쓰는 패널 — 다른 패널이 시작하면 이 패널은 멈춘다 (마이크는 한 번에 하나) */
  activeId: string | null;
  onActive: (update: (current: string | null) => string | null) => void;
};

/**
 * 대화 한쪽: 「말하기」를 누르고 한 문장을 쭉 말한 뒤 「번역하기」를 누르면
 * 원문 | 번역 2열에 번역이 나온다. (마이크를 계속 껐다 켜지 않아 휴대폰의 딸깍 소리가 나지 않는다)
 */
export default function ClaudeTranslator({ id: panelId, source, target, activeId, onActive }: PanelProps) {
  const [listening, setListening] = useState(false);
  const [draft, setDraft] = useState(""); // 지금까지 말한 내용 (확정)
  const [interim, setInterim] = useState(""); // 말하는 중인 부분
  const [lines, setLines] = useState<Line[]>([]);
  const [error, setError] = useState("");
  const supported = useSyncExternalStore(noopSubscribe, () => getRecognition() !== null, () => true);
  const device = useSyncExternalStore(noopSubscribe, getDevice, () => DESKTOP);
  // 휴대폰에서는 소리 크기 표시용으로 마이크를 따로 열면 음성 인식과 마이크를 다투므로 PC 에서만
  const mic = useMicLevel(listening && !device.mobile);

  const recRef = useRef<Recognition | null>(null);
  const baseRef = useRef(""); // 이전에 「말하기」를 눌러 모아 둔 내용 (이어 말하기)
  const draftRef = useRef("");
  const interimRef = useRef("");
  const seq = useRef(0);
  const linesRef = useRef<Line[]>([]);
  useEffect(() => {
    linesRef.current = lines;
  }, [lines]);

  // 다른 패널이 마이크를 쓰기 시작하면 이 패널은 듣기를 멈춘다 (말한 내용은 남겨 둔다)
  useEffect(() => {
    if (activeId !== panelId && recRef.current) recRef.current.stop();
  }, [activeId, panelId]);
  // 화면을 떠나면 음성 인식을 멈춘다
  useEffect(() => () => recRef.current?.abort(), []);

  const setDraftBoth = (v: string) => {
    draftRef.current = v;
    setDraft(v);
  };
  const setInterimBoth = (v: string) => {
    interimRef.current = v;
    setInterim(v);
  };
  const patch = (id: number, p: Partial<Line>) => setLines((prev) => prev.map((l) => (l.id === id ? { ...l, ...p } : l)));

  function listen() {
    const Ctor = getRecognition();
    if (!Ctor) return;
    setError("");
    baseRef.current = draftRef.current; // 이어서 말하면 앞에 말한 내용 뒤에 붙인다
    const rec = new Ctor();
    rec.lang = langOf(source).speech;
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (e) => {
      const { finals, interim: now } = collectFinals(e.results);
      setDraftBoth([baseRef.current, finals].filter(Boolean).join(" "));
      setInterimBoth(now);
    };
    rec.onerror = (e) => {
      if (e.error === "not-allowed") setError("마이크 권한이 없습니다. 마이크를 허용한 뒤 다시 시도해 주세요.");
      else if (e.error === "service-not-allowed") setError("음성 인식을 쓸 수 없습니다. 아이폰은 설정 → 일반 → 키보드 → 「받아쓰기」를 켜 주세요.");
      else if (e.error === "audio-capture") setError("마이크를 쓸 수 없습니다. 다른 앱(통화 · 녹음)이 마이크를 쓰고 있지 않은지 확인해 주세요.");
      else if (e.error === "network") setError("음성 인식에 인터넷 연결이 필요합니다. 연결을 확인해 주세요.");
      else if (e.error !== "no-speech" && e.error !== "aborted") setError(`음성 인식 오류: ${e.error}`);
    };
    // 침묵이 길면 브라우저가 듣기를 끝낸다. 자동으로 다시 켜지 않는다 (켤 때마다 휴대폰에서 딸깍 소리가 남)
    rec.onend = () => {
      if (recRef.current !== rec) return;
      recRef.current = null;
      setListening(false);
      // 말하던 중간 결과가 확정되지 못하고 끝났으면 모아 둔 내용에 붙인다
      if (interimRef.current) {
        setDraftBoth([draftRef.current, interimRef.current].filter(Boolean).join(" "));
        setInterimBoth("");
      }
      release();
    };
    recRef.current = rec;
    setListening(true);
    onActive(() => panelId);
    rec.start();
  }

  // 마이크 사용 표시를 내려놓는다 (다른 패널이 이미 쓰고 있으면 건드리지 않는다)
  const release = () => onActive((cur) => (cur === panelId ? null : cur));

  function pause() {
    recRef.current?.stop(); // 정리는 onend 에서
  }

  function translateNow() {
    const text = [draftRef.current, interimRef.current].filter(Boolean).join(" ").trim();
    // 듣기를 끝내고 (마지막 결과가 뒤늦게 붙지 않도록 abort) 지금까지 말한 내용을 번역한다
    const rec = recRef.current;
    recRef.current = null;
    rec?.abort();
    setListening(false);
    if (rec) release();
    setDraftBoth("");
    setInterimBoth("");
    baseRef.current = "";
    if (!text) return;
    const id = ++seq.current;
    setLines((prev) => [...prev, { id, src: text, tr: "", state: "pending" }]);
    void translate(id, text);
  }

  function clearDraft() {
    setDraftBoth("");
    setInterimBoth("");
    baseRef.current = "";
  }

  async function translate(id: number, text: string) {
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
            patch(id, { tr: out });
          } else if (msg.t === "error") {
            throw new Error(msg.v);
          }
        }
      }
      patch(id, { state: "done" });
    } catch (e) {
      patch(id, { state: "error", tr: e instanceof Error ? e.message : "번역하지 못했습니다." });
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
          {listening ? "듣는 중" : "대기"}
          {listening && !device.mobile && <LevelBar level={mic.level} />}
        </span>
      </header>

      {(error || mic.error) && (
        <p role="alert" className="mx-5 mt-4 rounded-xl bg-[#f6e9e4] px-4 py-3 text-sm text-[#8a3d2b] sm:mx-6">
          {error || mic.error}
        </p>
      )}

      <Transcript lines={lines} sourceLabel={src.label} targetLabel={tgt.label} onClear={!listening && lines.length > 0 ? () => setLines([]) : undefined} />

      {/* 말하는 칸: 말한 내용이 쌓이고, 「번역하기」를 누르면 위 표에 번역이 나온다 */}
      <div className="border-t border-line bg-bg/60 px-5 py-4 sm:px-6">
        <div className="min-h-[3.5rem] rounded-2xl border border-line bg-surface px-4 py-3 text-[17px] leading-relaxed">
          {hasText ? (
            <>
              {draft}
              {interim && <span className="text-muted"> {interim}</span>}
            </>
          ) : (
            <span className="text-muted">{listening ? "말씀하세요…" : "「말하기」를 누르고 한 문장을 말한 뒤 「번역하기」를 누르세요."}</span>
          )}
        </div>
        <div className="mt-3 flex items-center gap-2">
          <button
            type="button"
            onClick={listening ? pause : listen}
            disabled={!supported}
            className={`h-12 rounded-full px-6 text-[15px] font-semibold transition-colors disabled:opacity-40 ${listening ? "border border-accent bg-surface text-accent" : "border border-line bg-surface text-ink hover:bg-cream"}`}
          >
            {listening ? "듣기 멈춤" : hasText ? "이어 말하기" : "말하기"}
          </button>
          {hasText && !listening && (
            <button type="button" onClick={clearDraft} className="h-12 rounded-full px-4 text-sm text-muted hover:text-ink">
              지우기
            </button>
          )}
          <button
            type="button"
            onClick={translateNow}
            disabled={!hasText}
            className="ml-auto h-12 rounded-full bg-accent px-7 text-[15px] font-semibold text-white transition-colors hover:bg-accent-deep disabled:opacity-40"
          >
            번역하기
          </button>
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
