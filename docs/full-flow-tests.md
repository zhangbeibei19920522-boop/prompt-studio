# 全流程测试

入口为「自动化测试 → 全流程测试」。页面沿用 Prompt QA Studio 的 Full-flow Tests 列表、搜索、创建抽屉、逐轮对话和人工复核流程。代码来自 prompt_qa_studio 的 apps/studio，版本为 4194ef59a99fbf1204da04777343a921bb899e8c。运行时使用 Prompt Studio 的本地项目、文档、SQLite、模型设置和测试记录，独立于原 QA 进程。

## 创建和执行

1. 选择项目，点击 New Test Suite。CDM4O 需要绑定客户标识。未绑定时，在抽屉中填入 Customer key 并选择 Bind to Project。保存的客户标识属于该项目。
2. 可使用 Create Cases Manually 逐条录入对话，每行写一轮用户输入。Import from CID 从生产会话服务读取指定 CID 的用户发言，每个 CID 形成一条用例。只导入有权限使用的会话。
3. Generate Cases with LLM 使用本项目文档和 Prompt 作为来源，支持单轮和多轮。项目文档库中的 business-rules.md 或 业务规则.md 会自动加入。生成与评估使用 Prompt Studio 的模型设置。
4. Run Test 会向所选机器人发送用例。CDM4O 使用 STG。LiveKit Cloud 使用所选 Agent 的文本测试会话。切换页面时服务端继续执行，Stop Test 可以停止。单条重跑形成新记录。
5. Test Results 展示预期与实际对话。没有预期输出或没有评估模型时，结果待人工复核。可手动标记 Passed 或 Failed。History 保留当时的用例快照，支持导出 HTML。

旧版 Prompt 和路由测试集保留其已有配置与执行器。单元测试继续使用原来的入口。没有读取或复制 QA 数据库中的项目、密钥或会话。QA 站点独立的场景库、业务规则覆盖计划、知识建议和优化任务依赖其专用后台，未在此接入。

## 服务端配置

- CDM4O 根据项目客户标识选择测试服务。需要从日志补齐流式回复时，可通过 LOKI_BASE_URL，或 GRAFANA_TOKEN 和 LOKI_GRAFANA_URL 配置日志服务。
- CID 读取地址可用 PROMPT_OPTIMIZER_CONVERSATION_INFO_PROD_API_URL 覆盖。
- LiveKit 的可用 Agent 取自 PROMPT_QA_STUDIO_LIVEKIT_AGENTS 这个 JSON 数组，只展示 enabled 为 true 且 deploymentTarget 为 livekit_cloud 的条目，每条需具有唯一的 id 和 name。后端使用 PROMPT_QA_STUDIO_LIVEKIT_AGENTS_API_BASE_URL 和 PROMPT_QA_STUDIO_LIVEKIT_AGENTS_API_TOKEN 创建测试会话。没有配置 Agent 时，页面只显示 CDM4O。

真实会话文本和测试记录存放在本地 data 目录，服务端的访问令牌应通过环境变量提供。
