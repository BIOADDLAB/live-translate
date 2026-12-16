import type { Metadata } from "next";
import { Cormorant_Garamond, Noto_Sans_KR } from "next/font/google";
import "./globals.css";

const body = Noto_Sans_KR({ variable: "--font-body", weight: ["300", "400", "500", "700"], subsets: ["latin"] });
// 영문 표기(LIVE INTERPRETER)용 세리프 — 위아르 로고 · 영문 카피 느낌
const display = Cormorant_Garamond({ variable: "--font-display-face", weight: ["500"], subsets: ["latin"] });

export const metadata: Metadata = {
  title: "위아르 실시간 통역",
  description: "말하면 바로 번역된 목소리와 자막이 나오는 실시간 통역 서비스",
  // 태블릿 홈 화면에 추가해 앱처럼 쓰기
  appleWebApp: { capable: true, title: "위아르 통역", statusBarStyle: "default" },
  icons: { icon: "/icons/icon-192.png", apple: "/icons/apple-touch-icon.png" },
};

export const viewport = { themeColor: "#f4f1ec" };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="ko"
      className={`${body.variable} ${display.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        {children}
        {/* 앱 설치(홈 화면 추가)용 서비스워커 등록 */}
        <script dangerouslySetInnerHTML={{ __html: `if("serviceWorker" in navigator)window.addEventListener("load",()=>navigator.serviceWorker.register("/sw.js").catch(()=>{}))` }} />
      </body>
    </html>
  );
}
