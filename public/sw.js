// 앱 설치 조건을 맞추기 위한 최소 서비스워커 (캐시하지 않고 항상 네트워크에서 받는다)
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {});
