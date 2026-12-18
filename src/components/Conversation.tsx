"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { type OutputLanguage, langOf } from "@/lib/languages";
import { isSupported, noopSubscribe } from "@/lib/device";
import { SonioxStream } from "@/lib/soniox";

/**
 * 대화 통역 (파파고 「대화」처럼): 「대화 시작」을 누르면 계속 듣고, 문장이 끝날 때마다 (Soniox 가 판단)
 * 그 문장의 언어를 자동으로 알아내 반대 언어로 번역한다 (한국어 → 중국어, 중국어 → 한국어).
 * 왼쪽 언어 말풍선은 왼쪽, 오른쪽 언어 말풍선은 오른쪽.
 */
type Side = "a" | "b";
type Line = { id: number; side: Side; src: string; tr: string; state: "pending" | "done" | "error" };

// 띄어쓰기 · 문장부호를 뺀 글자 수 (짧은 조각인지 볼 때)
const norm = (s: string) => s.replace(/[\s.,!?。、，？！·…"'“”‘’]/g, "");
// 아주 짧은 조각(「네」 같은 한두 마디) 뒤 곧바로 말이 이어지면 앞 말풍선에 붙여 다시 번역한다
const MERGE_MS = 2500;
const SHORT_CHARS = 4;
const NO_SPACE_LANGS = new Set(["zh", "ja"]);

// 언어 감지 결과가 없을 때 글자로 짐작 (한글 · 가나 · 한자)
function guessLang(text: string): string | undefined {
  if (/[가-힣]/.test(text)) return "ko";
  if (/[ぁ-ゟ゠-ヿ]/.test(text)) return "ja";
  if (/[一-鿿]/.test(text)) return "zh";
  return undefined;
}

export default function Conversation({ a, b, onBusy }: { a: OutputLanguage; b: OutputLanguage; onBusy: (busy: boolean) => void }) {
  const [active, setActive] = useState(false); // 듣는 중
  const [connecting, setConnecting] = useState(false);
  const [draft, setDraft] = useState("");
  const [interim, setInterim] = useState("");
  const [level, setLevel] = useState(0);
  const [lines, setLines] = useState<Line[]>([]);
  const [error, setError] = useState("");
  const supported = useSyncExternalStore(noopSubscribe, isSupported, () => true);

  const sttRef = useRef<SonioxStream | null>(null);
  const seq = useRef(0);
  const linesRef = useRef<Line[]>([]);
  const lastCommit = useRef<{ id: number; side: Side; src: string; at: number } | null>(null);
  const lineVer = useRef(new Map<number, number>());
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    linesRef.current = lines;
  }, [lines]);
  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
  }, [lines, draft, interim]);
  useEffect(() => onBusy(active), [active, onBusy]);
  useEffect(() => () => sttRef.current?.abort(), []);

  const langFor = (side: Side) => (side === "a" ? a : b);
  const patch = (id: number, p: Partial<Line>) => setLines((prev) => prev.map((l) => (l.id === id ? { ...l, ...p } : l)));

  /** 문장의 언어로 어느 쪽이 말했는지 정한다 (모르면 글자로 짐작, 그래도 모르면 왼쪽) */
  function sideOf(text: string, lang?: string): Side {
    const l = lang && (lang === a || lang === b) ? lang : guessLang(text);
    return l === b && l !== a ? "b" : "a";
  }

  function start() {
    setError("");
    setConnecting(true);
    setDraft("");
    setInterim("");
    const stt = new SonioxStream([a, b], {
      onText: (fin, pend) => {
        setConnecting(false);
        setDraft(fin);
        setInterim(pend);
      },
      onSentence: (text, lang) => {
        setDraft("");
        setInterim("");
        commit(sideOf(text, lang), text);
      },
      onLevel: setLevel,
      onError: (m) => setError(m),
      onClose: () => {
        if (sttRef.current !== stt) return;
        sttRef.current = null;
        setActive(false);
        setConnecting(false);
        setDraft("");
        setInterim("");
        setLevel(0);
      },
    });
    sttRef.current = stt;
    setActive(true);
    void stt.start().then(() => setConnecting(false));
  }

  /** 버튼: 듣는 중이면 멈추고 (남은 말은 마저 번역), 아니면 시작 */
  function press() {
    const cur = sttRef.current;
    if (cur) {
      cur.stop();
      sttRef.current = null;
      setActive(false);
      setConnecting(false);
      setLevel(0);
      return;
    }
    start();
  }

  function commit(side: Side, text: string) {
    const t = text.trim();
    if (!t) return;
    const now = Date.now();
    const last = lastCommit.current;
    if (last && last.side === side && now - last.at < MERGE_MS && norm(last.src).length < SHORT_CHARS && linesRef.current.some((l) => l.id === last.id)) {
      const merged = last.src + (NO_SPACE_LANGS.has(langFor(side)) ? "" : " ") + t;
      lastCommit.current = { ...last, src: merged, at: now };
      patch(last.id, { src: merged, tr: "", state: "pending" });
      void translate(last.id, side, merged);
      return;
    }
    const id = ++seq.current;
    lastCommit.current = { id, side, src: t, at: now };
    setLines((prev) => [...prev, { id, side, src: t, tr: "", state: "pending" }]);
    void translate(id, side, t);
  }

  async function translate(id: number, side: Side, text: string) {
    const ver = (lineVer.current.get(id) ?? 0) + 1;
    lineVer.current.set(id, ver);
    const stale = () => lineVer.current.get(id) !== ver;
    const target = side === "a" ? b : a;
    // 같은 사람이 앞서 한 말 몇 줄을 문맥으로
    const context = linesRef.current
      .filter((l) => l.id < id && l.side === side)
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

  const live = (draft + " " + interim).trim();

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* 대화창 */}
      <div ref={listRef} className="min-h-[50vh] flex-1 overflow-y-auto rounded-[24px] border border-line bg-surface px-4 py-5 sm:px-6 lg:min-h-0" aria-live="polite">
        {lines.length === 0 && !active && (
          <div className="flex h-full flex-col items-center justify-center gap-3 py-16 text-center text-muted">
            <p className="text-lg text-ink">「대화 시작」을 누르고 편하게 말씀하세요.</p>
            <p className="text-[15px] leading-relaxed">
              {langOf(a).label}로 말하면 {langOf(b).label}로, {langOf(b).label}로 말하면 {langOf(a).label}로 자동 번역됩니다.
              <br />
              대화가 끝나면 버튼을 한 번 더 눌러 멈춰 주세요.
            </p>
          </div>
        )}
        <div className="mx-auto flex max-w-[960px] flex-col gap-4">
          {lines.map((l) => (
            <Bubble key={l.id} side={l.side} lang={langOf(langFor(l.side)).label} src={l.src} tr={l.tr} state={l.state} />
          ))}
          {active && (
            <div className="flex justify-center">
              <div className="max-w-[85%] rounded-[20px] border border-dashed border-line-strong px-5 py-3 text-center text-[17px] leading-relaxed text-muted">
                {connecting ? "마이크 연결 중…" : live || `${langOf(a).label} 또는 ${langOf(b).label}로 말씀하세요…`}
              </div>
            </div>
          )}
        </div>
      </div>

      {error && (
        <p role="alert" className="mt-3 rounded-xl bg-[#f6e9e4] px-4 py-3 text-sm text-[#8a3d2b]">
          {error}
        </p>
      )}

      {/* 대화 시작 / 멈춤 (언어는 자동 감지) */}
      <button
        type="button"
        onClick={press}
        disabled={!supported}
        aria-pressed={active}
        className={`relative mt-4 flex h-20 w-full items-center justify-center gap-3 overflow-hidden rounded-[22px] px-4 text-[20px] font-semibold transition-colors disabled:opacity-40 sm:h-24 sm:text-[22px] ${
          active ? "bg-ink text-white" : "bg-accent text-white hover:bg-accent-deep"
        }`}
      >
        {active && <span className="absolute inset-x-0 bottom-0 h-1.5 bg-white/70 transition-[width]" style={{ width: `${Math.round(level * 100)}%` }} aria-hidden />}
        <MicIcon on={active} />
        <span className="flex flex-col items-start leading-tight">
          <span>{active ? "듣는 중" : "대화 시작"}</span>
          <span className="text-[13px] font-normal opacity-80">
            {active ? "누르면 멈춤" : `${langOf(a).label} ↔ ${langOf(b).label} 자동 번역`}
          </span>
        </span>
      </button>
      {lines.length > 0 && !active && (
        <button type="button" onClick={() => setLines([])} className="mt-3 self-center text-sm text-muted underline-offset-2 hover:underline">
          대화 지우기
        </button>
      )}
    </div>
  );
}

function Bubble({ side, lang, src, tr, state }: { side: Side; lang: string; src: string; tr: string; state: Line["state"] }) {
  const left = side === "a";
  return (
    <div className={`flex ${left ? "justify-start" : "justify-end"}`}>
      <div className={`max-w-[85%] rounded-[20px] px-5 py-3.5 ${left ? "rounded-tl-md bg-cream" : "rounded-tr-md bg-[#e9e2d8]"}`}>
        <p className="text-[13px] text-muted">
          {lang} · {src}
        </p>
        <p className={`mt-1.5 text-[22px] leading-snug font-medium sm:text-[26px] ${state === "error" ? "text-[#a3442e]" : ""} ${state === "pending" && !tr ? "text-line-strong" : ""}`}>
          {tr || "번역 중…"}
        </p>
      </div>
    </div>
  );
}

function MicIcon({ on }: { on: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className={`size-7 shrink-0 ${on ? "animate-pulse" : ""}`} fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" strokeLinecap="round" />
    </svg>
  );
}
