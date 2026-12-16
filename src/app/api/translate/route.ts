import Anthropic from "@anthropic-ai/sdk";

import { OUTPUT_LANGUAGES, isOutputLanguage } from "@/lib/languages";

export const runtime = "nodejs";

// 문장 번역: 정확도 위주로 Claude Opus 5.5 (CLAUDE_MODEL 로 변경)
// 동시통역: 속도가 중요해 Claude Haiku 5.5 (CLAUDE_LIVE_MODEL 로 변경)
const MODEL = process.env.CLAUDE_MODEL || "claude-opus-5-5";
const LIVE_MODEL = process.env.CLAUDE_LIVE_MODEL || "claude-haiku-5-5";
// 서버 측 거절 fallback 을 지원하는 모델 (Haiku 5.5 는 지원하지 않는다)
const FALLBACK_MODELS = new Set(["claude-opus-5-5", "claude-sonnet-5-5", "claude-opus-5", "claude-fable-5-2", "claude-fable-5-1"]);

// 고정된 지시문 (요청마다 바뀌는 내용은 user 메시지에 둔다)
const SYSTEM = `You are a professional real-time interpreter.
You receive one spoken sentence (from speech recognition, so it may contain recognition errors or missing punctuation) and must translate it into the requested target language.
- Output ONLY the translation of the new sentence. No quotes, notes, explanations, or the original text.
- Keep the speaker's meaning, tone and politeness level. Use natural spoken style.
- Use the previous sentences only as context to resolve pronouns, terms and names; do not translate them again.
- If a glossary is given, always use its terms.
- Keep names, numbers and units accurate. If the sentence is already in the target language, output it unchanged.`;

// 동시통역: 말하는 도중의 짧은 구절이 들어온다
const LIVE_SYSTEM = `You are a simultaneous interpreter. Speech arrives in short fragments while the speaker is still talking (from speech recognition, so expect missing punctuation and recognition errors).
Translate ONLY the new fragment into the requested target language so that it continues naturally after the translation already spoken.
- Output only the translation of the new fragment: no quotes, notes, or repeats of earlier fragments.
- The fragment may be an incomplete sentence; translate it as a natural spoken chunk without inventing the rest.
- Keep it short and easy to listen to. If a glossary is given, always use its terms.
- If the fragment is only a filler sound (um, uh, 음, 어), output nothing.`;

// 화면에 보이지 않는 문자 (BOM · 폭 없는 공백 · 제어 문자 등)
const INVISIBLE = /[\p{Cf}\p{Cc}\p{Co}\p{Cs}]/gu;

const client = new Anthropic(); // ANTHROPIC_API_KEY (또는 ant auth login 프로필)을 자동으로 읽는다

type Body = { text?: unknown; target?: unknown; context?: unknown; glossary?: unknown; mode?: unknown; previousTranslation?: unknown };

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as Body;
  const text = typeof body.text === "string" ? body.text.trim().slice(0, 2000) : "";
  if (!text) return Response.json({ error: "번역할 문장이 없습니다." }, { status: 400 });
  if (!isOutputLanguage(body.target)) return Response.json({ error: "지원하지 않는 번역 언어입니다." }, { status: 400 });
  const targetName = OUTPUT_LANGUAGES.find((l) => l.code === body.target)!.en;
  const context = Array.isArray(body.context) ? body.context.filter((c) => typeof c === "string").slice(-4) : [];
  const glossary = typeof body.glossary === "string" ? body.glossary.trim().slice(0, 2000) : "";
  const live = body.mode === "live";
  const model = live ? LIVE_MODEL : MODEL;
  const previousTranslation = live && typeof body.previousTranslation === "string" ? body.previousTranslation.slice(-600) : "";

  const userContent = [
    `Target language: ${targetName}`,
    glossary && `Glossary (source = target):\n${glossary}`,
    context.length > 0 && `${live ? "Previous fragments" : "Previous sentences"} (context only):\n${context.join("\n")}`,
    previousTranslation && `Translation already spoken:\n${previousTranslation}`,
    `${live ? "New fragment" : "New sentence"} to translate:\n${text}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  const encoder = new TextEncoder();
  const send = (controller: ReadableStreamDefaultController, obj: unknown) =>
    controller.enqueue(encoder.encode(JSON.stringify(obj) + "\n"));

  // 줄 단위 JSON 으로 번역 글자를 흘려 보낸다: {"t":"delta","v":"…"} … {"t":"done", 사용량}
  const stream = new ReadableStream({
    async start(controller) {
      try {
        const fallback = FALLBACK_MODELS.has(model);
        // 아주 짧은 문장에서 가끔 보이지 않는 문자(BOM 등)만 길게 나오는 경우가 있다 →
        // 보이지 않는 문자는 걸러 내고, 그런 문자만 이어지면 끊고 한 번 다시 번역한다
        for (let attempt = 0; attempt < 2; attempt++) {
          const s = client.beta.messages.stream({
            model,
            max_tokens: 2000,
            // 실시간 통역이라 생각은 최소로 (최신 모델은 thinking 을 끌 수 없어 effort 로 조절)
            output_config: { effort: (live ? "low" : "medium") as "low" | "medium" },
            // 거절(refusal) 시 서버가 다른 모델로 자동 재시도 (지원 모델만)
            ...(fallback ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
            system: live ? LIVE_SYSTEM : SYSTEM,
            messages: [{ role: "user", content: userContent }],
          });
          let visible = 0;
          let junk = 0;
          let broken = false;
          for await (const event of s) {
            if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
              const raw = event.delta.text;
              const clean = raw.replace(INVISIBLE, "");
              junk = clean ? 0 : junk + raw.length;
              if (clean) {
                visible += clean.length;
                send(controller, { t: "delta", v: clean });
              }
              if (junk > 8 && visible === 0) {
                broken = true;
                s.abort();
                break;
              }
            }
          }
          if (broken || visible === 0) {
            if (attempt === 0 && !live) continue; // 한 번 다시
            if (visible === 0 && !live) send(controller, { t: "error", v: "번역하지 못했습니다. 다시 말씀해 주세요." });
            break;
          }
          const final = await s.finalMessage();
          if (final.stop_reason === "refusal") send(controller, { t: "error", v: "이 문장은 번역하지 못했습니다." });
          break;
        }
        send(controller, { t: "done" });
      } catch (e) {
        console.error("[translate]", e);
        let message = "번역 중 오류가 발생했습니다.";
        if (e instanceof Anthropic.AuthenticationError) message = "Claude API 키가 없거나 잘못되었습니다. (.env.local 의 ANTHROPIC_API_KEY)";
        else if (e instanceof Anthropic.RateLimitError) message = "요청이 많아 잠시 제한되었습니다. 잠시 후 다시 시도해 주세요.";
        else if (e instanceof Anthropic.APIError) message = `Claude API 오류 (${e.status}): ${e.message}`;
        else if (e instanceof Error && /api ?key|auth/i.test(e.message)) message = "Claude API 키가 설정되어 있지 않습니다. (.env.local 의 ANTHROPIC_API_KEY)";
        send(controller, { t: "error", v: message });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" } });
}
