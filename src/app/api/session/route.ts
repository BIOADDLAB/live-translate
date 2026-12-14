import { isOutputLanguage } from "@/lib/languages";

export const runtime = "nodejs";

// 브라우저가 OpenAI 와 직접 WebRTC 로 연결할 때 쓰는 1회용 키(client secret)를 서버에서 발급한다.
// 실제 API 키(OPENAI_API_KEY)는 서버에만 두고 브라우저로 보내지 않는다.
export async function POST(request: Request) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return Response.json({ error: "서버에 OPENAI_API_KEY 가 설정되어 있지 않습니다." }, { status: 500 });
  }

  const body = (await request.json().catch(() => ({}))) as { language?: unknown };
  if (!isOutputLanguage(body.language)) {
    return Response.json({ error: "지원하지 않는 번역 언어입니다." }, { status: 400 });
  }

  const response = await fetch("https://api.openai.com/v1/realtime/translations/client_secrets", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      session: {
        model: "gpt-realtime-translate",
        audio: {
          input: {
            // 원문 자막을 받기 위한 음성 인식
            transcription: { model: "gpt-realtime-whisper" },
            noise_reduction: { type: "near_field" },
          },
          output: { language: body.language },
        },
      },
    }),
  });

  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    const message = (data.error as { message?: string } | undefined)?.message ?? "OpenAI 세션을 만들지 못했습니다.";
    return Response.json({ error: message }, { status: response.status });
  }

  // 응답 형태가 문서마다 달라(value / client_secret.value) 둘 다 받는다
  const secret =
    (typeof data.value === "string" && data.value) ||
    ((data.client_secret as { value?: string } | undefined)?.value ?? "");
  if (!secret) return Response.json({ error: "1회용 키를 받지 못했습니다." }, { status: 502 });
  return Response.json({ clientSecret: secret });
}
