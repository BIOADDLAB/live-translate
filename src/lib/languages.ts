// gpt-realtime-translate 출력(번역) 언어 13개 - OpenAI Realtime 번역 가이드 기준.
// 코드 표기는 문서 예시("es")와 같은 ISO 639-1 형식으로 맞췄다.
export const OUTPUT_LANGUAGES = [
  { code: "ko", label: "한국어" },
  { code: "en", label: "영어" },
  { code: "ja", label: "일본어" },
  { code: "zh", label: "중국어" },
  { code: "es", label: "스페인어" },
  { code: "fr", label: "프랑스어" },
  { code: "de", label: "독일어" },
  { code: "it", label: "이탈리아어" },
  { code: "pt", label: "포르투갈어" },
  { code: "ru", label: "러시아어" },
  { code: "hi", label: "힌디어" },
  { code: "id", label: "인도네시아어" },
  { code: "vi", label: "베트남어" },
] as const;

export type OutputLanguage = (typeof OUTPUT_LANGUAGES)[number]["code"];

export const isOutputLanguage = (v: unknown): v is OutputLanguage =>
  typeof v === "string" && OUTPUT_LANGUAGES.some((l) => l.code === v);

// OpenAI 가격표(developers.openai.com/api/docs/pricing) 기준 gpt-realtime-translate 예상 비용
export const USD_PER_MINUTE = 0.034;
