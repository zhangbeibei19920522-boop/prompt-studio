import type { ToolDataRequest } from "@/lib/sentiment-agent/runtime"

const DATA_REQUEST_EMAIL = "Albert@cicada-speech.com"
const DATA_REQUEST_NOTE = "请尽量提供样例文件、字段字典、接口文档或可访问的数据源。"

const DATA_REQUEST_CATALOG: Record<string, string> = {
  conversation_metrics: "会话列表数据，包含 conversation_id、时间、坐席、团队、客户线、情绪分、质量分",
  conversation_list: "会话列表数据，包含 conversation_id、会话时间、客户线、坐席、团队、会话标题、情绪标签、情绪分、质量分、FRT",
  conversation_detail: "会话详情数据，包含 conversation_id、逐轮发言角色、发言时间、发言文本",
  evidence_snippets: "会话证据片段，包含 conversation_id、turn_id、脱敏片段、证据类型和关联指标",
  frt_report: "FRT 报表数据，包含 SLA 达标率、平均 FRT、超时会话数",
  agent_frt_report: "坐席级 FRT 报表数据，包含坐席平均 FRT、坐席超时率、坐席会话量和达标状态",
  agent_dimension: "坐席 / 团队维表，包含坐席名称、团队归属、客户线、班组、是否在职和时间生效范围",
  knowledge_assets: "合规 / SOP / 培训材料，包含文档原件、版本日期、适用团队 / 业务线和规则解释",
  knowledge_wiki: "清洗后的 Markdown wiki 知识页，包含 knowledge_id、分类、标签、规则、推荐动作和来源文档",
  field_dictionary: "字段字典，包含字段名、字段含义、类型、枚举值、时区和是否脱敏",
}

function unique(values: string[]): string[] {
  return Array.from(new Set(values.filter(Boolean)))
}

export function buildDataRequest(missingData: string[] = []): ToolDataRequest {
  const neededData = unique(
    missingData.length > 0
      ? missingData.map((item) => DATA_REQUEST_CATALOG[item] ?? item)
      : [
          DATA_REQUEST_CATALOG.conversation_list,
          DATA_REQUEST_CATALOG.field_dictionary,
        ]
  )

  return {
    neededData,
    sendTo: DATA_REQUEST_EMAIL,
    note: DATA_REQUEST_NOTE,
  }
}

export function buildUnavailableUserMessage(dataRequest: ToolDataRequest): string {
  return [
    "当前查询范围内缺少完成该分析所需的数据，所以我暂时不能给出可靠结论。",
    `请提供 ${dataRequest.neededData.join("、")}，并发送到 ${dataRequest.sendTo}。`,
    "我们会尽快迭代需要的数据并上线，后续即可支持这个维度的分析。",
  ].join("")
}
