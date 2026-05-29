import { describe, expect, it } from "vitest"

import {
  SENTIMENT_METRIC_BUNDLES,
  SENTIMENT_METRIC_CATALOG,
  SENTIMENT_METRIC_IDS,
  formatMetricCatalogForPrompt,
  isKnownMetricId,
  metricBundle,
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
