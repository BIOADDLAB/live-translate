import LiveTranslator from "@/components/LiveTranslator";

export default function Home() {
  return (
    <main className="flex min-h-screen flex-col bg-neutral-50 text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100">
      <LiveTranslator />
    </main>
  );
}
