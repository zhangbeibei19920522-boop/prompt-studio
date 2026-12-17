import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import { ConversationPanel } from "@/components/test/full-flow/conversation-panel"

describe("ConversationPanel", () => {
  it("marks an initial turn as a bot opening without changing its role or other badges", () => {
    const html = renderToStaticMarkup(
      <ConversationPanel
        title="Expected Conversation"
        turns={[
          {
            role: "assistant",
            content: "Welcome. How can I help?",
            initialMessage: true,
            stageName: "Greeting",
          },
        ]}
      />
    )

    expect(html).toContain("Bot opening")
    expect(html).toContain("Assistant")
    expect(html).toContain("text-emerald-700 bg-emerald-100")
    expect(html).toContain("Stage: Greeting")
  })
})
