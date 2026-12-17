import { describe, expect, it } from "vitest"

import {
  SENTIMENT_METRIC_BUNDLES,
  SENTIMENT_METRIC_CATALOG,
  SENTIMENT_METRIC_IDS,
  formatMetricCatalogForPrompt,
  formatMetricValue,
  isKnownMetricId,
  metricBundle,
  metricValueKind,
} from "@/lib/sentiment-agent/metric-catalog"

describe("sentiment metric catalog (single source of truth)", () => {
  it("treats every catalogued id as known", () => {
    for (const entry of SENTIMENT_METRIC_CATALOG) {
      expect(isKnownMetricId(entry.id)).toBe(true)
    }
  })

  it("does not contain duplicate ids", () => {
    const ids = SENTIMENT_METRIC_CATALOG.map((entry) => entry.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it("keeps every bundled metric id in the catalog", () => {
    for (const [bundle, ids] of Object.entries(SENTIMENT_METRIC_BUNDLES)) {
      for (const id of ids) {
        expect(SENTIMENT_METRIC_IDS.has(id))
          .toBe(true)
        if (!SENTIMENT_METRIC_IDS.has(id)) {
          throw new Error(`bundle "${bundle}" references unknown metric id "${id}"`)
        }
      }
    }
  })

  it("returns a copy from metricBundle so callers cannot mutate the source", () => {
    const overview = metricBundle("overview")
    overview.push("hacked_metric")
    expect(metricBundle("overview")).not.toContain("hacked_metric")
  })

  it("renders every metric id in the prompt-formatted catalog", () => {
    const prompt = formatMetricCatalogForPrompt()
    for (const entry of SENTIMENT_METRIC_CATALOG) {
      expect(prompt).toContain(entry.id)
    }
  })
})

describe("metricValueKind (display-type single source of truth)", () => {
  it("classifies rate / seconds / score / count", () => {
    expect(metricValueKind("agent_frt_breach_rate")).toBe("rate")
    expect(metricValueKind("negative_rate")).toBe("rate")
    expect(metricValueKind("agent_overall_compliance_rate")).toBe("rate")
    expect(metricValueKind("frt_avg_response_time_seconds")).toBe("seconds")
    expect(metricValueKind("agent_service_quality_avg")).toBe("score")
    expect(metricValueKind("conversation_count")).toBe("count")
  })
})

describe("formatMetricValue", () => {
  it("shows ratio metrics as percentages (0.125 → 12.5%)", () => {
    expect(formatMetricValue(0.125, "agent_frt_breach_rate")).toBe("12.5%")
    expect(formatMetricValue(0.023, "agent_frt_breach_rate")).toBe("2.3%")
  })

  it("shows seconds metrics with 秒", () => {
    expect(formatMetricValue(13.9, "frt_avg_response_time_seconds")).toBe("13.9 秒")
  })

  it("shows score metrics as-is and counts as integers", () => {
    expect(formatMetricValue(82, "agent_service_quality_avg")).toBe("82")
    expect(formatMetricValue(136, "conversation_count")).toBe("136")
  })

  it("returns 暂无 for null / non-finite", () => {
    expect(formatMetricValue(null, "agent_frt_breach_rate")).toBe("暂无")
  })
})
