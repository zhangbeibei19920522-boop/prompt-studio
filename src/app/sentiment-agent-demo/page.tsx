import { Bot } from "lucide-react"

import { SentimentAgentPanel } from "@/components/sentiment-agent/sentiment-agent-panel"
import { authorizeSentimentDemoToken } from "@/lib/sentiment-agent/demo-auth"

interface SentimentAgentDemoPageProps {
  searchParams: Promise<{
    token?: string
  }>
}

function DemoAccessMessage({ title, message }: { title: string; message: string }) {
  return (
    <main className="min-h-screen bg-stone-50 px-4 py-10 text-zinc-950">
      <section className="mx-auto flex min-h-[70vh] max-w-xl flex-col justify-center">
        <div className="rounded-lg border border-zinc-200 bg-white p-6 shadow-sm">
          <div className="flex items-center gap-2 text-sm font-medium text-zinc-500">
            <Bot className="size-4" />
            Sentiment analysis Agent
          </div>
          <h1 className="mt-3 text-2xl font-semibold">{title}</h1>
          <p className="mt-3 text-sm leading-6 text-zinc-600">{message}</p>
        </div>
      </section>
    </main>
  )
}

export default async function SentimentAgentDemoPage({ searchParams }: SentimentAgentDemoPageProps) {
  const { token } = await searchParams
  const auth = authorizeSentimentDemoToken(token)

  if (!auth.ok) {
    return (
      <DemoAccessMessage
        title={auth.status === 503 ? "Demo is not configured" : "Demo access required"}
        message={auth.error}
      />
    )
  }

  return (
    <main className="min-h-screen bg-stone-50 px-4 py-5 text-zinc-950">
      <SentimentAgentPanel
        projectName="Sentiment Agent Demo"
        apiBasePath="/api/sentiment-agent-demo"
        demoToken={token}
      />
    </main>
  )
}
