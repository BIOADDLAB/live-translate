"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { LevelBar, useMicLevel } from "./MicTest";
import { OUTPUT_LANGUAGES, type OutputLanguage, langOf } from "@/lib/languages";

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

function getRecognition(): RecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

// 휴대폰 · 태블릿 (아이패드는 데스크톱 UA 로 보이므로 터치 여부로 판별)
type Device = { mobile: boolean; android: boolean; inApp: "kakao" | "other" | null };
const DESKTOP: Device = { mobile: false, android: false, inApp: null };
let deviceCache: Device | null = null;
function getDevice(): Device {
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

type Line = { id: number; src: string; tr: string; state: "pending" | "done" | "error" };

const noopSubscribe = () => () => {};

// 동시통역(live): 말하는 중간 결과를 구절 단위로 끊어 바로 번역한다
const PAUSE_MS = 650; // 이만큼 중간 결과가 그대로면 지금까지를 한 구절로 보낸다
const NO_SPACE = new Set<OutputLanguage>(["ja", "zh"]); // 띄어쓰기 없는 언어
const BOUNDARY = /[,.?!。、，？！]\s*$/;

export default function ClaudeTranslator({ live = false }: { live?: boolean }) {
  const [source, setSource] = useState<OutputLanguage>("ko");
  const [target, setTarget] = useState<OutputLanguage>("en");
  const glossary = "";
  const speak = true; // 번역은 항상 읽어 준다
  const [running, setRunning] = useState(false);
  const [interim, setInterim] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [error, setError] = useState("");
  // 브라우저 지원 여부 (서버 렌더에서는 지원한다고 보고, 브라우저에서 실제 값을 읽는다)
  const supported = useSyncExternalStore(noopSubscribe, () => getRecognition() !== null, () => true);
  const device = useSyncExternalStore(noopSubscribe, getDevice, () => DESKTOP);
  // 휴대폰에서는 소리 크기 표시용으로 마이크를 따로 열면 음성 인식과 마이크를 다퉈 인식이 끊긴다 → PC 에서만
  const mic = useMicLevel(running && !device.mobile);
  const [speaking, setSpeaking] = useState(false);

  // 태블릿에 켜 두고 쓰므로, 번역 중에는 화면이 꺼지지 않게 한다
  useEffect(() => {
    if (!running || !("wakeLock" in navigator)) return;
    let lock: { release: () => Promise<void> } | null = null;
    const req = () =>
      (navigator as unknown as { wakeLock: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } }).wakeLock
        .request("screen")
        .then((l) => (lock = l))
        .catch(() => {});
    void req();
    const onVisible = () => document.visibilityState === "visible" && void req();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      void lock?.release();
    };
  }, [running]);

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

  // 휴대폰: 스피커로 읽어 주는 번역을 마이크가 다시 받아 적지 않도록,
  // 말이 멈췄을 때 모아서 읽고, 읽는 동안에는 듣기를 잠깐 멈춘다 (PC · 태블릿 스피커와 달리 마이크와 스피커가 붙어 있음)
  const ttsQueue = useRef<string[]>([]);
  const pausedRef = useRef(false);
  const lastHeard = useRef(0);
  const drainTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function makeUtterance(text: string) {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = langOf(target).speech;
    if (live) u.rate = 1.12;
    const voice = speechSynthesis.getVoices().find((v) => v.lang.replace("_", "-").startsWith(u.lang.slice(0, 2)));
    if (voice) u.voice = voice;
    return u;
  }

  function restartRecognition() {
    const rec = recRef.current;
    if (!rec || !runningRef.current) return;
    try {
      rec.start();
    } catch {
      /* 이미 시작됨 */
    }
  }

  function drainSpeech() {
    if (drainTimer.current) clearTimeout(drainTimer.current);
    drainTimer.current = null;
    if (pausedRef.current || ttsQueue.current.length === 0) return;
    // 아직 말하는 중이면 조금 더 기다린다
    if (runningRef.current && (uttRef.current.trim() || Date.now() - lastHeard.current < 900)) {
      drainTimer.current = setTimeout(drainSpeech, 400);
      return;
    }
    const text = ttsQueue.current.join(" ");
    ttsQueue.current = [];
    pausedRef.current = true;
    setSpeaking(true);
    try {
      recRef.current?.abort();
    } catch {
      /* 이미 멈춤 */
    }
    const u = makeUtterance(text);
    const done = () => {
      pausedRef.current = false;
      setSpeaking(false);
      if (ttsQueue.current.length) drainSpeech();
      else setTimeout(restartRecognition, 250);
    };
    u.onend = done;
    u.onerror = done;
    speechSynthesis.speak(u);
  }

  function speakOut(text: string) {
    if (!speak || !text || typeof speechSynthesis === "undefined") return;
    if (device.mobile) {
      ttsQueue.current.push(text);
      drainSpeech();
      return;
    }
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
    // 아이폰은 버튼을 누른 순간에 한 번 소리를 내 둬야 이후 읽어 주기가 나온다
    if (typeof speechSynthesis !== "undefined") {
      const unlock = new SpeechSynthesisUtterance(" ");
      unlock.volume = 0;
      speechSynthesis.speak(unlock);
    }
    ttsQueue.current = [];
    pausedRef.current = false;
    const rec = new Ctor();
    rec.lang = langOf(source).speech;
    // 안드로이드 크롬은 연속 듣기에서 같은 말이 반복돼 나오므로, 한 마디씩 듣고 다시 시작한다
    rec.continuous = !device.android;
    rec.interimResults = true;
    rec.onresult = (e) => {
      lastHeard.current = Date.now();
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
      if (e.error === "not-allowed")
        setError(device.mobile ? "마이크 권한이 필요합니다. 휴대폰 설정에서 이 브라우저(Chrome · Safari)의 마이크를 허용한 뒤 새로고침해 주세요." : "마이크 권한이 필요합니다. 주소창의 마이크 아이콘에서 허용해 주세요.");
      else if (e.error === "service-not-allowed")
        setError("음성 인식을 쓸 수 없습니다. 아이폰은 설정 → 일반 → 키보드 → 「받아쓰기」를 켜 주세요. 앱 안에서 열었다면 Safari · Chrome에서 열어 주세요.");
      else if (e.error === "audio-capture") setError("마이크를 쓸 수 없습니다. 다른 앱(통화 · 녹음)이 마이크를 쓰고 있지 않은지 확인해 주세요.");
      else if (e.error === "network") setError("음성 인식에 인터넷 연결이 필요합니다. 연결을 확인해 주세요.");
      else if (e.error !== "no-speech" && e.error !== "aborted") setError(`음성 인식 오류: ${e.error}`);
    };
    // 브라우저가 침묵 뒤 인식을 끝내면 다시 시작한다
    // (휴대폰은 바로 다시 켜면 실패하는 경우가 있어 잠깐 쉬었다 켠다. 읽어 주는 중에는 다 읽은 뒤 켠다)
    rec.onend = () => {
      if (runningRef.current && !pausedRef.current) setTimeout(restartRecognition, device.mobile ? 200 : 0);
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
    if (drainTimer.current) clearTimeout(drainTimer.current);
    drainSpeech(); // 남은 번역은 마저 읽어 준다
    recRef.current?.stop();
    recRef.current = null;
  }

  const select = "h-11 rounded-lg border border-neutral-300 bg-transparent px-3 text-base dark:border-neutral-700";

  return (
    <div className="flex flex-1 flex-col gap-6">
      {device.inApp && (
        <div role="alert" className="flex flex-col gap-3 rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:bg-amber-950 dark:text-amber-200">
          <p>앱 안의 브라우저에서는 마이크가 잘 동작하지 않습니다. 기본 브라우저(Chrome · Safari)에서 열어 주세요.</p>
          {device.inApp === "kakao" ? (
            <a href={`kakaotalk://web/openExternal?url=${encodeURIComponent(typeof location === "undefined" ? "" : location.href)}`} className="self-start rounded-lg bg-amber-700 px-4 py-2 font-semibold text-white">
              기본 브라우저로 열기
            </a>
          ) : (
            <p>오른쪽 위 메뉴(⋯)에서 「다른 브라우저로 열기」를 눌러 주세요.</p>
          )}
        </div>
      )}
      {!supported && !device.inApp && (
        <p role="alert" className="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:bg-amber-950 dark:text-amber-200">
          이 브라우저는 음성 인식을 지원하지 않습니다. 안드로이드는 Chrome, 아이폰은 Safari, PC는 Chrome · Edge에서 열어 주세요.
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
            className={`h-14 min-w-40 rounded-xl px-6 text-lg font-bold text-white sm:h-11 sm:text-base transition-colors disabled:opacity-50 ${running ? "bg-red-600 hover:bg-red-700" : "bg-[#c96442] hover:bg-[#b5573a]"}`}
          >
            {running ? "번역 중지" : "번역 시작"}
          </button>
        </div>
      </section>

      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-neutral-600 dark:text-neutral-400">
        <span className="flex items-center gap-2">
          <span className={`size-2.5 rounded-full ${running ? "animate-pulse bg-red-500" : "bg-neutral-400"}`} aria-hidden />
          {speaking ? "번역 읽는 중 (잠시 듣기 멈춤)" : running ? "듣는 중" : "대기"}
        </span>
        {running && !device.mobile && <LevelBar level={mic.level} />}
        {lines.length > 0 && !running && (
          <button type="button" onClick={() => setLines([])} className="ml-auto rounded-md px-3 py-1.5 text-neutral-500">
            화면 비우기
          </button>
        )}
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
    <section className="flex min-h-[50vh] flex-1 flex-col rounded-2xl border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900">
      <h2 className="flex justify-between border-b border-neutral-200 px-4 py-3 text-sm font-semibold dark:border-neutral-800">
        <span>
          {sourceLabel} → {targetLabel}
        </span>
      </h2>
      <div ref={ref} className="h-0 min-h-full flex-1 space-y-5 overflow-y-auto px-5 py-5" aria-live="polite">
        {lines.length === 0 && !interim && <p className="text-sm text-neutral-400">{live ? "「번역 시작」을 누르고 말씀하세요. 말하는 중에 구절마다 바로 번역됩니다." : "「번역 시작」을 누르고 말씀하세요. 문장이 끝날 때마다 번역됩니다."}</p>}
        {lines.map((l) => (
          <div key={l.id} className="grid gap-1 md:grid-cols-2 md:gap-6">
            <p className="text-lg leading-relaxed text-neutral-500 dark:text-neutral-400">{l.src}</p>
            <p
              className={`text-2xl leading-snug font-semibold ${l.state === "error" ? "text-red-600" : ""} ${l.state === "pending" && !l.tr ? "text-neutral-300" : ""}`}
            >
              {l.tr || "번역 중…"}
            </p>
          </div>
        ))}
        {interim && <p className="text-lg leading-relaxed text-neutral-400 italic">{interim}…</p>}
      </div>
    </section>
  );
}
