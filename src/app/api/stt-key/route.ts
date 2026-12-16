// Soniox 실시간 음성 인식용 임시 키 발급 (프로젝트 키는 서버에만 두고, 브라우저에는 1분짜리 임시 키만 준다)
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  const key = process.env.SONIOX_API_KEY;
  if (!key) return Response.json({ error: "음성 인식 키(SONIOX_API_KEY)가 설정되어 있지 않습니다." }, { status: 500 });
  try {
    const res = await fetch("https://api.soniox.com/v1/auth/temporary-api-key", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ usage_type: "transcribe_websocket", expires_in_seconds: 60, max_session_duration_seconds: 3 * 60 * 60 }),
      cache: "no-store",
    });
    if (!res.ok) {
      console.error("[stt-key]", res.status, await res.text().catch(() => ""));
      return Response.json({ error: res.status === 401 ? "음성 인식 키가 잘못되었습니다." : "음성 인식을 시작하지 못했습니다." }, { status: 502 });
    }
    const data = (await res.json()) as { api_key: string; expires_at: string };
    return Response.json({ api_key: data.api_key }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("[stt-key]", e);
    return Response.json({ error: "음성 인식 서버에 연결하지 못했습니다." }, { status: 502 });
  }
}
