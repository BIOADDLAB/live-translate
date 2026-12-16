import Shell from "@/components/Shell";
import { authEnabled } from "@/lib/session";

export default function Home() {
  return (
    <main className="flex min-h-screen flex-col bg-bg text-ink">
      <Shell showLogout={authEnabled()} />
    </main>
  );
}
