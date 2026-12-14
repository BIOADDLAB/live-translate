"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import MicTest, { LevelBar, useMicLevel } from "./MicTest";
import { CLAUDE_PRICES, OUTPUT_LANGUAGES, type OutputLanguage, langOf } from "@/lib/languages";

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
};
type RecognitionCtor = new () => Recognition;

function getRecognition(): RecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

type Line = { id: number; src: string; tr: string; state: "pending" | "done" | "error" };

const noopSubscribe = () => () => {};

// 동시통역(live): 말하는 중간 결과를 구절 단위로 끊어 바로 번역한다
const PAUSE_MS = 650; // 이만큼 중간 결과가 그대로면 지금까지를 한 구절로 보낸다
const NO_SPACE = new Set<OutputLanguage>(["ja", "zh"]); // 띄어쓰기 없는 언어
const BOUNDARY = /[,.?!。、，？！]\s*$/;

export default function ClaudeTranslator({ live = false }: { live?: boolean }) {
  const [source, setSource] = useState<OutputLanguage>("ko");
  const [target, setTarget] = useState<OutputLanguage>("en");
  const [glossary, setGlossary] = useState("");
  const [speak, setSpeak] = useState(true);
  const [running, setRunning] = useState(false);
  const [interim, setInterim] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [error, setError] = useState("");
  const [usage, setUsage] = useState({ cost: 0, sentences: 0, model: "" });
  // 브라우저 지원 여부 (서버 렌더에서는 지원한다고 보고, 브라우저에서 실제 값을 읽는다)
  const supported = useSyncExternalStore(noopSubscribe, () => getRecognition() !== null, () => true);
  const mic = useMicLevel(running);

  const recRef = useRef<Recognition | null>(null);
  const runningRef = useRef(false);
  const seq = useRef(0);
  const linesRef = useRef<Line[]>([]);
  // 동시통역: 현재 말하고 있는 문장(중간 결과)과 이미 보낸 글자 수
  const uttRef = useRef("");
  const sentRef = useRef(0);
  const pauseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 번역은 동시에 오가므로, 읽어 주기는 문장 순서대로
  const doneTexts = useRef(new Map<number, string>());
  const nextSpeak = useRef(1);
  useEffect(() => {
    linesRef.current = lines;
  }, [lines]);
  // 화면을 떠나면 음성 인식을 멈춘다
  useEffect(
    () => () => {
      runningRef.current = false;
      recRef.current?.stop();
    },
    [],
  );

  const patch = (id: number, p: Partial<Line>) => setLines((prev) => prev.map((l) => (l.id === id ? { ...l, ...p } : l)));

  function speakOut(text: string) {
    if (!speak || !text || typeof speechSynthesis === "undefined") return;
    const u = new SpeechSynthesisUtterance(text);
    u.lang = langOf(target).speech;
    if (live) u.rate = 1.12;
    const voice = speechSynthesis.getVoices().find((v) => v.lang.replace("_", "-").startsWith(u.lang.slice(0, 2)));
    if (voice) u.voice = voice;
    speechSynthesis.speak(u);
  }

  // 순서대로 읽어 주기: id 1, 2, 3 … 차례가 된 번역부터 읽는다
  function finish(id: number, text: string) {
    doneTexts.current.set(id, text);
    while (doneTexts.current.has(nextSpeak.current)) {
      speakOut(doneTexts.current.get(nextSpeak.current) ?? "");
      doneTexts.current.delete(nextSpeak.current);
      nextSpeak.current++;
    }
  }

  function commit(text: string) {
    const t = text.trim();
    if (!t) return;
    const id = ++seq.current;
    setLines((prev) => [...prev, { id, src: t, tr: "", state: "pending" }]);
    void translate(id, t);
  }

  // 동시통역: 아직 안 보낸 부분에서 단어 경계까지 잘라 한 구절로 보낸다
  function flushPartial(force = false) {
    const text = uttRef.current;
    const rest = text.slice(sentRef.current);
    if (!rest.trim()) return;
    let cut = rest.length;
    if (!force && !BOUNDARY.test(rest) && !NO_SPACE.has(source)) {
      const sp = rest.trimEnd().lastIndexOf(" ");
      if (sp <= 0) return; // 단어 하나뿐이면 더 기다린다
      cut = sp; // 마지막 단어는 아직 바뀔 수 있어 남긴다
    }
    commit(rest.slice(0, cut));
    sentRef.current += cut;
  }

  async function translate(id: number, text: string) {
    const prev = linesRef.current.filter((l) => l.id < id).slice(live ? -6 : -4);
    const context = prev.map((l) => l.src);
    const previousTranslation = live ? prev.map((l) => l.tr).filter(Boolean).join(" ") : "";
    try {
      const res = await fetch("/api/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, target, context, glossary, mode: live ? "live" : "sentence", previousTranslation }),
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
          const msg = JSON.parse(buf.slice(0, nl)) as { t: string; v?: string; model?: string; input?: number; output?: number };
          buf = buf.slice(nl + 1);
          if (msg.t === "delta" && msg.v) {
            out += msg.v;
            patch(id, { tr: out });
          } else if (msg.t === "error") {
            throw new Error(msg.v);
          } else if (msg.t === "done") {
            const [pin, pout] = CLAUDE_PRICES[msg.model ?? ""] ?? [0, 0];
            const cost = ((msg.input ?? 0) * pin + (msg.output ?? 0) * pout) / 1e6;
            setUsage((u) => ({ cost: u.cost + cost, sentences: u.sentences + 1, model: msg.model ?? u.model }));
          }
        }
      }
      patch(id, { state: "done" });
      finish(id, out.trim());
    } catch (e) {
      patch(id, { state: "error", tr: e instanceof Error ? e.message : "번역하지 못했습니다." });
      finish(id, "");
    }
  }

  function start() {
    const Ctor = getRecognition();
    if (!Ctor) return;
    setError("");
    const rec = new Ctor();
    rec.lang = langOf(source).speech;
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (e) => {
      let partial = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        const t = r[0].transcript.trim();
        if (!t) continue;
        if (r.isFinal) {
          if (live) {
            // 문장이 끝나면 아직 안 보낸 나머지를 보낸다
            uttRef.current = t;
            flushPartial(true);
            uttRef.current = "";
            sentRef.current = 0;
          } else commit(t);
        } else partial += t + " ";
      }
      partial = partial.trim();
      if (live) {
        uttRef.current = partial;
        if (sentRef.current > partial.length) sentRef.current = partial.length; // 인식이 앞부분을 고친 경우
        if (pauseTimer.current) clearTimeout(pauseTimer.current);
        if (partial) {
          if (BOUNDARY.test(partial.slice(sentRef.current))) flushPartial();
          pauseTimer.current = setTimeout(() => flushPartial(), PAUSE_MS);
        }
        setInterim(partial.slice(sentRef.current));
      } else setInterim(partial);
    };
    rec.onerror = (e) => {
      if (e.error === "not-allowed") setError("마이크 권한이 필요합니다. 주소창의 마이크 아이콘에서 허용해 주세요.");
      else if (e.error !== "no-speech" && e.error !== "aborted") setError(`음성 인식 오류: ${e.error}`);
    };
    // 브라우저가 침묵 뒤 인식을 끝내면 다시 시작한다
    rec.onend = () => {
      if (runningRef.current) {
        try {
          rec.start();
        } catch {
          /* 이미 시작됨 */
        }
      }
    };
    recRef.current = rec;
    runningRef.current = true;
    setRunning(true);
    rec.start();
  }

  function stop() {
    if (pauseTimer.current) clearTimeout(pauseTimer.current);
    if (live) flushPartial(true);
    uttRef.current = "";
    sentRef.current = 0;
    runningRef.current = false;
    setRunning(false);
    setInterim("");
    recRef.current?.stop();
    recRef.current = null;
  }

  function download() {
    const text = [
      `실시간 번역 기록 (${new Date().toLocaleString("ko-KR")}) · ${langOf(source).label} → ${langOf(target).label} · Claude`,
      "",
      ...lines.map((l) => `${l.src}\n→ ${l.tr}\n`),
    ].join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
    a.download = `live-translate-claude-${Date.now()}.txt`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const select = "h-11 rounded-lg border border-neutral-300 bg-transparent px-3 text-base dark:border-neutral-700";

  return (
    <div className="flex flex-col gap-6">
      {!supported && (
        <p role="alert" className="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:bg-amber-950 dark:text-amber-200">
          이 브라우저는 음성 인식을 지원하지 않습니다. Chrome 또는 Edge에서 열어 주세요.
        </p>
      )}

      <section className="flex flex-col gap-4 rounded-2xl border border-neutral-200 bg-white p-4 sm:p-5 dark:border-neutral-800 dark:bg-neutral-900">
        <div className="grid gap-4 sm:grid-cols-[1fr_auto_1fr_auto] sm:items-end">
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            말하는 언어
            <select value={source} disabled={running} onChange={(e) => setSource(e.target.value as OutputLanguage)} className={select}>
              {OUTPUT_LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={running}
            onClick={() => {
              setSource(target);
              setTarget(source);
            }}
            className="hidden h-11 rounded-lg px-2 text-xl text-neutral-500 disabled:opacity-40 sm:block"
            aria-label="언어 바꾸기"
          >
            ⇄
          </button>
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            번역할 언어
            <select value={target} disabled={running} onChange={(e) => setTarget(e.target.value as OutputLanguage)} className={select}>
              {OUTPUT_LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            onClick={running ? stop : start}
            disabled={!supported}
            className={`h-11 min-w-36 rounded-lg px-5 text-base font-semibold text-white transition-colors disabled:opacity-50 ${running ? "bg-red-600 hover:bg-red-700" : "bg-[#c96442] hover:bg-[#b5573a]"}`}
          >
            {running ? "번역 중지" : "번역 시작"}
          </button>
        </div>
        <details className="text-sm">
          <summary className="cursor-pointer font-medium text-neutral-600 dark:text-neutral-400">용어집 (선택) · 이름 · 전문용어를 정확하게</summary>
          <textarea
            value={glossary}
            onChange={(e) => setGlossary(e.target.value)}
            rows={3}
            placeholder={"한 줄에 하나씩: 원문 = 번역\n예) 티아모365의원 = TIAMO365 Clinic\n예) 도수치료 = manual therapy"}
            className="mt-2 w-full rounded-lg border border-neutral-300 bg-transparent p-3 text-sm dark:border-neutral-700"
          />
        </details>
        {!running && <MicTest lang={langOf(source).speech} disabled={!supported} />}
      </section>

      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-neutral-600 dark:text-neutral-400">
        <span className="flex items-center gap-2">
          <span className={`size-2.5 rounded-full ${running ? "animate-pulse bg-red-500" : "bg-neutral-400"}`} aria-hidden />
          {running ? "듣는 중" : "대기"}
        </span>
        {running && <LevelBar level={mic.level} />}
        <span>
          번역 {usage.sentences}건 · 비용 ${usage.cost.toFixed(4)}
          {usage.model && ` (${usage.model})`}
        </span>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={speak} onChange={(e) => setSpeak(e.target.checked)} />
          번역 읽어 주기
        </label>
        <button
          type="button"
          onClick={download}
          disabled={lines.length === 0}
          className="ml-auto rounded-md border border-neutral-300 px-3 py-1.5 disabled:opacity-40 dark:border-neutral-700"
        >
          기록 저장 (.txt)
        </button>
      </div>

      {(error || mic.error) && (
        <p role="alert" className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
          {error || mic.error}
        </p>
      )}

      <Transcript live={live} lines={lines} interim={interim} sourceLabel={langOf(source).label} targetLabel={langOf(target).label} />
    </div>
  );
}

function Transcript({ live, lines, interim, sourceLabel, targetLabel }: { live: boolean; lines: Line[]; interim: string; sourceLabel: string; targetLabel: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollTo({ top: ref.current.scrollHeight });
  }, [lines, interim]);
  return (
    <section className="flex min-h-80 flex-col rounded-2xl border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900">
      <h2 className="flex justify-between border-b border-neutral-200 px-4 py-3 text-sm font-semibold dark:border-neutral-800">
        <span>
          {sourceLabel} → {targetLabel}
        </span>
        <span className="font-normal text-neutral-400">{live ? "Claude 동시통역" : "Claude 문장 번역"}</span>
      </h2>
      <div ref={ref} className="max-h-[60vh] flex-1 space-y-4 overflow-y-auto px-4 py-4" aria-live="polite">
        {lines.length === 0 && !interim && <p className="text-sm text-neutral-400">{live ? "「번역 시작」을 누르고 말씀하세요. 말하는 중에 구절마다 바로 번역됩니다." : "「번역 시작」을 누르고 말씀하세요. 문장이 끝날 때마다 번역됩니다."}</p>}
        {lines.map((l) => (
          <div key={l.id} className="grid gap-1 md:grid-cols-2 md:gap-6">
            <p className="leading-relaxed text-neutral-500 dark:text-neutral-400">{l.src}</p>
            <p
              className={`text-lg leading-relaxed font-medium ${l.state === "error" ? "text-red-600" : ""} ${l.state === "pending" && !l.tr ? "text-neutral-300" : ""}`}
            >
              {l.tr || "번역 중…"}
            </p>
          </div>
        ))}
        {interim && <p className="leading-relaxed text-neutral-400 italic">{interim}…</p>}
      </div>
    </section>
  );
}
