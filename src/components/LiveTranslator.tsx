"use client";

import { useEffect, useRef, useState } from "react";

import { OUTPUT_LANGUAGES, type OutputLanguage, USD_PER_MINUTE } from "@/lib/languages";

type Status = "idle" | "connecting" | "live" | "closing" | "error";
type Source = "mic" | "tab";
type Line = { id: number; text: string };

// 말이 잠깐 끊기면(이 시간 이상 새 글자가 없으면) 자막을 새 줄로 나눈다
const LINE_GAP_MS = 1500;

function useLines() {
  const [lines, setLines] = useState<Line[]>([]);
  const last = useRef(0);
  const seq = useRef(0);
  const push = (delta: string) => {
    const now = Date.now();
    const newLine = now - last.current > LINE_GAP_MS;
    last.current = now;
    setLines((prev) => {
      if (newLine || prev.length === 0) return [...prev, { id: ++seq.current, text: delta.trimStart() }];
      const copy = prev.slice();
      copy[copy.length - 1] = { ...copy[copy.length - 1], text: copy[copy.length - 1].text + delta };
      return copy;
    });
  };
  const reset = () => {
    setLines([]);
    last.current = 0;
  };
  return { lines, push, reset };
}

function formatTime(sec: number) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export default function LiveTranslator() {
  const [language, setLanguage] = useState<OutputLanguage>("en");
  const [source, setSource] = useState<Source>("mic");
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState("");
  const [seconds, setSeconds] = useState(0);
  const [muted, setMuted] = useState(false);
  const original = useLines();
  const translated = useLines();

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const dcRef = useRef<RTCDataChannel | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const closedRef = useRef<(() => void) | null>(null);

  // 진행 시간 (비용 계산용)
  useEffect(() => {
    if (status !== "live") return;
    const t = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [status]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.muted = muted;
  }, [muted]);

  // 페이지를 떠나면 연결을 정리한다
  useEffect(() => () => teardown(), []);

  function teardown() {
    dcRef.current?.close();
    pcRef.current?.close();
    streamRef.current?.getTracks().forEach((t) => t.stop());
    dcRef.current = null;
    pcRef.current = null;
    streamRef.current = null;
  }

  async function getSourceStream(): Promise<MediaStream> {
    if (source === "mic") {
      return navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    }
    // 탭 · 화면 소리 (회의 · 영상 번역). 화면 공유 창에서 "탭 오디오 공유"를 켜야 한다.
    const display = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: { suppressLocalAudioPlayback: true } as MediaTrackConstraints,
    });
    display.getVideoTracks().forEach((t) => t.stop());
    if (display.getAudioTracks().length === 0) {
      throw new Error("공유한 화면에 소리가 없습니다. 공유 창에서 「탭 오디오 공유」를 켜 주세요.");
    }
    return new MediaStream(display.getAudioTracks());
  }

  async function start() {
    setError("");
    setStatus("connecting");
    original.reset();
    translated.reset();
    setSeconds(0);
    try {
      const stream = await getSourceStream();
      streamRef.current = stream;

      const res = await fetch("/api/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ language }),
      });
      const data = (await res.json()) as { clientSecret?: string; error?: string };
      if (!res.ok || !data.clientSecret) throw new Error(data.error || "세션을 시작하지 못했습니다.");

      const pc = new RTCPeerConnection();
      pcRef.current = pc;
      pc.addTrack(stream.getAudioTracks()[0], stream);
      pc.ontrack = ({ streams }) => {
        if (audioRef.current) audioRef.current.srcObject = streams[0];
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "failed") {
          setError("연결이 끊겼습니다. 다시 시작해 주세요.");
          setStatus("error");
          teardown();
        }
      };

      const dc = pc.createDataChannel("oai-events");
      dcRef.current = dc;
      dc.onmessage = ({ data: raw }) => {
        const event = JSON.parse(raw) as { type: string; delta?: string; error?: { message?: string } };
        if (event.type === "session.input_transcript.delta" && event.delta) original.push(event.delta);
        if (event.type === "session.output_transcript.delta" && event.delta) translated.push(event.delta);
        if (event.type === "session.closed") closedRef.current?.();
        if (event.type === "error") setError(event.error?.message || "번역 중 오류가 발생했습니다.");
      };

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const sdp = await fetch("https://api.openai.com/v1/realtime/translations/calls", {
        method: "POST",
        headers: { Authorization: `Bearer ${data.clientSecret}`, "Content-Type": "application/sdp" },
        body: offer.sdp,
      });
      if (!sdp.ok) throw new Error(`OpenAI 연결 실패 (${sdp.status})`);
      await pc.setRemoteDescription({ type: "answer", sdp: await sdp.text() });
      setStatus("live");
    } catch (e) {
      teardown();
      setError(e instanceof Error ? e.message : "시작하지 못했습니다.");
      setStatus("error");
    }
  }

  // 남은 번역을 끝까지 받은 뒤 닫는다 (session.close → session.closed, 최대 5초 대기)
  async function stop() {
    setStatus("closing");
    streamRef.current?.getTracks().forEach((t) => (t.enabled = false));
    const dc = dcRef.current;
    if (dc && dc.readyState === "open") {
      await new Promise<void>((resolve) => {
        closedRef.current = resolve;
        dc.send(JSON.stringify({ type: "session.close" }));
        setTimeout(resolve, 5000);
      });
    }
    closedRef.current = null;
    teardown();
    setStatus("idle");
  }

  function download() {
    const lang = OUTPUT_LANGUAGES.find((l) => l.code === language)?.label ?? language;
    const text = [
      `실시간 번역 기록 (${new Date().toLocaleString("ko-KR")}) · 번역 언어: ${lang}`,
      "",
      "[원문]",
      ...original.lines.map((l) => l.text),
      "",
      `[번역 · ${lang}]`,
      ...translated.lines.map((l) => l.text),
    ].join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
    a.download = `live-translate-${Date.now()}.txt`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const busy = status === "connecting" || status === "closing";
  const running = status === "live" || busy;
  const cost = (seconds / 60) * USD_PER_MINUTE;

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-6 px-4 py-8 sm:px-6">
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">실시간 음성 번역</h1>
        <p className="text-sm text-neutral-500">
          말하면 바로 번역된 목소리와 자막이 나옵니다. 70개 이상 언어를 자동으로 알아듣고 13개 언어로 번역합니다.
        </p>
      </header>

      {/* 설정 · 시작 */}
      <section className="flex flex-col gap-4 rounded-2xl border border-neutral-200 bg-white p-4 sm:flex-row sm:items-end sm:p-5 dark:border-neutral-800 dark:bg-neutral-900">
        <label className="flex flex-1 flex-col gap-1.5 text-sm font-medium">
          번역할 언어
          <select
            value={language}
            disabled={running}
            onChange={(e) => setLanguage(e.target.value as OutputLanguage)}
            className="h-11 rounded-lg border border-neutral-300 bg-transparent px-3 text-base dark:border-neutral-700"
          >
            {OUTPUT_LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.label}
              </option>
            ))}
          </select>
        </label>
        <fieldset className="flex flex-1 flex-col gap-1.5 text-sm font-medium" disabled={running}>
          <legend className="mb-1.5">듣는 소리</legend>
          <div className="flex h-11 rounded-lg border border-neutral-300 p-1 dark:border-neutral-700">
            {(
              [
                ["mic", "마이크"],
                ["tab", "탭 · 화면 소리"],
              ] as const
            ).map(([v, label]) => (
              <button
                key={v}
                type="button"
                onClick={() => setSource(v)}
                className={`flex-1 rounded-md text-sm ${source === v ? "bg-neutral-900 text-white dark:bg-white dark:text-neutral-900" : "text-neutral-600 dark:text-neutral-400"}`}
              >
                {label}
              </button>
            ))}
          </div>
        </fieldset>
        <button
          type="button"
          onClick={running ? stop : start}
          disabled={busy}
          className={`h-11 min-w-36 rounded-lg px-5 text-base font-semibold text-white transition-colors disabled:opacity-60 ${running ? "bg-red-600 hover:bg-red-700" : "bg-blue-600 hover:bg-blue-700"}`}
        >
          {status === "connecting" ? "연결 중…" : status === "closing" ? "마무리 중…" : running ? "번역 중지" : "번역 시작"}
        </button>
      </section>

      {/* 상태 줄 */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-neutral-600 dark:text-neutral-400">
        <span className="flex items-center gap-2">
          <span className={`size-2.5 rounded-full ${status === "live" ? "animate-pulse bg-red-500" : "bg-neutral-400"}`} aria-hidden />
          {status === "live" ? "번역 중" : status === "error" ? "오류" : "대기"}
        </span>
        <span>진행 {formatTime(seconds)}</span>
        <span>예상 비용 ${cost.toFixed(3)} (분당 ${USD_PER_MINUTE})</span>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={muted} onChange={(e) => setMuted(e.target.checked)} />
          번역 음성 끄기
        </label>
        <button
          type="button"
          onClick={download}
          disabled={original.lines.length + translated.lines.length === 0}
          className="ml-auto rounded-md border border-neutral-300 px-3 py-1.5 disabled:opacity-40 dark:border-neutral-700"
        >
          기록 저장 (.txt)
        </button>
      </div>

      {error && (
        <p role="alert" className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
          {error}
        </p>
      )}

      {/* 원문 · 번역 자막 */}
      <section className="grid flex-1 gap-4 md:grid-cols-2">
        <Panel title="원문 (자동 감지)" lines={original.lines} empty="말씀하시면 원문이 여기에 나옵니다." />
        <Panel
          title={`번역 · ${OUTPUT_LANGUAGES.find((l) => l.code === language)?.label}`}
          lines={translated.lines}
          empty="번역된 자막이 여기에 나옵니다."
          strong
        />
      </section>

      <audio ref={audioRef} autoPlay className="hidden" />
      <p className="text-xs text-neutral-400">
        OpenAI gpt-realtime-translate 사용 · 음성은 서버에 저장하지 않습니다 · 이름 · 고유명사는 틀릴 수 있습니다
      </p>
    </div>
  );
}

function Panel({ title, lines, empty, strong = false }: { title: string; lines: Line[]; empty: string; strong?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollTo({ top: ref.current.scrollHeight });
  }, [lines]);
  return (
    <div className="flex min-h-72 flex-col rounded-2xl border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900">
      <h2 className="border-b border-neutral-200 px-4 py-3 text-sm font-semibold dark:border-neutral-800">{title}</h2>
      <div ref={ref} className="max-h-[55vh] flex-1 space-y-3 overflow-y-auto px-4 py-4" aria-live="polite">
        {lines.length === 0 ? (
          <p className="text-sm text-neutral-400">{empty}</p>
        ) : (
          lines.map((l) => (
            <p key={l.id} className={strong ? "text-lg leading-relaxed font-medium" : "leading-relaxed text-neutral-700 dark:text-neutral-300"}>
              {l.text}
            </p>
          ))
        )}
      </div>
    </div>
  );
}
