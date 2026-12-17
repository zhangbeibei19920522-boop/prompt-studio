import { normalizeToolQueryParams } from "@/lib/sentiment-agent/planner"
import type {
  NormalizeToolQueryParamsInput,
  ResolvedWindow,
} from "@/lib/sentiment-agent/planner"

const NOW = "2026-05-27T08:30:00+08:00"

function normalize(overrides: Partial<NormalizeToolQueryParamsInput> = {}) {
  return normalizeToolQueryParams({
    toolName: "query_metrics",
    rawInput: {},
    runtimeContext: {
      now: NOW,
      timezone: "Asia/Shanghai",
      defaultAccount: "hisensesentimentanalysis",
    },
    ...overrides,
  })
}

describe("normalizeToolQueryParams", () => {
  it("normalizes today agent-risk ranking into a ready query", () => {
    const result = normalize({
      rawInput: {
        time_expression: "today",
        metric_intent: "agent risk ranking",
        query_type: "ranking",
      },
    })

    expect(result.status).toBe("adjusted")
    if (result.status !== "adjusted" && result.status !== "ready") {
      throw new Error("expected ready planner result")
    }

    expect(result.resolvedInput).toMatchObject({
      window: {
        label: "today",
        start: "2026-05-27T00:00:00+08:00",
        end: NOW,
        timezone: "Asia/Shanghai",
        granularity: "none",
      },
      scope: {
        account: "hisensesentimentanalysis",
        team: null,
        agent: null,
      },
      query_type: "ranking",
      metrics: [
        "agent_negative_rate",
        "agent_service_quality_avg",
        "agent_frt_breach_rate",
        "agent_unresolved_rate",
      ],
      freshness: "realtime",
      limit: 20,
    })
    expect(result.assumptions).toContain("未指定客户线，使用默认 account: hisensesentimentanalysis")
    expect(result.warnings).toEqual([])
  })

  it("generates yesterday same-time comparison for today queries", () => {
    const result = normalize({
      rawInput: {
        time_expression: "today",
        comparison_expression: "和昨天比",
        metric_intent: "overview",
      },
    })

    expect(result.status).toBe("adjusted")
    if (result.status !== "adjusted" && result.status !== "ready") {
      throw new Error("expected ready planner result")
    }

    expect(result.resolvedInput.comparison_window).toEqual({
      label: "previous_day_same_time",
      start: "2026-05-26T00:00:00+08:00",
      end: "2026-05-26T08:30:00+08:00",
      timezone: "Asia/Shanghai",
      granularity: "none",
    })
    expect(result.resolvedInput.query_type).toBe("comparison")
  })

  it("inherits previous context when follow-up asks why Bob is high", () => {
    const lastWindow: ResolvedWindow = {
      label: "today",
      start: "2026-05-27T00:00:00+08:00",
      end: NOW,
      timezone: "Asia/Shanghai",
      granularity: "none",
    }

    const result = normalize({
      rawInput: {
        scope_expression: "Bob",
        metric_intent: "why high",
        query_type: "breakdown",
      },
      runtimeContext: {
        now: NOW,
        timezone: "Asia/Shanghai",
        defaultAccount: "hisensesentimentanalysis",
        threadContext: {
          lastWindow,
          lastScope: {
            account: "hisensesentimentanalysis",
            team: null,
            agent: null,
          },
          lastMetricIntent: "agent risk ranking",
        },
      },
    })

    expect(result.status).toBe("ready")
    if (result.status !== "adjusted" && result.status !== "ready") {
      throw new Error("expected ready planner result")
    }

    expect(result.resolvedInput.window).toEqual(lastWindow)
    expect(result.resolvedInput.scope).toEqual({
      account: "hisensesentimentanalysis",
      team: null,
      agent: "Bob",
    })
    expect(result.resolvedInput.query_type).toBe("breakdown")
    expect(result.resolvedInput.metrics).toEqual([
      "agent_negative_rate",
      "top_root_causes",
      "negative_trigger_turns",
      "service_failure_stage",
      "agent_frt_breach_rate",
    ])
    expect(result.assumptions).toContain("追问未指定时间窗口，继承上一轮 window: today")
  })

  it("does not inherit comparison window without an explicit comparison follow-up", () => {
    const lastWindow: ResolvedWindow = {
      label: "today",
      start: "2026-05-27T00:00:00+08:00",
      end: NOW,
      timezone: "Asia/Shanghai",
      granularity: "none",
    }
    const lastComparisonWindow: ResolvedWindow = {
      label: "previous_day_same_time",
      start: "2026-05-26T00:00:00+08:00",
      end: "2026-05-26T08:30:00+08:00",
      timezone: "Asia/Shanghai",
      granularity: "none",
    }

    const result = normalize({
      rawInput: {
        scope_expression: "Bob",
        metric_intent: "why high",
        query_type: "breakdown",
      },
      runtimeContext: {
        now: NOW,
        timezone: "Asia/Shanghai",
        defaultAccount: "hisensesentimentanalysis",
        threadContext: {
          lastWindow,
          lastComparisonWindow,
          lastScope: {
            account: "hisensesentimentanalysis",
            team: null,
            agent: null,
          },
        },
      },
    })

    expect(result.status).toBe("ready")
    if (result.status !== "adjusted" && result.status !== "ready") {
      throw new Error("expected ready planner result")
    }

    expect(result.resolvedInput.comparison_window).toBeUndefined()
    expect(result.resolvedInput.query_type).toBe("breakdown")
  })

  it("inherits the previous agent when a follow-up omits the object", () => {
    const lastWindow: ResolvedWindow = {
      label: "today",
      start: "2026-05-27T00:00:00+08:00",
      end: NOW,
      timezone: "Asia/Shanghai",
      granularity: "none",
    }

    const result = normalize({
      rawInput: {
        metric_intent: "为什么高",
        query_type: "breakdown",
      },
      runtimeContext: {
        now: NOW,
        timezone: "Asia/Shanghai",
        defaultAccount: "hisensesentimentanalysis",
        threadContext: {
          lastWindow,
          lastScope: {
            account: "hisensesentimentanalysis",
            team: null,
            agent: "Bob",
          },
        },
      },
    })

    expect(result.status).toBe("ready")
    if (result.status !== "adjusted" && result.status !== "ready") {
      throw new Error("expected ready planner result")
    }

    expect(result.resolvedInput.scope).toEqual({
      account: "hisensesentimentanalysis",
      team: null,
      agent: "Bob",
    })
    expect(result.resolvedInput.query_type).toBe("breakdown")
  })

  it("resolves pronouns from the previous generic focus entity", () => {
    const lastWindow: ResolvedWindow = {
      label: "last_15_days",
      start: "2026-05-12T00:00:00+08:00",
      end: NOW,
      timezone: "Asia/Shanghai",
      granularity: "day",
    }

    const result = normalize({
      rawInput: {
        metric_intent: "team lookup",
        query_type: "breakdown",
      },
      runtimeContext: {
        now: NOW,
        timezone: "Asia/Shanghai",
        defaultAccount: "hisensesentimentanalysis",
        currentQuestion: "他属于哪个 team？",
        threadContext: {
          lastWindow,
          lastScope: {
            account: "hisensesentimentanalysis",
            team: null,
            agent: null,
          },
          focusEntity: {
            type: "agent",
            name: "Bowen Monique",
            source: "tool_result",
            confidence: 0.9,
          },
          mentionedEntities: [
            {
              type: "agent",
              name: "Bowen Monique",
              attributes: { rank: 1, team: "Unassigned" },
            },
          ],
          lastResultSet: {
            type: "ranking",
            primaryEntityType: "agent",
            items: [
              {
                rank: 1,
                entity: {
                  type: "agent",
                  name: "Bowen Monique",
                  attributes: { team: "Unassigned" },
                },
              },
            ],
          },
        },
      },
    })

    expect(result.status).toBe("ready")
    if (result.status !== "adjusted" && result.status !== "ready") {
      throw new Error("expected ready planner result")
    }

    expect(result.resolvedInput.scope).toEqual({
      account: "hisensesentimentanalysis",
      team: null,
      agent: "Bowen Monique",
    })
    expect(result.assumptions).toContain("指代对象继承上一轮焦点对象：Bowen Monique")
  })

  it("resolves known account names from scope_expression instead of treating them as agents", () => {
    const result = normalize({
      rawInput: {
        time_expression: "today",
        scope_expression: "tcltvus",
        metric_intent: "overview",
      },
    })

    expect(result.status).toBe("ready")
    if (result.status !== "adjusted" && result.status !== "ready") {
      throw new Error("expected ready planner result")
    }

    expect(result.resolvedInput.scope).toEqual({
      account: "tcltvus",
      team: null,
      agent: null,
    })
  })

  it("maps recent seven day trend to a day-granularity timeseries", () => {
    const result = normalize({
      rawInput: {
        time_expression: "最近 7 天",
        metric_intent: "最近趋势",
        query_type: "timeseries",
      },
    })

    expect(result.status).toBe("adjusted")
    if (result.status !== "adjusted" && result.status !== "ready") {
      throw new Error("expected ready planner result")
    }

    expect(result.resolvedInput.window).toEqual({
      label: "last_7_days",
      start: "2026-05-20T08:30:00+08:00",
      end: NOW,
      timezone: "Asia/Shanghai",
      granularity: "day",
    })
    expect(result.resolvedInput.query_type).toBe("timeseries")
    expect(result.resolvedInput.metrics).toEqual([
      "negative_rate",
      "service_quality_avg",
      "frt_sla_compliance_rate",
    ])
    expect(result.resolvedInput.freshness).toBe("cache_first")
  })

  it("defaults unspecified metric queries to the past 15 days", () => {
    const result = normalize({
      rawInput: {
        query_type: "ranking",
        metrics: ["negative_rate"],
      },
    })

    expect(result.status).toBe("adjusted")
    if (result.status !== "adjusted" && result.status !== "ready") {
      throw new Error("expected ready planner result")
    }

    expect(result.resolvedInput.window).toEqual({
      label: "last_15_days",
      start: "2026-05-12T00:00:00+08:00",
      end: NOW,
      timezone: "Asia/Shanghai",
      granularity: "day",
    })
    expect(result.resolvedInput.freshness).toBe("cache_first")
    expect(result.assumptions).toContain("未指定时间窗口，默认使用过去 15 天")
  })

  it("keeps an LLM-resolved window instead of re-parsing the time expression", () => {
    const result = normalize({
      rawInput: {
        window: {
          label: "yesterday",
          start: "2026-05-26T00:00:00+08:00",
          end: "2026-05-27T00:00:00+08:00",
          timezone: "Asia/Shanghai",
          granularity: "none",
        },
        query_type: "overview",
        metrics: ["active_agent_count", "conversation_count"],
      },
    })

    expect(result.status).toBe("adjusted")
    if (result.status !== "adjusted" && result.status !== "ready") {
      throw new Error("expected ready planner result")
    }

    expect(result.resolvedInput.window).toEqual({
      label: "yesterday",
      start: "2026-05-26T00:00:00+08:00",
      end: "2026-05-27T00:00:00+08:00",
      timezone: "Asia/Shanghai",
      granularity: "none",
    })
    expect(result.resolvedInput.metrics).toEqual(["active_agent_count", "conversation_count"])
    expect(result.resolvedInput.freshness).toBe("historical")
  })

  it("uses the available data asset window for known agent count when no time window is needed", () => {
    const result = normalize({
      rawInput: {
        query_type: "overview",
        metrics: ["known_agent_count"],
      },
    })

    expect(result.status).toBe("adjusted")
    if (result.status !== "adjusted" && result.status !== "ready") {
      throw new Error("expected ready planner result")
    }

    expect(result.resolvedInput.window).toEqual({
      label: "all_available",
      start: "",
      end: "",
      timezone: "Asia/Shanghai",
      granularity: "none",
    })
    expect(result.resolvedInput.metrics).toEqual(["known_agent_count"])
    expect(result.resolvedInput.freshness).toBe("cache_first")
    expect(result.assumptions).toContain("未指定时间窗口，按当前已清洗数据资产范围查询")
  })

  it("returns needs_clarification when account cannot be resolved", () => {
    const result = normalize({
      rawInput: {
        time_expression: "today",
        metric_intent: "overview",
      },
      runtimeContext: {
        now: NOW,
        timezone: "Asia/Shanghai",
      },
    })

    expect(result).toEqual({
      status: "needs_clarification",
      reason: "missing_account",
      missingFields: ["account"],
      clarificationQuestion: "你想查看哪个客户线的数据？",
      userMessage: "当前问题缺少客户线，暂时无法确定查询范围。请指定 account，或配置默认客户线后再查询。",
    })
  })

  it("recognises FRT keywords in the user question and switches to the frtRisk bundle", () => {
    const result = normalize({
      rawInput: {
        time_expression: "last 15 days",
        query_type: "ranking",
        metrics: [
          "agent_frt_breach_rate",
          "frt_avg_response_time_seconds",
          "agent_negative_rate",
          "agent_service_quality_avg",
        ],
      },
      runtimeContext: {
        now: NOW,
        timezone: "Asia/Shanghai",
        defaultAccount: "hisensesentimentanalysis",
        currentQuestion: "哪个坐席的首响最长？",
      },
    })

    if (result.status !== "ready" && result.status !== "adjusted") {
      throw new Error(`expected ready planner result, got ${result.status}`)
    }
    expect(result.resolvedInput.metrics).toEqual([
      "agent_frt_breach_rate",
      "frt_avg_response_time_seconds",
      "agent_negative_rate",
      "agent_service_quality_avg",
    ])
    expect(result.resolvedInput.query_type).toBe("ranking")
  })

  it("rejects metrics ids that are not in the catalog", () => {
    const result = normalize({
      rawInput: {
        time_expression: "today",
        query_type: "ranking",
        metrics: ["agent_super_invented_metric"],
      },
    })
    expect(result.status).toBe("unsupported")
    if (result.status !== "unsupported") throw new Error("expected unsupported")
    expect(result.userMessage).toContain("未识别的指标 id")
  })

  it("falls back to a sensible bundle when LLM omits metrics for a known query_type", () => {
    const result = normalize({
      rawInput: {
        time_expression: "today",
        query_type: "ranking",
      },
    })
    if (result.status !== "ready" && result.status !== "adjusted") {
      throw new Error(`expected ready planner result, got ${result.status}`)
    }
    expect(result.resolvedInput.metrics[0]).toBe("agent_negative_rate")
  })

  it("resets last-turn agent focus when LLM sets topic_reset=true", () => {
    const result = normalize({
      rawInput: {
        time_expression: "last 15 days",
        query_type: "ranking",
        metrics: ["agent_frt_breach_rate", "frt_avg_response_time_seconds"],
        topic_reset: true,
      },
      runtimeContext: {
        now: NOW,
        timezone: "Asia/Shanghai",
        defaultAccount: "hisensesentimentanalysis",
        currentQuestion: "我问的是首响最长的坐席",
        threadContext: {
          lastScope: {
            account: "hisensesentimentanalysis",
            team: null,
            agent: "Bowen Monique",
          },
          focusEntity: {
            type: "agent",
            name: "Bowen Monique",
          },
        },
      },
    })

    if (result.status !== "ready" && result.status !== "adjusted") {
      throw new Error(`expected ready planner result, got ${result.status}`)
    }
    expect(result.resolvedInput.scope.agent).toBeNull()
    expect(result.resolvedInput.scope.account).toBe("hisensesentimentanalysis")
    expect(result.assumptions).toEqual(
      expect.arrayContaining([
        expect.stringContaining("topic_reset=true"),
      ])
    )
  })

  it("does not reset focus when LLM omits topic_reset on a normal follow-up", () => {
    const result = normalize({
      rawInput: {
        time_expression: "last 15 days",
        metric_intent: "team lookup",
      },
      runtimeContext: {
        now: NOW,
        timezone: "Asia/Shanghai",
        defaultAccount: "hisensesentimentanalysis",
        currentQuestion: "他属于哪个 team？",
        threadContext: {
          lastScope: {
            account: "hisensesentimentanalysis",
            team: null,
            agent: "Bowen Monique",
          },
          focusEntity: {
            type: "agent",
            name: "Bowen Monique",
          },
        },
      },
    })

    if (result.status !== "ready" && result.status !== "adjusted") {
      throw new Error(`expected ready planner result, got ${result.status}`)
    }
    expect(result.resolvedInput.scope.agent).toBe("Bowen Monique")
  })

  it("clears last-turn agent focus for global today agent questions even without topic_reset", () => {
    const result = normalize({
      rawInput: {
        time_expression: "today",
        query_type: "overview",
        metrics: ["active_agent_count", "conversation_count"],
      },
      runtimeContext: {
        now: "2026-05-26T15:58:41+08:00",
        timezone: "Asia/Shanghai",
        defaultAccount: "hisensesentimentanalysis",
        currentQuestion: "今天有哪些坐席有对话？",
        threadContext: {
          lastScope: {
            account: "hisensesentimentanalysis",
            team: null,
            agent: "Allen Revaldo",
          },
          focusEntity: {
            type: "agent",
            name: "Allen Revaldo",
          },
        },
      },
    })

    if (result.status !== "ready" && result.status !== "adjusted") {
      throw new Error(`expected ready planner result, got ${result.status}`)
    }
    expect(result.resolvedInput.scope).toEqual({
      account: "hisensesentimentanalysis",
      team: null,
      agent: null,
    })
    expect(result.assumptions).toEqual(
      expect.arrayContaining([
        expect.stringContaining("Turn Contract"),
      ])
    )
  })

  it("clears last-turn agent focus for global compliance review questions", () => {
    const result = normalize({
      toolName: "query_conversations",
      rawInput: {
        time_expression: "last 15 days",
        query_type: "diagnosis",
        metrics: ["evidence_snippets", "negative_trigger_turns"],
      },
      runtimeContext: {
        now: "2026-05-26T15:58:41+08:00",
        timezone: "Asia/Shanghai",
        defaultAccount: "hisensesentimentanalysis",
        currentQuestion: "哪些坐席有违规发言，都说了些什么？",
        threadContext: {
          lastScope: {
            account: "hisensesentimentanalysis",
            team: null,
            agent: "Allen Revaldo",
          },
          focusEntity: {
            type: "agent",
            name: "Allen Revaldo",
          },
        },
      },
    })

    if (result.status !== "ready" && result.status !== "adjusted") {
      throw new Error(`expected ready planner result, got ${result.status}`)
    }
    expect(result.resolvedInput.scope.agent).toBeNull()
    expect(result.resolvedInput.query_type).toBe("diagnosis")
  })

  it("treats a structured agent filter as the canonical explicit agent scope", () => {
    const result = normalize({
      rawInput: {
        window: {
          label: "past_7_days",
          start: "2026-05-19T00:00:00+08:00",
          end: "2026-05-26T15:58:41+08:00",
          timezone: "Asia/Shanghai",
          granularity: "none",
        },
        query_type: "overview",
        metrics: ["agent_negative_rate", "conversation_count"],
        structured_filters: {
          agents: ["Allen Revaldo"],
        },
      },
      runtimeContext: {
        now: "2026-05-26T15:58:41+08:00",
        timezone: "Asia/Shanghai",
        defaultAccount: "hisensesentimentanalysis",
        currentQuestion: "过去 7 天 Allen 的负面率是多少？",
        threadContext: {
          lastScope: {
            account: "hisensesentimentanalysis",
            team: null,
            agent: "Berdugo Jhonatan",
          },
          focusEntity: {
            type: "agent",
            name: "Berdugo Jhonatan",
          },
        },
      },
    })

    if (result.status !== "ready" && result.status !== "adjusted") {
      throw new Error(`expected ready planner result, got ${result.status}`)
    }
    expect(result.resolvedInput.scope.agent).toBe("Allen Revaldo")
    expect(result.resolvedInput.structured_filters?.agents).toBeUndefined()
    expect(result.assumptions.join("\n")).toContain("canonical agent scope")
  })

  it("rejects conflicting explicit agent scopes instead of silently mixing subjects", () => {
    const result = normalize({
      rawInput: {
        window: {
          label: "past_7_days",
          start: "2026-05-19T00:00:00+08:00",
          end: "2026-05-26T15:58:41+08:00",
          timezone: "Asia/Shanghai",
          granularity: "none",
        },
        query_type: "overview",
        metrics: ["agent_negative_rate", "conversation_count"],
        scope: {
          agent: "Berdugo Jhonatan",
        },
        structured_filters: {
          agents: ["Allen Revaldo"],
        },
      },
      runtimeContext: {
        now: "2026-05-26T15:58:41+08:00",
        timezone: "Asia/Shanghai",
        defaultAccount: "hisensesentimentanalysis",
        currentQuestion: "过去 7 天 Allen 的负面率是多少？",
      },
    })

    expect(result.status).toBe("invalid")
    if (result.status !== "invalid") throw new Error("expected invalid planner result")
    expect(result.reason).toBe("conflicting_agent_scope")
    expect(result.userMessage).toContain("scope.agent")
    expect(result.userMessage).toContain("structured_filters.agents")
  })

  it("forwards sort: { metric, direction } verbatim when LLM provides it", () => {
    const result = normalize({
      rawInput: {
        time_expression: "today",
        query_type: "ranking",
        metrics: ["frt_avg_response_time_seconds", "agent_frt_breach_rate"],
        sort: { metric: "frt_avg_response_time_seconds", direction: "asc" },
      },
    })
    if (result.status !== "ready" && result.status !== "adjusted") throw new Error("expected ready")
    expect(result.resolvedInput.sort).toEqual({
      metric: "frt_avg_response_time_seconds",
      direction: "asc",
    })
  })

  it("corrects sort direction for explicit low-value ranking intent using metric metadata", () => {
    const result = normalize({
      rawInput: {
        time_expression: "today",
        query_type: "ranking",
        metrics: ["frt_avg_response_time_seconds"],
        sort: { metric: "frt_avg_response_time_seconds", direction: "desc" },
      },
      runtimeContext: {
        now: NOW,
        timezone: "Asia/Shanghai",
        defaultAccount: "hisensesentimentanalysis",
        currentQuestion: "哪个坐席首响最快？",
      },
    })

    if (result.status !== "ready" && result.status !== "adjusted") throw new Error("expected ready")
    expect(result.resolvedInput.sort).toEqual({
      metric: "frt_avg_response_time_seconds",
      direction: "asc",
    })
    expect(result.warnings.join("\n")).toContain("sort.direction")
    expect(result.warnings.join("\n")).toContain("polarity")
  })

  it("corrects sort direction for worst-quality ranking using higher-is-better polarity", () => {
    const result = normalize({
      rawInput: {
        time_expression: "today",
        query_type: "ranking",
        metrics: ["agent_service_quality_avg"],
        sort: { metric: "agent_service_quality_avg", direction: "desc" },
      },
      runtimeContext: {
        now: NOW,
        timezone: "Asia/Shanghai",
        defaultAccount: "hisensesentimentanalysis",
        currentQuestion: "服务质量最差的坐席是谁？",
      },
    })

    if (result.status !== "ready" && result.status !== "adjusted") throw new Error("expected ready")
    expect(result.resolvedInput.sort).toEqual({
      metric: "agent_service_quality_avg",
      direction: "asc",
    })
    expect(result.warnings.join("\n")).toContain("sort.direction")
    expect(result.warnings.join("\n")).toContain("polarity")
  })

  it("rejects sort.metric not in catalog", () => {
    const result = normalize({
      rawInput: {
        time_expression: "today",
        query_type: "ranking",
        metrics: ["agent_negative_rate"],
        sort: { metric: "made_up_metric", direction: "desc" },
      },
    })
    expect(result.status).toBe("unsupported")
    if (result.status !== "unsupported") throw new Error("expected unsupported")
    expect(result.userMessage).toContain("sort.metric 不在指标目录中")
  })

  it("ignores sort on query_conversations instead of rejecting a conversation-level field", () => {
    // query_conversations 底层固定按风险分排序，不消费 sort。
    // LLM 为「找最慢的一通」常带上会话级字段 first_response_time_seconds（不在聚合指标目录），
    // 过去会被误判 invalid_sort 而无法回答；现在应静默忽略、正常返回。
    const result = normalize({
      toolName: "query_conversations",
      rawInput: {
        time_expression: "last 15 days",
        query_type: "diagnosis",
        sort: { metric: "first_response_time_seconds", direction: "desc" },
      },
    })
    // 不再被 invalid_sort 拒绝（关键）；成功态可能是 ready 或 adjusted（用了默认 account）。
    expect(result.status === "ready" || result.status === "adjusted").toBe(true)
    if (result.status !== "ready" && result.status !== "adjusted") throw new Error("expected success")
    expect(result.resolvedInput.sort).toBeUndefined()
    expect(result.warnings.some((w) => w.includes("query_conversations 按风险分排序"))).toBe(true)
  })

  it("rejects sort.direction outside asc/desc", () => {
    const result = normalize({
      rawInput: {
        time_expression: "today",
        query_type: "ranking",
        metrics: ["agent_negative_rate"],
        sort: { metric: "agent_negative_rate", direction: "highest" as unknown as "asc" },
      },
    })
    expect(result.status).toBe("unsupported")
    if (result.status !== "unsupported") throw new Error("expected unsupported")
    expect(result.userMessage).toContain("sort.direction")
  })

  it("falls back to default sort (metrics[0], desc) when ranking has no sort", () => {
    const result = normalize({
      rawInput: {
        time_expression: "today",
        query_type: "ranking",
        metrics: ["agent_negative_rate"],
      },
    })
    if (result.status !== "ready" && result.status !== "adjusted") throw new Error("expected ready")
    expect(result.resolvedInput.sort).toEqual({
      metric: "agent_negative_rate",
      direction: "desc",
    })
  })

  it("forwards structured_filters.thresholds and rejects unknown metric", () => {
    const okay = normalize({
      rawInput: {
        time_expression: "today",
        query_type: "ranking",
        metrics: ["agent_negative_rate"],
        structured_filters: {
          thresholds: [{ metric: "conversation_count", op: "gte", value: 5 }],
        },
      },
    })
    if (okay.status !== "ready" && okay.status !== "adjusted") throw new Error("expected ready")
    expect(okay.resolvedInput.structured_filters?.thresholds).toEqual([
      { metric: "conversation_count", op: "gte", value: 5 },
    ])

    const rejected = normalize({
      rawInput: {
        time_expression: "today",
        query_type: "ranking",
        metrics: ["agent_negative_rate"],
        structured_filters: {
          thresholds: [{ metric: "made_up", op: "gte", value: 5 }],
        },
      },
    })
    expect(rejected.status).toBe("unsupported")
    if (rejected.status !== "unsupported") throw new Error("expected unsupported")
    expect(rejected.userMessage).toContain("未知 metric id")
  })

  it("accepts query_overrides.frt_breach_threshold_seconds within range", () => {
    const result = normalize({
      rawInput: {
        time_expression: "today",
        query_type: "ranking",
        metrics: ["agent_frt_breach_rate"],
        sort: { metric: "agent_frt_breach_rate", direction: "desc" },
        query_overrides: { frt_breach_threshold_seconds: 60 },
      },
    })
    if (result.status !== "ready" && result.status !== "adjusted") throw new Error("expected ready")
    expect(result.resolvedInput.query_overrides).toEqual({ frt_breach_threshold_seconds: 60 })
  })

  it("rejects query_overrides key not declared by current metrics", () => {
    const result = normalize({
      rawInput: {
        time_expression: "today",
        query_type: "ranking",
        metrics: ["agent_negative_rate"],
        sort: { metric: "agent_negative_rate", direction: "desc" },
        query_overrides: { frt_breach_threshold_seconds: 60 },
      },
    })
    expect(result.status).toBe("unsupported")
    if (result.status !== "unsupported") throw new Error("expected unsupported")
    expect(result.userMessage).toContain("不被当前 metrics 支持")
  })

  it("rejects query_overrides value out of declared range", () => {
    const tooSmall = normalize({
      rawInput: {
        time_expression: "today",
        query_type: "ranking",
        metrics: ["agent_frt_breach_rate"],
        sort: { metric: "agent_frt_breach_rate", direction: "desc" },
        query_overrides: { frt_breach_threshold_seconds: 0 },
      },
    })
    expect(tooSmall.status).toBe("unsupported")
    if (tooSmall.status !== "unsupported") throw new Error("expected unsupported")
    expect(tooSmall.userMessage).toContain("不能小于 1")

    const tooBig = normalize({
      rawInput: {
        time_expression: "today",
        query_type: "ranking",
        metrics: ["agent_frt_breach_rate"],
        sort: { metric: "agent_frt_breach_rate", direction: "desc" },
        query_overrides: { frt_breach_threshold_seconds: 99999 },
      },
    })
    expect(tooBig.status).toBe("unsupported")
    if (tooBig.status !== "unsupported") throw new Error("expected unsupported")
    expect(tooBig.userMessage).toContain("不能大于 3600")
  })

  it("rejects non-numeric query_overrides value", () => {
    const result = normalize({
      rawInput: {
        time_expression: "today",
        query_type: "ranking",
        metrics: ["agent_frt_breach_rate"],
        sort: { metric: "agent_frt_breach_rate", direction: "desc" },
        query_overrides: { frt_breach_threshold_seconds: "abc" as unknown as number },
      },
    })
    expect(result.status).toBe("unsupported")
    if (result.status !== "unsupported") throw new Error("expected unsupported")
    expect(result.userMessage).toContain("必须是数值")
  })
})
