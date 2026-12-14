// 번역(출력) 언어 13개 - gpt-realtime-translate 가 지원하는 13개와 같게 맞춰 두 방식에서 같이 쓴다.
// code: ISO 639-1 (OpenAI 세션) · speech: 브라우저 음성 인식/합성 언어 태그 · en: Claude 지시문용 영어 이름
export const OUTPUT_LANGUAGES = [
  { code: "ko", label: "한국어", speech: "ko-KR", en: "Korean" },
  { code: "en", label: "영어", speech: "en-US", en: "English" },
  { code: "ja", label: "일본어", speech: "ja-JP", en: "Japanese" },
  { code: "zh", label: "중국어", speech: "zh-CN", en: "Chinese (Simplified)" },
  { code: "es", label: "스페인어", speech: "es-ES", en: "Spanish" },
  { code: "fr", label: "프랑스어", speech: "fr-FR", en: "French" },
  { code: "de", label: "독일어", speech: "de-DE", en: "German" },
  { code: "it", label: "이탈리아어", speech: "it-IT", en: "Italian" },
  { code: "pt", label: "포르투갈어", speech: "pt-BR", en: "Portuguese" },
  { code: "ru", label: "러시아어", speech: "ru-RU", en: "Russian" },
  { code: "hi", label: "힌디어", speech: "hi-IN", en: "Hindi" },
  { code: "id", label: "인도네시아어", speech: "id-ID", en: "Indonesian" },
  { code: "vi", label: "베트남어", speech: "vi-VN", en: "Vietnamese" },
] as const;

export type OutputLanguage = (typeof OUTPUT_LANGUAGES)[number]["code"];

export const isOutputLanguage = (v: unknown): v is OutputLanguage =>
  typeof v === "string" && OUTPUT_LANGUAGES.some((l) => l.code === v);

export const langOf = (code: OutputLanguage) => OUTPUT_LANGUAGES.find((l) => l.code === code)!;

// OpenAI 가격표(developers.openai.com/api/docs/pricing) 기준 gpt-realtime-translate 예상 비용
export const USD_PER_MINUTE = 0.034;

// Claude 공식 가격 (100만 토큰당 입력 / 출력 USD)
export const CLAUDE_PRICES: Record<string, [number, number]> = {
  "claude-opus-5-5": [4, 20],
  "claude-sonnet-5-5": [2, 10],
  "claude-haiku-5-5": [0.1, 0.5],
};
