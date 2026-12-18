"use client";

// Soniox 실시간 음성 인식 (브라우저 → WebSocket 으로 마이크 소리를 보내고 글자를 받는다)
// 문서: https://docs.soniox.com/stt/api-reference/websocket-api
// - 서버(/api/stt-key)에서 1분짜리 임시 키를 받아 연결한다 (프로젝트 키는 브라우저에 두지 않음)
// - 마이크 소리는 16kHz 16bit PCM 으로 보낸다
// - 문장 끝은 Soniox 가 판단해 "<end>" 토큰을 보내 준다 (endpoint detection)

const WS_URL = "wss://stt-rt.soniox.com/transcribe-websocket";
const MODEL = "stt-rt-v6";

export type SttHandlers = {
  /** 이번 문장에서 확정된 글 + 아직 바뀔 수 있는 글 */
  onText: (finalText: string, pendingText: string) => void;
  /** Soniox 가 문장이 끝났다고 판단 (확정된 문장 전체, 언어 자동 감지를 켰으면 그 문장의 언어) */
  onSentence: (text: string, lang?: string) => void;
  /** 소리 크기 0~1 */
  onLevel?: (level: number) => void;
  onError: (message: string) => void;
  /** 연결이 끝남 (멈춤 · 오류 · 시간 초과) */
  onClose: () => void;
};

// AudioWorklet: 마이크 소리를 Int16 PCM 으로 바꿔 약 100ms 단위로 넘긴다
const WORKLET = `
class PcmCapture extends AudioWorkletProcessor {
  constructor() { super(); this.size = Math.round(sampleRate / 10); this.buf = new Int16Array(this.size); this.n = 0; this.sum = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      const s = Math.max(-1, Math.min(1, ch[i]));
      this.sum += s * s;
      this.buf[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      if (this.n === this.size) {
        // 버퍼를 넘기면(transfer) 원래 배열은 비워지므로 크기는 따로 기억해 둔 값으로 새로 만든다
        this.port.postMessage({ pcm: this.buf.buffer, rms: Math.sqrt(this.sum / this.n) }, [this.buf.buffer]);
        this.buf = new Int16Array(this.size); this.n = 0; this.sum = 0;
      }
    }
    return true;
  }
}
registerProcessor("pcm-capture", PcmCapture);
`;

function errorText(type: string | undefined, code: number | undefined) {
  if (code === 401 || type === "unauthenticated") return "음성 인식 키가 잘못되었습니다.";
  if (code === 402 || type === "payment_required") return "음성 인식 사용 한도를 넘었습니다. (Soniox 결제 확인)";
  if (code === 408) return "한동안 소리가 없어 듣기를 멈췄습니다.";
  if (code === 429) return "요청이 많아 잠시 제한되었습니다. 잠시 후 다시 시도해 주세요.";
  return "음성 인식 중 오류가 발생했습니다. 다시 시도해 주세요.";
}

export class SonioxStream {
  private ws: WebSocket | null = null;
  private ctx: AudioContext | null = null;
  private media: MediaStream | null = null;
  private node: AudioWorkletNode | null = null;
  private ping: ReturnType<typeof setInterval> | null = null;
  private finalText = "";
  private langCount = new Map<string, number>(); // 이번 문장에서 확정된 글자의 언어별 수
  private closed = false;
  private languages: string[];

  /** language 가 배열(2개 이상)이면 그 언어들 중에서 문장마다 언어를 자동으로 알아낸다 */
  constructor(
    language: string | string[],
    private h: SttHandlers,
  ) {
    this.languages = Array.isArray(language) ? language : [language];
  }

  private sentenceLang() {
    let best: string | undefined;
    let max = 0;
    for (const [l, n] of this.langCount) {
      if (n > max) {
        best = l;
        max = n;
      }
    }
    return best;
  }

  /** 버튼을 누른 순간에 불러야 한다 (아이폰은 사용자 동작 안에서만 오디오를 켤 수 있음) */
  async start() {
    // 16kHz 로 바로 받는다 (지원 안 하는 브라우저는 기본값으로 받고 그 값을 알려 준다)
    let ctx: AudioContext;
    try {
      ctx = new AudioContext({ sampleRate: 16000 });
    } catch {
      ctx = new AudioContext();
    }
    this.ctx = ctx;
    void ctx.resume();
    try {
      const [media, key] = await Promise.all([
        navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } }),
        fetch("/api/stt-key", { method: "POST" }).then(async (r) => {
          const d = (await r.json().catch(() => ({}))) as { api_key?: string; error?: string };
          if (!r.ok || !d.api_key) throw new Error(d.error || "음성 인식을 시작하지 못했습니다.");
          return d.api_key;
        }),
      ]);
      if (this.closed) return media.getTracks().forEach((t) => t.stop());
      this.media = media;

      const url = URL.createObjectURL(new Blob([WORKLET], { type: "application/javascript" }));
      await ctx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      await ctx.resume();

      const ws = new WebSocket(WS_URL, ["soniox-api-key", key]);
      ws.binaryType = "arraybuffer";
      this.ws = ws;
      ws.onopen = () => {
        ws.send(
          JSON.stringify({
            model: MODEL,
            audio_format: "pcm_s16le",
            sample_rate: ctx.sampleRate,
            num_channels: 1,
            language_hints: this.languages,
            language_hints_strict: true,
            // 두 언어 이상이면 토큰마다 언어를 알려 준다 (한국어 ↔ 중국어 자동 전환)
            enable_language_identification: this.languages.length > 1,
            enable_endpoint_detection: true,
            max_endpoint_delay_ms: 1000,
          }),
        );
        // 마이크 → 워클릿 → WebSocket
        const node = new AudioWorkletNode(ctx, "pcm-capture");
        node.port.onmessage = (e: MessageEvent<{ pcm: ArrayBuffer; rms: number }>) => {
          this.h.onLevel?.(Math.min(1, e.data.rms * 4));
          if (ws.readyState === WebSocket.OPEN) ws.send(e.data.pcm);
        };
        ctx.createMediaStreamSource(media).connect(node);
        this.node = node;
        this.ping = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ type: "keepalive" })), 10000);
      };
      ws.onmessage = (e) => {
        if (typeof e.data !== "string") return;
        const msg = JSON.parse(e.data) as {
          tokens?: { text: string; is_final: boolean; language?: string }[];
          finished?: boolean;
          error_code?: number;
          error_type?: string;
          error_message?: string;
        };
        if (msg.error_code) {
          console.error("[soniox]", msg.error_code, msg.error_type, msg.error_message);
          this.h.onError(errorText(msg.error_type, msg.error_code));
          return;
        }
        let pending = "";
        for (const t of msg.tokens ?? []) {
          if (t.text === "<end>" || t.text === "<fin>") {
            const s = this.finalText.trim();
            const lang = this.sentenceLang();
            this.finalText = "";
            this.langCount.clear();
            if (s) this.h.onSentence(s, lang);
            continue;
          }
          if (t.is_final) {
            this.finalText += t.text;
            if (t.language) this.langCount.set(t.language, (this.langCount.get(t.language) ?? 0) + t.text.trim().length);
          }
          else pending += t.text;
        }
        this.h.onText(this.finalText.trim(), pending.trim());
      };
      ws.onerror = () => this.h.onError("음성 인식 서버에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.");
      ws.onclose = () => this.cleanup();
    } catch (e) {
      const name = e instanceof DOMException ? e.name : "";
      this.h.onError(
        name === "NotAllowedError"
          ? "마이크 권한이 없습니다. 마이크를 허용한 뒤 다시 시도해 주세요."
          : name === "NotFoundError"
            ? "연결된 마이크가 없습니다."
            : e instanceof Error && e.message
              ? e.message
              : "음성 인식을 시작하지 못했습니다.",
      );
      this.cleanup();
    }
  }

  /** 지금까지 말한 것을 바로 확정 (「지금 번역」) */
  finalize() {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: "finalize" }));
  }

  /** 듣기를 끝낸다. 남은 소리를 마저 받아 적은 뒤 연결이 닫힌다 */
  stop() {
    this.stopMic();
    const ws = this.ws;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send("");
      setTimeout(() => ws.readyState !== WebSocket.CLOSED && ws.close(), 3000);
    } else {
      this.cleanup();
    }
  }

  /** 남은 글을 기다리지 않고 바로 끊는다 */
  abort() {
    this.ws?.close();
    this.cleanup();
  }

  private stopMic() {
    this.node?.disconnect();
    this.node = null;
    this.media?.getTracks().forEach((t) => t.stop());
    this.media = null;
    if (this.ping) clearInterval(this.ping);
    this.ping = null;
  }

  private cleanup() {
    if (this.closed) return;
    this.closed = true;
    this.stopMic();
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
    // 끝나기 전에 확정된 글이 남아 있으면 문장으로 넘긴다
    const rest = this.finalText.trim();
    const lang = this.sentenceLang();
    this.finalText = "";
    this.langCount.clear();
    if (rest) this.h.onSentence(rest, lang);
    this.h.onClose();
  }
}
