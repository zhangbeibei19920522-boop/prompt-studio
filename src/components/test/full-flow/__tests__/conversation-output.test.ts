import {
  parseConversationOutput,
  parseExpectedConversationOutput,
  prependOnlineBotInitialMessages,
} from "@/components/test/full-flow/conversation-output"

describe("conversation output parsing", () => {
  it("prepends valid saved Online Bot opening messages to expected turns", () => {
    const expectedTurns = [{ role: "user" as const, content: "I need help" }]

    expect(prependOnlineBotInitialMessages(expectedTurns, {
      generationJobId: "job-1",
      onlineBotInitialMessages: ["Welcome", "How can I help?"],
    })).toEqual([
      { role: "assistant", content: "Welcome", initialMessage: true },
      { role: "assistant", content: "How can I help?", initialMessage: true },
      { role: "user", content: "I need help" },
    ])
  })

  it("reuses matching leading assistant openings without duplicating them", () => {
    const expectedTurns = [
      { role: "assistant" as const, content: "Welcome" },
      { role: "assistant" as const, content: "How can I help?" },
      { role: "user" as const, content: "I need help" },
    ]

    const turns = prependOnlineBotInitialMessages(expectedTurns, {
      onlineBotInitialMessages: ["Welcome", "How can I help?"],
    })

    expect(turns).toEqual([
      { role: "assistant", content: "Welcome", initialMessage: true },
      { role: "assistant", content: "How can I help?", initialMessage: true },
      { role: "user", content: "I need help" },
    ])
    expect(turns.filter((turn) => turn.content === "Welcome")).toHaveLength(1)
    expect(turns.filter((turn) => turn.content === "How can I help?")).toHaveLength(1)
  })

  it("keeps a parsed matching assistant reply after the user as a separate turn", () => {
    const turns = prependOnlineBotInitialMessages(
      parseExpectedConversationOutput("User: Hello\nAssistant:", "Assistant: Welcome"),
      { onlineBotInitialMessages: ["Welcome"] }
    )

    expect(turns).toEqual([
      { role: "assistant", content: "Welcome", initialMessage: true },
      { role: "user", content: "Hello" },
      { role: "assistant", content: "Welcome" },
    ])
    expect(turns.filter((turn) => turn.content === "Welcome")).toHaveLength(2)
  })

  it("does not reuse a matching assistant suffix after the first user turn", () => {
    const turns = prependOnlineBotInitialMessages(
      [
        { role: "assistant", content: "Welcome" },
        { role: "user", content: "I need help" },
        { role: "assistant", content: "How can I help?" },
      ],
      { onlineBotInitialMessages: ["Welcome", "How can I help?"] }
    )

    expect(turns).toEqual([
      { role: "assistant", content: "Welcome", initialMessage: true },
      { role: "assistant", content: "How can I help?", initialMessage: true },
      { role: "user", content: "I need help" },
      { role: "assistant", content: "How can I help?" },
    ])
    expect(turns.filter((turn) => turn.content === "Welcome")).toHaveLength(1)
    expect(turns.filter((turn) => turn.content === "How can I help?")).toHaveLength(2)
  })

  it.each([
    undefined,
    null,
    "invalid",
    { onlineBotInitialMessages: "Welcome" },
    { onlineBotInitialMessages: ["", "   ", 42, null] },
  ])("ignores malformed or blank Online Bot opening metadata %#", (metadata) => {
    const expectedTurns = [{ role: "user" as const, content: "I need help" }]

    expect(prependOnlineBotInitialMessages(expectedTurns, metadata)).toEqual(expectedTurns)
  })

  it("shows the successful LiveKit attempt's marked opening and excludes prior attempt diagnostics", () => {
    const turns = parseConversationOutput("User: hello\nAssistant: answer", "hello", {
      onlineBotTurns: [
        { role: "assistant", content: "stale greeting", initialMessage: true, attempt: 1 },
        { role: "user", content: "hello", attempt: 1 },
        { role: "assistant", content: "partial", attempt: 1 },
        { role: "assistant", content: "current greeting", initialMessage: true, attempt: 2 },
        { role: "user", content: "hello", attempt: 2 },
        { role: "assistant", content: "answer", attempt: 2 },
      ],
    })

    expect(turns).toEqual([
      { role: "assistant", content: "current greeting", initialMessage: true },
      { role: "user", content: "hello" },
      { role: "assistant", content: "answer" },
    ])
  })
  it("hides suspicious explanatory intents and routing error assistant text", () => {
    const turns = parseConversationOutput(
      '[ROUTING_ERROR] 未找到 intent "50dB，数据来自实验室 1kHz 单频噪声环境实测。" 对应的 Prompt',
      "这个手机运行时噪音多大？",
      {
        actualIntent: "50dB，数据来自实验室 1kHz 单频噪声环境实测。",
        routingSteps: [
          {
            turnIndex: 0,
            userInput: "这个手机运行时噪音多大？",
            actualIntent: "50dB，数据来自实验室 1kHz 单频噪声环境实测。",
            matchedPromptId: null,
            matchedPromptTitle: null,
            actualReply:
              '[ROUTING_ERROR] 未找到 intent "50dB，数据来自实验室 1kHz 单频噪声环境实测。" 对应的 Prompt',
          },
        ],
      }
    )

    expect(turns).toEqual([
      {
        role: "user",
        content: "这个手机运行时噪音多大？",
      },
    ])
  })

  it("wraps plain expected output into a user and assistant conversation", () => {
    const turns = parseExpectedConversationOutput(
      "我想寄修一下手机。",
      "好的，请问您的手机是哪一款？比如 Find X8 Pro。"
    )

    expect(turns).toEqual([
      {
        role: "user",
        content: "我想寄修一下手机。",
      },
      {
        role: "assistant",
        content: "好的，请问您的手机是哪一款？比如 Find X8 Pro。",
      },
    ])
  })

  it("parses labeled multi-turn expected output as a full conversation", () => {
    const turns = parseExpectedConversationOutput(
      "User: 我想寄修一下手机。\nAssistant:\nUser: Find X9。\nAssistant:",
      "User: 我想寄修一下手机。\nAssistant: 好的，请问您的手机是哪一款？比如 Find X8 Pro。\nUser: Find X9。\nAssistant: Find X9 有 Find X9 Pro 卫星通信版、Find X9 Pro 和 Find X9 三款，您选哪一款？"
    )

    expect(turns).toEqual([
      {
        role: "user",
        content: "我想寄修一下手机。",
      },
      {
        role: "assistant",
        content: "好的，请问您的手机是哪一款？比如 Find X8 Pro。",
      },
      {
        role: "user",
        content: "Find X9。",
      },
      {
        role: "assistant",
        content: "Find X9 有 Find X9 Pro 卫星通信版、Find X9 Pro 和 Find X9 三款，您选哪一款？",
      },
    ])
  })

  it("extracts assistant intent badges from expected output transcripts", () => {
    const turns = parseExpectedConversationOutput(
      "User: 我想寄修一下手机。\nAssistant:\nUser: 地址没问题。\nAssistant:",
      "User: 我想寄修一下手机。\nAssistant: P-JX\n好的，请问您的手机是哪一款？比如 Find X8 Pro。\nUser: 地址没问题。\nAssistant: P-JX\n好的，已为您下单成功，稍后会收到短信。"
    )

    expect(turns).toEqual([
      {
        role: "user",
        content: "我想寄修一下手机。",
      },
      {
        role: "assistant",
        intent: "P-JX",
        content: "好的，请问您的手机是哪一款？比如 Find X8 Pro。",
      },
      {
        role: "user",
        content: "地址没问题。",
      },
      {
        role: "assistant",
        intent: "P-JX",
        content: "好的，已为您下单成功，稍后会收到短信。",
      },
    ])
  })

  it("extracts stage badges from expected output transcripts", () => {
    const turns = parseExpectedConversationOutput(
      "User: My refrigerator is not cooling.\nAssistant:",
      "User: My refrigerator is not cooling.\nAssistant: [STAGE: P-RF_Refrigerator_Troubleshooting]\nCould you share the model number?"
    )

    expect(turns).toEqual([
      {
        role: "user",
        content: "My refrigerator is not cooling.",
      },
      {
        role: "assistant",
        stageName: "P-RF_Refrigerator_Troubleshooting",
        content: "Could you share the model number?",
      },
    ])
  })

  it("combines user turns from input with assistant-only expected transcripts", () => {
    const turns = parseExpectedConversationOutput(
      "User: My refrigerator is not cooling.\nAssistant:\nUser: It is model HRF-266.\nAssistant:",
      "Assistant: [SOURCE: Hisense Refrigerator Knowledge | Q: My refrigerator is not cooling.]\nPlease share the model number.\nAssistant: [SOURCE: Hisense Refrigerator Knowledge | Q: How do I set the refrigerator temperature?]\nPlease check whether the temperature setting is correct."
    )

    expect(turns).toEqual([
      {
        role: "user",
        content: "My refrigerator is not cooling.",
      },
      {
        role: "assistant",
        sourceName: "Hisense Refrigerator Knowledge",
        sourceQuestion: "My refrigerator is not cooling.",
        content: "Please share the model number.",
      },
      {
        role: "user",
        content: "It is model HRF-266.",
      },
      {
        role: "assistant",
        sourceName: "Hisense Refrigerator Knowledge",
        sourceQuestion: "How do I set the refrigerator temperature?",
        content: "Please check whether the temperature setting is correct.",
      },
    ])
  })

  it("combines user turns with source-marked expected replies that omit assistant labels", () => {
    const turns = parseExpectedConversationOutput(
      "User: How do I know when to change the water filter?\nAssistant:\nUser: The model is HRF266N6CSE1.\nAssistant:\nUser: Thanks, just wanted to confirm the timing.\nAssistant:\nUser: That's all.\nAssistant:",
      "[SOURCE: Hisense Refrigerator Knowledge | Q: How do I know when to change the water filter?]\nMay first ask for the model because the user's initial question did not include it.\n[SOURCE: Hisense Refrigerator Knowledge | Q: How often should I replace the water filter?]\nThe water filter usually need to be replaced every 6 months.\n[SOURCE: Hisense Refrigerator Knowledge | Q: How often should I replace the water filter?]\nThe water filter usually need to be replaced every 6 months.\n[SOURCE: Hisense Refrigerator Knowledge | Q: How often should I replace the water filter?]\nA brief polite closing is acceptable after confirming the replacement interval."
    )

    expect(turns).toEqual([
      {
        role: "user",
        content: "How do I know when to change the water filter?",
      },
      {
        role: "assistant",
        sourceName: "Hisense Refrigerator Knowledge",
        sourceQuestion: "How do I know when to change the water filter?",
        content: "May first ask for the model because the user's initial question did not include it.",
      },
      {
        role: "user",
        content: "The model is HRF266N6CSE1.",
      },
      {
        role: "assistant",
        sourceName: "Hisense Refrigerator Knowledge",
        sourceQuestion: "How often should I replace the water filter?",
        content: "The water filter usually need to be replaced every 6 months.",
      },
      {
        role: "user",
        content: "Thanks, just wanted to confirm the timing.",
      },
      {
        role: "assistant",
        sourceName: "Hisense Refrigerator Knowledge",
        sourceQuestion: "How often should I replace the water filter?",
        content: "The water filter usually need to be replaced every 6 months.",
      },
      {
        role: "user",
        content: "That's all.",
      },
      {
        role: "assistant",
        sourceName: "Hisense Refrigerator Knowledge",
        sourceQuestion: "How often should I replace the water filter?",
        content: "A brief polite closing is acceptable after confirming the replacement interval.",
      },
    ])
  })

  it("extracts source badges from expected output transcripts", () => {
    const turns = parseExpectedConversationOutput(
      "User: My refrigerator is not cooling.\nAssistant:",
      "Assistant: [SOURCE: Hisense Refrigerator Knowledge | Q: My refrigerator is not cooling.]\nPlease share the model number."
    )

    expect(turns).toEqual([
      {
        role: "user",
        content: "My refrigerator is not cooling.",
      },
      {
        role: "assistant",
        sourceName: "Hisense Refrigerator Knowledge",
        sourceQuestion: "My refrigerator is not cooling.",
        content: "Please share the model number.",
      },
    ])
  })

  it("separates knowledge sources and business rule markers in expected replies", () => {
    const turns = parseExpectedConversationOutput(
      "User: What freezer range should I use for HRF266N6CSE1?\nAssistant:",
      "Assistant: [SOURCE: model-spec | Q: What is the Temperature range of freezer for model HRF266N6CSE1?] [RULE: 澄清 Model / Product 规则]\nKeep the freezer between -11 F and 5 F."
    )

    expect(turns).toEqual([
      {
        role: "user",
        content: "What freezer range should I use for HRF266N6CSE1?",
      },
      {
        role: "assistant",
        sourceName: "model-spec",
        sourceQuestion: "What is the Temperature range of freezer for model HRF266N6CSE1?",
        sourceReferences: [
          {
            name: "model-spec",
            question: "What is the Temperature range of freezer for model HRF266N6CSE1?",
          },
        ],
        ruleNames: ["澄清 Model / Product 规则"],
        content: "Keep the freezer between -11 F and 5 F.",
      },
    ])
  })

  it("treats legacy business rule markdown source markers as rule badges", () => {
    const turns = parseExpectedConversationOutput(
      "User: What freezer range should I use for HRF266N6CSE1?\nAssistant:",
      "Assistant: [SOURCE: model-spec | Q: What is the Temperature range of freezer for model HRF266N6CSE1?] [SOURCE: Hisense US refrigerator业务逻辑.md | Q: 澄清 Model / Product 规则]\nKeep the freezer between -11 F and 5 F."
    )

    expect(turns).toEqual([
      {
        role: "user",
        content: "What freezer range should I use for HRF266N6CSE1?",
      },
      {
        role: "assistant",
        sourceName: "model-spec",
        sourceQuestion: "What is the Temperature range of freezer for model HRF266N6CSE1?",
        sourceReferences: [
          {
            name: "model-spec",
            question: "What is the Temperature range of freezer for model HRF266N6CSE1?",
          },
        ],
        ruleNames: ["澄清 Model / Product 规则"],
        content: "Keep the freezer between -11 F and 5 F.",
      },
    ])
  })

  it("uses structured online bot turns with stage metadata when present", () => {
    const turns = parseConversationOutput(
      "Assistant: fallback",
      "No picture",
      {
        onlineBotTurns: [
          {
            role: "assistant",
            content: "Opening greeting",
            messageId: "message-opening",
            stageName: "G",
            masterQuestion: "enter_llm",
          },
          {
            role: "user",
            content: "No picture",
          },
          {
            role: "assistant",
            content: "Please share the model number.",
            messageId: "message-1",
            stageName: "P-TV_Cdmtv_Model_Number_Precheck",
            sceneName: "TV_Cdmtv_Model_Number_Precheck",
            masterQuestion: "enter_llm",
          },
        ],
      }
    )

    expect(turns).toEqual([
      {
        role: "assistant",
        content: "Opening greeting",
        messageId: "message-opening",
        stageName: "G",
        masterQuestion: "enter_llm",
      },
      {
        role: "user",
        content: "No picture",
      },
      {
        role: "assistant",
        content: "Please share the model number.",
        messageId: "message-1",
        stageName: "P-TV_Cdmtv_Model_Number_Precheck",
        sceneName: "TV_Cdmtv_Model_Number_Precheck",
        masterQuestion: "enter_llm",
      },
    ])
  })
})
