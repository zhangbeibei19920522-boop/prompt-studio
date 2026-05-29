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
})
