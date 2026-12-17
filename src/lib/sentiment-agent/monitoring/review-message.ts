import type { AiProvider, ChatMessage } from "@/types/ai"

import { formatMetricValue, metricValueKind } from "@/lib/sentiment-agent/metric-catalog"
import type { WatchRecord } from "@/lib/sentiment-agent/data-store/watches-store"
import type { ReviewResult, ReviewTrend } from "./review"

/** 趋势的中文标签——honest：方向由代码定，不让 LLM 改写。 */
const TREND_LABEL: Record<ReviewTrend, string> = {
  improved: "改善",
  worsened: "恶化",
  flat: "基本持平",
  unknown: "暂无法判断",
}

/** 与代码判定方向相反的词，出现即视为 LLM 粉饰/篡改方向，回退模板。 */
const CONTRARY_WORDS: Record<ReviewTrend, string[]> = {
  improved: ["恶化", "变差", "退步", "下滑", "更差"],
  worsened: ["改善", "变好", "好转", "进步", "提升", "优化"],
  flat: ["改善", "恶化", "大幅", "显著", "明显"],
  unknown: [],
}

const NUMBER_PATTERN = /(-?\d+(?:\.\d+)?)/g
const NUMBER_TOLERANCE_RATIO = 0.05
const NUMBER_TOLERANCE_MIN = 0.5

function round1(value: number): number {
  return Math.round(value * 10) / 10
}

/** 代码算好的"已核实事实"——回写消息只允许陈述这些数字。 */
export interface VerifiedReviewFacts {
  targetName: string
  metricLabel: string
  metricId: string
  baselineValue: number | null
  currentValue: number | null
  changePercentAbs: number | null
  trend: ReviewTrend
  trendLabel: string
}

export function buildVerifiedFacts(watch: WatchRecord, review: ReviewResult): VerifiedReviewFacts {
  return {
    targetName: watch.targetName,
    metricLabel: watch.metricLabel || watch.metric,
    metricId: watch.metric,
    baselineValue: review.baselineValue,
    currentValue: review.value,
    changePercentAbs: review.changePercent === null ? null : Math.abs(Math.round(review.changePercent * 100)),
    trend: review.trend,
    trendLabel: TREND_LABEL[review.trend],
  }
}

/** 确定性模板文案——honest 的兜底，数字与方向零失真。 */
export function renderTemplateMessage(facts: VerifiedReviewFacts): string {
  const { targetName, metricLabel, baselineValue, currentValue, trendLabel, changePercentAbs } = facts
  if (baselineValue === null || currentValue === null) {
    return `${targetName} 的${metricLabel}本次复查${trendLabel}：缺少可对比的数据。`
  }
  const base = formatMetricValue(baselineValue, facts.metricId)
  const curr = formatMetricValue(currentValue, facts.metricId)
  const magnitude = changePercentAbs !== null && facts.trend !== "flat" ? `（${changePercentAbs}%）` : ""
  return `${targetName} 的${metricLabel}从 ${base} 变为 ${curr}，${trendLabel}${magnitude}。`
}

/**
 * 复查区间脚注——代码定死、点明这是演示历史数据。
 * 在 grounding 校验之后追加，故其中的日期数字不参与、也不会破坏数字校验。
 */
function reviewWindowFootnote(review: ReviewResult): string {
  const start = review.windowStart?.slice(5, 10)
  const end = review.windowEnd?.slice(5, 10)
  if (!start || !end) return ""
  return `\n\n— 复查区间 ${start}~${end}（演示历史数据）`
}

/** 所有允许出现在文案里的数字（已核实事实 + 由它们如实推导出的合法近似）。 */
function allowedNumbers(facts: VerifiedReviewFacts): number[] {
  const nums: number[] = []
  const isRate = metricValueKind(facts.metricId) === "rate"
  const pushWithApprox = (value: number) => {
    // 原值、一位小数、整数约数都算合法（如 13.883 → 13.9 →「约 14」）。
    nums.push(value, round1(value), Math.round(value))
    // rate 指标：值以 0–1 ratio 存储，但文案按百分比说（0.125→12.5%）。
    // 把 ×100 形式也列入白名单，让 LLM 说「12.5%」「约 13%」「降了 10 个百分点」都能匹配。
    if (isRate && Math.abs(value) <= 1) {
      const pct = value * 100
      nums.push(pct, round1(pct), Math.round(pct))
    }
  }
  if (facts.baselineValue !== null) pushWithApprox(facts.baselineValue)
  if (facts.currentValue !== null) pushWithApprox(facts.currentValue)
  if (facts.changePercentAbs !== null) {
    nums.push(facts.changePercentAbs, Math.round(facts.changePercentAbs))
  }
  // 差值（降/升了多少）是对同一事实的如实复述，允许出现（rate 同样含其百分点差）。
  if (facts.baselineValue !== null && facts.currentValue !== null) {
    pushWithApprox(Math.abs(facts.baselineValue - facts.currentValue))
  }
  return nums
}

function numberMatchesFact(value: number, facts: number[]): boolean {
  return facts.some((fact) => {
    const tolerance = Math.max(NUMBER_TOLERANCE_MIN, Math.abs(fact) * NUMBER_TOLERANCE_RATIO)
    return Math.abs(value - fact) <= tolerance
  })
}

/**
 * 校验 LLM 文案是否忠于事实：
 * ① 文案里每个数字都必须能在已核实事实里匹配（容差内）——否则视为编造。
 * ② 不得出现与代码判定方向相反的词——否则视为篡改方向。
 * 任一不过返回 false → 调用方回退模板。
 */
export function isMessageGrounded(message: string, facts: VerifiedReviewFacts): boolean {
  const allowed = allowedNumbers(facts)
  for (const match of message.matchAll(NUMBER_PATTERN)) {
    const value = Number(match[1])
    if (!Number.isFinite(value)) continue
    if (!numberMatchesFact(value, allowed)) return false
  }
  for (const word of CONTRARY_WORDS[facts.trend]) {
    if (message.includes(word)) return false
  }
  return true
}

function buildPolishMessages(facts: VerifiedReviewFacts, template: string): ChatMessage[] {
  return [
    {
      role: "system",
      content: [
        "你是主管的客服质量监控助手。之前主管让你持续盯一个坐席的指标，现在你完成了一次复查，要用自然、口语化的一两句话向主管汇报——像同事随口说一句进展，而不是念报表。",
        "写法：",
        "- 自然开口，例如「跟进了一下…」「复查了…」，点明这是主动盯出来的结果。",
        "- 用给定数字说清从多少变到多少；可以加一句简短中肯的解读（如「改善明显」「需要关注」），但不许夸张、不加感叹号。",
        "诚实底线（违反会被丢弃，必须遵守）：",
        `- 趋势方向只能是「${facts.trendLabel}」，绝不能美化或淡化（恶化就说恶化，不许说成波动/略有变化）。`,
        "- 数字以给定值为准，可用约数（如「12.5%」说成「约 12%」、「13.9 秒」说成「约 14 秒」），但不得编造、夸大或写出与给定值矛盾的数字。比率类指标请按百分比说（如 12.5%），不要写成 0.125。",
        "- 不要编造变化的原因或具体建议，你只知道数字变化本身。",
      ].join("\n"),
    },
    {
      role: "user",
      content: [
        "本次复查的已核实事实（JSON）：",
        JSON.stringify({
          监控对象: facts.targetName,
          指标: facts.metricLabel,
          基线值: facts.baselineValue === null ? null : formatMetricValue(facts.baselineValue, facts.metricId),
          当前值: facts.currentValue === null ? null : formatMetricValue(facts.currentValue, facts.metricId),
          变化幅度百分比: facts.changePercentAbs,
          趋势: facts.trendLabel,
        }),
        "",
        `平实版本供参考（你要写得比它更自然，但数字和方向不能变）：${template}`,
      ].join("\n"),
    },
  ]
}

/**
 * 生成复查回写消息：代码定死数字与趋势方向，LLM 仅润色措辞。
 * LLM 不可用 / 编造数字 / 篡改方向 → 回退确定性模板。honest 由架构保证。
 */
export async function composeReviewMessage(
  watch: WatchRecord,
  review: ReviewResult,
  options: { provider?: AiProvider; abortSignal?: AbortSignal } = {}
): Promise<{ message: string; source: "llm" | "template"; facts: VerifiedReviewFacts }> {
  const facts = buildVerifiedFacts(watch, review)
  const template = renderTemplateMessage(facts)
  const footnote = reviewWindowFootnote(review)

  // 趋势 unknown 或无 provider：直接用模板，不冒润色风险。
  if (!options.provider || review.trend === "unknown") {
    return { message: template + footnote, source: "template", facts }
  }

  try {
    const polished = await options.provider.chat(buildPolishMessages(facts, template), {
      temperature: 0.4,
      maxTokens: 200,
      signal: options.abortSignal,
    })
    const text = polished?.trim()
    if (text && isMessageGrounded(text, facts)) {
      return { message: text + footnote, source: "llm", facts }
    }
  } catch {
    // 落到模板兜底
  }
  return { message: template + footnote, source: "template", facts }
}
