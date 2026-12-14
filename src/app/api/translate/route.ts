import Anthropic from "@anthropic-ai/sdk";

import { OUTPUT_LANGUAGES, isOutputLanguage } from "@/lib/languages";

export const runtime = "nodejs";

// 기본은 Claude Opus 5.5. 비용을 낮추려면 .env.local 에 CLAUDE_MODEL=claude-haiku-5-5 등으로 바꾼다.
const MODEL = process.env.CLAUDE_MODEL || "claude-opus-5-5";

// 고정된 지시문 (요청마다 바뀌는 내용은 user 메시지에 둔다)
const SYSTEM = `You are a professional real-time interpreter.
You receive one spoken sentence (from speech recognition, so it may contain recognition errors or missing punctuation) and must translate it into the requested target language.
- Output ONLY the translation of the new sentence. No quotes, notes, explanations, or the original text.
- Keep the speaker's meaning, tone and politeness level. Use natural spoken style.
- Use the previous sentences only as context to resolve pronouns, terms and names; do not translate them again.
- If a glossary is given, always use its terms.
- Keep names, numbers and units accurate. If the sentence is already in the target language, output it unchanged.`;

const client = new Anthropic(); // ANTHROPIC_API_KEY (또는 ant auth login 프로필)을 자동으로 읽는다

type Body = { text?: unknown; target?: unknown; context?: unknown; glossary?: unknown };

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as Body;
  const text = typeof body.text === "string" ? body.text.trim().slice(0, 2000) : "";
  if (!text) return Response.json({ error: "번역할 문장이 없습니다." }, { status: 400 });
  if (!isOutputLanguage(body.target)) return Response.json({ error: "지원하지 않는 번역 언어입니다." }, { status: 400 });
  const targetName = OUTPUT_LANGUAGES.find((l) => l.code === body.target)!.en;
  const context = Array.isArray(body.context) ? body.context.filter((c) => typeof c === "string").slice(-4) : [];
  const glossary = typeof body.glossary === "string" ? body.glossary.trim().slice(0, 2000) : "";

  const userContent = [
    `Target language: ${targetName}`,
    glossary && `Glossary (source = target):\n${glossary}`,
    context.length > 0 && `Previous sentences (context only):\n${context.join("\n")}`,
    `New sentence to translate:\n${text}`,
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
        const s = client.beta.messages.stream({
          model: MODEL,
          max_tokens: 2000,
          // 실시간 통역이라 생각은 최소로 (Opus 5.5 는 thinking 을 끌 수 없어 effort 로 조절)
          output_config: { effort: "low" },
          // 거절(refusal) 시 서버가 다른 모델로 자동 재시도
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
          system: SYSTEM,
          messages: [{ role: "user", content: userContent }],
        });
        for await (const event of s) {
          if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
            send(controller, { t: "delta", v: event.delta.text });
          }
        }
        const final = await s.finalMessage();
        if (final.stop_reason === "refusal") send(controller, { t: "error", v: "이 문장은 번역하지 못했습니다." });
        send(controller, {
          t: "done",
          model: final.model,
          input: final.usage.input_tokens,
          output: final.usage.output_tokens,
        });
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
