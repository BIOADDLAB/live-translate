"use client";

import { useEffect, useRef, useState } from "react";

// 마이크 소리 크기 (0~1). active 동안만 마이크를 열고, 끝나면 닫는다.
export function useMicLevel(active: boolean) {
  const [level, setLevel] = useState(0);
  const [device, setDevice] = useState("");
  const [error, setError] = useState("");
  const [peak, setPeak] = useState(0); // 테스트 중 가장 컸던 소리
  useEffect(() => {
    if (!active) return;
    let raf = 0;
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    let cancelled = false;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (cancelled) return stream.getTracks().forEach((t) => t.stop());
        setDevice(stream.getAudioTracks()[0]?.label || "기본 마이크");
        setError("");
        setPeak(0);
        ctx = new AudioContext();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        ctx.createMediaStreamSource(stream).connect(analyser);
        const data = new Uint8Array(analyser.fftSize);
        const tick = () => {
          analyser.getByteTimeDomainData(data);
          let sum = 0;
          for (const v of data) sum += ((v - 128) / 128) ** 2;
          const lv = Math.min(1, Math.sqrt(sum / data.length) * 4);
          setLevel(lv);
          setPeak((p) => (lv > p ? lv : p));
          raf = requestAnimationFrame(tick);
        };
        tick();
      } catch (e) {
        const name = e instanceof DOMException ? e.name : "";
        setError(
          name === "NotAllowedError"
            ? "마이크 권한이 막혀 있습니다. 주소창 왼쪽 아이콘 → 마이크 → 허용으로 바꿔 주세요."
            : name === "NotFoundError"
              ? "연결된 마이크가 없습니다. 마이크(또는 이어폰)를 연결해 주세요."
              : "마이크를 열지 못했습니다.",
        );
      }
    })();
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      stream?.getTracks().forEach((t) => t.stop());
      void ctx?.close();
      setLevel(0);
    };
  }, [active]);
  return { level, device, error, peak };
}

export function LevelBar({ level }: { level: number }) {
  return (
    <span className="flex h-2.5 w-28 overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-800" aria-label="마이크 소리 크기">
      <span className={`h-full transition-[width] duration-75 ${level > 0.08 ? "bg-green-500" : "bg-neutral-400"}`} style={{ width: `${Math.round(level * 100)}%` }} />
    </span>
  );
}

type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

// 마이크 테스트: 소리 크기 + 인식된 글자를 보여준다 (번역 · Claude 호출 없음)
export default function MicTest({ lang, disabled }: { lang: string; disabled: boolean }) {
  const [on, setOn] = useState(false);
  const [heard, setHeard] = useState("");
  const [recError, setRecError] = useState("");
  const { level, device, error, peak } = useMicLevel(on);
  const recRef = useRef<Recognition | null>(null);

  function toggle() {
    if (on) {
      recRef.current?.stop();
      recRef.current = null;
      setOn(false);
      return;
    }
    setHeard("");
    setRecError("");
    setOn(true);
    const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
    const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Ctor) return setRecError("이 브라우저는 음성 인식을 지원하지 않습니다. Chrome 또는 Edge에서 열어 주세요.");
    const rec = new Ctor();
    rec.lang = lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (e) => {
      let t = "";
      for (let i = 0; i < e.results.length; i++) t += e.results[i][0].transcript;
      setHeard(t.trim());
    };
    rec.onerror = (e) => {
      if (e.error === "not-allowed") setRecError("마이크 권한이 막혀 있습니다.");
      else if (e.error === "network") setRecError("음성 인식 서버에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.");
      else if (e.error !== "no-speech" && e.error !== "aborted") setRecError(`음성 인식 오류: ${e.error}`);
    };
    recRef.current = rec;
    rec.start();
  }

  const ok = peak > 0.08;
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-dashed border-neutral-300 p-4 text-sm dark:border-neutral-700">
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={toggle}
          disabled={disabled}
          className="rounded-lg border border-neutral-300 px-3 py-1.5 font-medium disabled:opacity-40 dark:border-neutral-700"
        >
          {on ? "테스트 끝내기" : "🎙 마이크 테스트"}
        </button>
        {on && <LevelBar level={level} />}
        {on && device && <span className="text-neutral-500">{device}</span>}
      </div>
      {on && (
        <ul className="space-y-1 text-neutral-600 dark:text-neutral-400">
          <li>{error ? `✕ ${error}` : ok ? "✓ 소리가 들어옵니다" : "… 아무 말이나 해 보세요 (초록 막대가 움직이면 정상)"}</li>
          <li>
            {recError
              ? `✕ ${recError}`
              : heard
                ? `✓ 인식된 말: “${heard}”`
                : "… 말한 내용이 여기에 글자로 나오면 음성 인식도 정상입니다"}
          </li>
        </ul>
      )}
    </div>
  );
}
