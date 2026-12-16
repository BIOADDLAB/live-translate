import type { MetadataRoute } from "next";

// 태블릿 홈 화면에 「앱 설치」 — 주소창 없이 전체 화면으로 열린다
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "위아르 실시간 통역",
    short_name: "위아르 통역",
    description: "위아르여성의원 실시간 음성 통역",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "any",
    background_color: "#f4f1ec",
    theme_color: "#f4f1ec",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
