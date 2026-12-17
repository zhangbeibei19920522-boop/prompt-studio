# Bazaarvoice Connections / Response 功能盘点

采集日期：2026-06-03  
采集范围：当前 Hisense 账号可见的 Bazaarvoice Connections / Response 站点，以及与其相关的 Portal profile、alerts、notifications、route/capability 线索。  
采集方式：使用已授权账号登录 Bazaarvoice Portal，经 `More -> Connections` 打开 Response 应用；第一轮采集页面、导航、按钮、筛选器和网络接口线索，第二轮深挖 `More` 菜单、客户下拉、Advanced、Save View、Can't Answer、Feature Tour 等状态，并结合 Response HTML 模板做静态动作扫描；第三轮补采实际 href、Portal 个人提醒/通知页、Portal 新 UI 静态路由和当前账号 route 可达性；第四轮补抓 Response API schema、Portal client/capability 响应体、Connections FAQ PDF 目录和功能说明。全程只读，未点击提交回复、Mark Read、Save View、Save Notifications、Can't Answer 确认、Logout 等会改变状态的动作。

## 结论摘要

这个站点的核心定位是“跨零售商的问答和评论响应工作台”。它把来自 Target、BestBuy、Lowe's、RONA、Walmart、The Home Depot Canada 等零售商的商品问题和评论汇总到一个队列里，让品牌方可以统一查看、筛选、回复、标记、保存视图和处理优先事项。

当前账号可见的核心数据概览：

- Retailers：11
- Total Questions：4,936
- Total Reviews：69,139
- Unanswered Questions：9
- Priority Reviews：6

站点由两层组成：

- Bazaarvoice Portal：负责登录、SSO、客户选择、权限和入口导航。
- Bazaarvoice Response / Connections：负责问答和评论处理，地址形态为 `https://response.bazaarvoice.com/#/connections`。

覆盖结论：

- 对当前账号、当前 Hisense 客户下可见且只读可触达的功能，已用动态浏览器采集、静态模板扫描和接口 schema 抓包交叉覆盖。
- 第四轮补证显示当前 Portal capability 只有 `ENVIRONMENT:PRODUCTION` 和 `PRODUCT:CONNECTIONS`，这解释了为什么 Portal bundle 里存在很多新模块，但当前账号访问时会回首页。
- 不能绝对保证其他权限角色、未授权产品、写操作提交后的二级确认页、或被后端开关隐藏的功能没有遗漏。
- 本文把“已看到的功能”和“模板/接口推断的功能”分开描述；涉及状态变更的动作均标注为未执行。

## 可见导航

### 顶部导航

- `Connections`：进入 Connections 首页和网络概览。
- `Questions and Reviews`：进入统一问答/评论 inbox。
- `More`：Portal/Connections 相关扩展入口，当前展开后实际只看到 `Manage Alerts`。
- 客户选择：当前为 `Hisense`，下拉里还可见 `ToshibaProductExpert`。
- 用户菜单/登录状态：当前显示 `Albert Lee`。
- `Logout`：退出当前会话。

### 首页功能

首页标题为 `Welcome to Connections`，主要模块包括：

- `Your Shopper Network`：展示当前品牌在 Bazaarvoice 网络中的零售商、问题总数、评论总数。
- `Retailers in Network`：展示已连接零售商。
- `Unanswered Questions`：未回答问题入口。
- `Priority Reviews`：优先评论入口。
- `Video Tutorials`：视频教程入口。
- `Best Practices`：回复最佳实践入口。
- `Knowledge base`：跳转知识库。
- `Learning resources`：教程资源。
- `Support`：用户管理、联系支持。
- `Resource Center` / Portal Help：页面右侧或 Portal 首页的帮助入口，含知识库、Support Community、Developer Center、Bazaarvoice University、更新/活动/资源支持等内容。
- `Connections FAQ`：PDF 文档入口。
- `Watch now` / Wistia：视频教程入口。

## 功能清单

### 1. 登录与 SSO

用途：

- 让用户通过 Bazaarvoice Portal/Okta 登录。
- 登录成功后根据 Portal 用户、客户实例和权限进入 Response/Connections。

观察到的流程：

- 访问 `response.bazaarvoice.com` 会跳到 Portal。
- Portal 使用 Okta 完成邮箱/密码认证。
- Portal 侧 `identity.portal.bazaarvoice.com/api/v1/auth/user` 返回用户 token。
- Response 应用调用 `response.bazaarvoice.com/api/auth/sso` 换取 Response 站点会话。

实现原理推断：

- Portal 是一个较新的 SPA，使用前端路由、Portal token 和 capability 权限控制。
- Response 应用通过 SSO endpoint 接收 Portal 登录态，创建自己的应用会话。
- 后续 Response API 请求依赖该应用会话和当前客户实例。

### 2. Connections 首页

用途：

- 给品牌方一个工作台入口，快速看到网络规模和待办事项。
- 把“未回答问题”和“优先评论”作为两个主要操作入口。

可见信息：

- Retailer network 概览。
- Total Questions / Total Reviews。
- Retailer 列表。
- Unanswered Questions 数量。
- Priority Reviews 数量。
- 支持/知识库/学习资源。
- `You View 25 for Free!` 升级/额度提示。

实现原理推断：

- 首页通过 `connections.html` 这类模板加载页面结构。
- 通过用户和客户维度 API 拉取零售商网络、内容计数、当前用户信息。
- 计数类数据来自轻量 endpoint，例如 unanswered question count、priority review count。

### 3. Questions and Reviews Inbox

用途：

- 统一管理问题和评论。
- 支持筛选、搜索、排序、保存视图和批量式处理。

页面标题：

- `Engage with shopper questions and reviews across retail sites`

左侧 inbox：

- `All Questions and Reviews`
- `Unanswered Questions (9)`
- `Priority Reviews (6)`

左侧筛选：

- Saved Views：例如 `Home Depot Hisense`
- Any Content：Questions / Reviews
- Any Retailer：BestBuy、Canadian Tire - CA、Lowe's、RENO DEPOT、RONA、Sam's Club、Target、The Home Depot Canada、The Source、Walmart、Walmart Canada
- Any Time：Last 24 hours、Last 7 days、Last month、Date Range
- Any State：Unread、Marked Read、With Brand response、Without Brand response、With other response、Without any response

顶部筛选/搜索：

- 搜索范围：All、Title and Content、Product Name、Product Id、Vendor Id
- Search 输入框
- `Advanced...`
- `Save This View`
- Sort By：例如 `Newest First`
- Refresh 图标

实现原理推断：

- 前端将筛选条件、搜索字段、排序、分页等参数传给内容查询 API。
- 页面复用 `_filters.html` 模板渲染筛选器。
- 列表内容主要由 `response.bazaarvoice.com/api/reviews/` 返回，虽然 endpoint 名称是 reviews，但页面中同时承载 question 和 review 类型。
- 题目/评论条目分别使用 `question-template.html`、`review-template.html` 这类模板渲染。

### 4. 未回答问题处理

入口：

- 首页 `Answer Questions`
- Inbox 左侧 `Unanswered Questions (9)`

用途：

- 查看消费者在各零售商站点提出的商品问题。
- 由品牌方直接输入个性化回复。
- 对不能回答的问题进行原因处理。

条目结构：

- 问题标题/正文
- 商品名称
- 零售商
- 提问时间
- 提问人显示名
- 品牌回复输入框
- `Can't Answer`
- `View Best Practices`
- `See it at {retailer}` 商品外链入口

可见交互：

- 每条问题下方有回复 textarea，placeholder 为 `click here and provide a personalized (non boilerplate) response`。
- `Can't Answer` 会加载不能回答原因的弹层模板。
- 页面还加载 `_not-my-product-popover.html`，说明存在“不是我的产品”或类似处理路径。
- 商品信息可能通过 `_product-details-popover.html` 展示详情。
- 如果已有品牌回答，模板支持 `Edit`、`Delete`、`Undo` 等操作。
- 模板支持展开 Retailer answers、Community answers、Other brand answers，用于查看其他来源的已有回答。
- 问题列表支持分页，深挖采集中可见 `Prev`、`Next` 和页码 `1`、`2`、`3`。

实现原理推断：

- 问题列表通过内容查询 API 拉取。
- 回复提交应当走单条 content 的 response mutation/API。
- Can't Answer/Not My Product 属于状态变更或特殊处理动作，前端先显示 popover，再由用户确认后提交原因。
- 因本次只读采集，没有执行实际提交，具体 POST endpoint 未触发。

### 5. 优先评论处理

入口：

- 首页 `View and Respond to Reviews`
- Inbox 左侧 `Priority Reviews (6)`

用途：

- 将需要品牌方优先处理的评论集中展示。
- 适合处理低星、强负面、需要公开回应或需要标记已读的评论。

条目结构：

- 星级评分
- 评论标题
- 商品名称
- 零售商
- 评论时间
- 评论正文
- 评论人显示名
- 品牌回复输入框
- `Mark Read`
- `View Best Practices`
- `See it at {retailer}` 商品外链入口

可见交互：

- 每条评论下方同样有品牌回复输入框。
- `Mark Read` 用于把优先评论从待办中标记为已读/已处理。
- 列表支持保存视图、排序、搜索和筛选。
- 如果已有品牌回复，模板支持 `Edit Response`、`Delete Response`。
- 模板支持展开 Retailer responses、Other brand responses，用于对照其他来源的回复。
- 评论列表支持分页，初始采集中可见 `Prev`、`Next` 和页码。

实现原理推断：

- Priority Reviews 数量来自 `api/userinfo/contentCount/priorityReviewCount`。
- `api/priority/` 第四轮抓到返回 `{left: 6, right: 9}`。结合页面计数推断，`left` 对应 Priority Reviews，`right` 对应 Unanswered Questions。
- 评论列表来自 `api/reviews/`。
- `Mark Read` 是状态变更动作，可能更新 read flag 或 priority inbox 状态；本次未点击。

### 6. Saved Views

用途：

- 保存常用筛选条件，减少重复操作。
- 当前可见 saved view 示例：`Home Depot Hisense`。

可见交互：

- 左侧展示 Saved Views。
- 顶部有 `Save This View`。
- 保存视图弹层/区域包含 `saveViewName` 输入和 `Save View` 按钮。
- 页面加载 `api/views`。

实现原理推断：

- Saved View 是用户/客户维度的筛选配置。
- 前端读取 `api/views` 获取已有视图。
- 保存时应提交当前筛选、搜索、排序等配置；本次未触发保存。
- 已确认保存视图是前端可见功能，但没有执行落库，因此未采集到保存时的 POST/PUT endpoint。

### 7. 搜索与高级筛选

用途：

- 在大量跨零售商内容中快速定位问题/评论。

可见能力：

- 搜索范围切换：All、Title and Content、Product Name、Product Id、Vendor Id
- 关键词搜索
- Advanced 搜索入口
- 日期范围输入：`filterStartDate`、`filterEndDate`
- 月份/年份选择器
- 内容类型、零售商、时间、状态等维度筛选
- 排序：Newest First、Oldest First、Highest Rated First、Lowest Rated First
- 分页：Prev、Next、页码跳转
- Reset Filters：清空筛选条件。
- Load More：加载更多列表项。
- Retry：接口失败时重试请求。
- Refresh：刷新当前 inbox。

实现原理推断：

- 筛选配置来自 `api/filters/config/hubs/`。
- 用户选择的过滤条件被序列化进内容查询 API。
- 搜索范围会映射到不同字段，例如 title/content、product name、product id、vendor id。

### 8. Feature Tour

用途：

- 为用户展示功能导览。

可见交互：

- Questions and Reviews 页面右上角有 `Feature Tour`。
- 模板动作为 `setupTour()`。
- 深挖时观察到 Pendo guide 资源加载，用于导览/产品提示。

实现原理推断：

- 可能由 Pendo 或应用内 tour 组件驱动。
- 页面同时加载 Pendo 相关资源，用于 guide、resource center、用户行为分析。
- 本次没有逐步点击导览里的每一步，避免 tour 状态污染后续采集；因此只能确认导览入口和资源加载，不能枚举每一页导览文案。

### 9. Resource Center / Help

用途：

- 提供产品帮助、知识库搜索、更新公告、活动、支持入口。

可见模块：

- Portal Help resources：Browse the knowledge base、Access the Support Community、Visit the Developer Center、Enroll in Bazaarvoice University
- Connections 首页：Video Tutorials、Best Practices、Support、Knowledge base、Learning resources
- 视频入口：`Watch Tutorials ->`、standalone video window
- 文档入口：`Connections FAQ`、`Search the knowledge base`
- 支持入口：`Add or Manage Users`、`Contact us`

实现原理推断：

- Resource Center 由 Pendo 组件注入或增强。
- 帮助文档链接指向 Bazaarvoice 文档/支持系统。

### 10. 客户、用户与提醒管理入口

用途：

- 切换客户实例。
- 管理提醒、通知或联系支持。

可见能力：

- 客户选择器：当前 `Hisense`
- 客户下拉中可见 `ToshibaProductExpert`
- 顶部 `More` 菜单中可见 `Manage Alerts`
- Support 下的 `Add or Manage Users`
- `Contact us`
- 用户名显示与 Logout
- 支持表单模板 `_support_form.html` 会加载 `supportType`、`supportName`、`supportEmail`、`supportTelephone`、`supportComments` 等字段。

实现原理推断：

- Portal 负责客户列表、客户权限、capability loading。
- Response app 读取当前客户上下文进行数据查询。
- `Add or Manage Users` 的 href 指向 `https://portal.bazaarvoice.com/accounts/users`，但第三轮 route probe 显示当前账号会被重定向回 Portal `/home`。
- `Manage Alerts` 可以进入 Portal `/profile/manage-alerts`。

### 11. 不能回答与非本产品处理

用途：

- 对不适合由品牌直接回答的问题做异常处理。
- 将“不能回答”和“不是我的产品/需要支持处理”从普通回复流程里分离出来。

模板中观察到的动作：

- `submitCantAnswerPopover(reasonUnanswerableOpinionOrNonProduct)`
- `submitCantAnswerPopover(reasonUnanswerableNotMyProduct)`
- `undoCantAnswer()`
- `setSupportType('GENERAL_QUESTION')`

实现原理推断：

- 这是问题类内容的状态变更流程。
- 用户点击 Can't Answer 后选择原因，前端提交 reason code。
- `Not My Product` 可能会把内容标记为非本产品，或创建/引导支持类 general question。
- `Undo` 用于撤销已经设置的 Can't Answer 状态。

### 12. 商品详情弹层

用途：

- 在问题或评论列表中查看关联商品的基础资料，辅助判断如何回复。

模板中观察到的字段：

- Brand
- Category
- Average Rating

实现原理推断：

- 条目关联 product id / product name。
- 点击商品信息或详情入口后加载 `_product-details-popover.html`，展示商品维度字段。

### 13. Portal 个人提醒与通知管理

用途：

- 管理当前用户的事件触发提醒。
- 管理 Connections 相关邮件通知偏好。

可见入口：

- Response 顶部 `More -> Manage Alerts`
- Portal `Settings/Profile -> Manage Alerts`
- Portal `Profile -> profile notifications`

可见页面：

- `/profile/manage-alerts`
- `/profile/edit/notifications`

可见能力：

- `Manage Alerts` 页显示 “View and manage your event-triggered alerts.”。
- 当前没有 alert，页面显示 `No alerts found`。
- `Create alert` 按钮存在，但当前状态下是 disabled，未能打开创建表单。
- `Manage Connections Notifications` 页可配置 Questions & Answers 和 Ratings & Reviews 的通知。
- Q&A 通知按 client 展示：`Hisense`、`ToshibaProductExpert`，可选 real-time 或 daily summary。
- Ratings & Reviews 通知同样按 client 展示，包含 real-time、none、daily、priority reviews 等选项。
- 页面有 `Save` 按钮，本次未点击。

实现原理推断：

- Alerts 是 Portal 新 UI 的 profile 功能，不属于老 Response Angular 应用。
- 静态 bundle 暴露 alerts API 域：`https://api.portal.bazaarvoice.com/alerts`。
- 通知偏好 UI 在 Portal 中渲染，但 bundle 显示读取/保存调用仍指向老 Response 域：`https://response.bazaarvoice.com/api/userManagement/notifications/{guid}`，其中 GET 读取当前用户通知设置，PUT 保存每个 client 的设置。

### 14. Portal 新 UI 静态路由线索

第三轮扫描 `portal.bazaarvoice.com` 前端 bundle，发现 Bazaarvoice Portal 新 UI 内置了更多模块路由。但 route probe 显示，当前账号直接访问这些路由大多会被重定向回 `/home`，不能算作当前账号可用功能。

静态 bundle 中存在但当前账号未能直达的模块：

- Accounts：`/accounts/users`、federated SSO、user create/edit/notifications
- Ratings & Reviews：`/ratingsandreviews`、`/ratingsandreviews/reviews`
- Questions & Answers：`/questionsandanswers`、`/questionsandanswers/questions`
- Catalog Management：products、brands、categories、product families、feed validation
- Insights：overview dashboard、ratings/reviews sentiment、Q&A、engagement、product insights
- Reports：reports 和 report builder
- Analytics Providers：Google Analytics、Adobe Analytics
- Product Matching：match requests、products
- Sampling / Sampling Vendor：campaigns、members、vendors、emails、fulfilment、nomination
- Manage Content：overview
- BV Account：overview
- Developer Tools：API analytics
- AI Labs Insights：categories、products

route probe 结论：

- 当前账号可见：`/home`、`/profile/manage-alerts`、`/profile/edit/notifications`
- 当前账号不可直达并回首页：`/accounts/users`、RR、Q&A、Catalog、Insights、Reports、Analytics Providers、Product Matching、Sampling、Manage Content、BV Account、Developer Tools、AI Labs Insights

实现原理推断：

- Portal bundle 是多产品统一壳，包含大量模块代码和 route 定义。
- 实际导航和可访问性由 `identity.portal.bazaarvoice.com` 返回的用户、client config、capabilities 控制。
- 对当前 Hisense 账号来说，跨零售商问答/评论响应主工作流仍在老 `response.bazaarvoice.com/#/respond` 中，而不是 Portal 新 RR/Q&A 路由中。

### 15. Response API schema 实证

第四轮在 `#/respond?inbox=QUESTION` 页面抓到 11 个 Response API 的 200 响应。关键返回结构如下：

- `api/userinfo/`：当前 Response 用户上下文，字段包括 `ClientName`、`Cluster`、`DisplayName`、`Guid`、`IsInternalUser`、`IsSynthetic`、`IsApiCall`、`Timestamp`。
- `api/users/current/`：当前 Response 用户配置，字段包括 `Brand`、`Role`、`Enabled`、`RealTimeQuestions`、`DailyQuestions`、`RealTimeReviews`、`DailyReviews`、`RealTimePriorityFilter`、`DailyPriorityFilter`、`DailyRatingFilter` 等。当前角色为 `CONTRIBUTOR`，当前 brand 为 `Hisense`。
- `api/sitegroup/info`：当前账号可切换的 Response site group，返回 `Hisense`、`ToshibaProductExpert`。
- `api/filters/config/hubs/`：零售商/Hub 配置，返回 11 个 hub。
- `api/views`：saved view 数组。当前只有 1 个 saved view：`Home Depot Hisense`。字段包括 `Id`、`Name`、`Priority`、`Content`、`Hub`、`TimeType`、`State`、`KeywordsType`、`SortedBy`、`DateCreated`。
- `api/reviews/`：列表容器，而不是单纯 review。字段包括 `TotalResults`、`Logo`、`Contents`、`QaOnlyRetailers`、`Offsets`、`PageNumber`、`HasMoreContents`、`ContentCount`、`BrandAnswerAuthorshipIds`。在 unanswered question inbox 下返回 `TotalResults = 9`、`PageNumber = 1`、`HasMoreContents = false`。
- `api/reviews/` 的 `Contents[]` 支持 question/review 混合内容。question 样例字段包括 `Type`、`Category`、`AuthorUsername`/`AuthorUsernameFromSource`、`Client`、`ProductSiteDisplayName`、`ProductName`、`ProductLink`、`QuestionSummary`、`Answers`、`BrandAnswer`、`Priority`、`ProductMaxRating`、`CreatedAt`、`FirstPublishTime`。
- `BrandAnswer` 内部包含 `Brand`、`BrandPersona`、`HubName`、`CreatedAt`、`UpdatedAt`；`Brand` 下还有 `Enabled`、`HasBrandAnswers`、`HasFullAccess`、`Name` 等字段。
- `api/priority/` 返回 `{left: 6, right: 9}`，与页面 `Priority Reviews = 6`、`Unanswered Questions = 9` 对齐。

实现原理补充：

- `api/reviews/` 是本地清洗入库最重要的数据源，必须按 `Contents[].Type` 分流 question/review，而不能只看 endpoint 名称。
- `api/views` 可以作为 saved filter 配置表，`State` 是筛选条件的压缩/编码状态。
- 页面自动发出的 Response API 请求能成功，但页面外裸调同类 URL 多数会 401/403；这说明采集程序需要复用浏览器会话、SSO 后的 Response session，或改用官方 API/后端授权方式。

### 16. Portal client/capability 实证

第四轮保存了 Portal identity 响应体 shape，结论如下：

- `GET /api/v2/users/clients/config` 返回 2 个 client：`Hisense`、`ToshibaProductExpert`。
- 两个 client 均 `enabled = true`。
- 两个 client 的 `activeServices` 都是 `connections`、`workbench`、`portal-reports`。
- `GET /api/v2/permissions/capabilities/client/Hisense` 当前只返回 2 个 capability：`ENVIRONMENT:PRODUCTION`、`PRODUCT:CONNECTIONS`。
- `GET /api/v1/auth/user` 返回 Portal token、expiration、signature；这些是 Portal 前端请求其他域名 API 时附带的签名凭据。

权限结论：

- `activeServices` 说明客户实例开通了哪些服务线索，但不等于当前用户可访问对应 Portal route。
- 当前账号 capability 只有 Connections，所以 Portal 新 UI 中 RR、Q&A、Catalog、Insights、Reports、Sampling、Developer Tools 等路由虽然静态存在，但动态权限校验后回到 `/home`。
- Alerts 页面能打开，但创建按钮 disabled，说明 profile 页可见不代表具备创建 alert 的角色/资产权限。

### 17. FAQ / 外部帮助补充

从 `Connections FAQ` PDF 抽到的目录与功能说明补充了几个页面未完全展示的产品能力。该 PDF 是旧文档，文档日期为 2014-10-20，因此这里只作为产品能力线索，不把它当作当前账号权限证明。

FAQ 声明的能力：

- Connections Basic：可读取并回复产品问题；可读取有限数量的 reviews。
- Connections Premium：包含 Basic 能力，并可完整读取、回复 reviews。
- 多 brand：一个账号可支持多个 brand，并可为每个 brand 配置 logo、签名/nickname，或把多个 brand 合并到单一 logo 下。
- 用户管理：旧文档描述从 `More -> Manage Users and Alerts` 进入，再添加新用户；当前 UI 已拆分为 Portal `/accounts/users` 和 profile alerts，但当前账号访问 user management 会回首页。
- 邮件提醒：默认有 daily summary；也可设置 real-time/hourly、新问题或评论发布通知、以及 opt out。当前 Portal notifications 页仍能配置 Q&A/RR 通知。
- 内容响应：在 question/review 下输入品牌回复，页面提供 best practices/tips。
- 内容查找：Inbox 支持 All Questions and Reviews、Unanswered Questions、Priority Reviews，以及 content type、retailer、timeframe、read/response state 等二级筛选。
- 特定 review 检索：搜索范围支持 All、Title and Content、Product Name、Product ID、Vendor ID。
- Reports：FAQ 声明可生成 Summary report、Question engagement/response by client、Question engagement/response by product、Review engagement/response by product 等报表。当前账号虽然 client config 有 `portal-reports` active service，但 `/reports` 路由仍会回首页，因此不能确认当前账号可用报表 UI。
- 缺失 retailer/product：Connections 首页的 `Don’t see all your retailers?` 和 Support `Contact us` 用于申请补充缺失零售商或产品。
- 功能学习：Questions and Reviews 页的 `Feature Tour` 是快速内联导览入口。

## 观察到的接口与资源

以下是采集过程中观察到的主要接口/资源。为避免泄露会话和查询参数，已只保留域名和路径层级。

### Portal / Identity

- `GET https://identity.portal.bazaarvoice.com/api/v1/auth/user`
- `POST https://identity.portal.bazaarvoice.com/api/v1/auth/verifyuser`
- `GET https://identity.portal.bazaarvoice.com/api/v1/users/{userId}`
- `GET https://identity.portal.bazaarvoice.com/api/v1/users/{userId}/accountBreakdowns`
- `GET https://identity.portal.bazaarvoice.com/api/v2/users/clients/config`
- `GET https://identity.portal.bazaarvoice.com/api/v2/permissions/capabilities/client/{client}`
- Okta session endpoints under `okta.portal.bazaarvoice.com`

### Response / Connections

- `POST https://response.bazaarvoice.com/api/auth/sso`
- `GET https://response.bazaarvoice.com/api/version`
- `GET https://response.bazaarvoice.com/api/users/current/`
- `GET https://response.bazaarvoice.com/api/userinfo/`
- `GET https://response.bazaarvoice.com/api/userinfo/contentCount/unansweredQuestionCount`
- `GET https://response.bazaarvoice.com/api/userinfo/contentCount/priorityReviewCount`
- `GET https://response.bazaarvoice.com/api/userinfo/contentCount/totalQuestionCount`
- `GET https://response.bazaarvoice.com/api/userinfo/contentCount/totalReviewCount`
- `GET https://response.bazaarvoice.com/api/views`
- `GET https://response.bazaarvoice.com/api/filters/config/hubs/`
- `GET https://response.bazaarvoice.com/api/reviews/`
- `GET https://response.bazaarvoice.com/api/priority/`
- `GET https://response.bazaarvoice.com/api/sitegroup/info`
- `GET https://response.bazaarvoice.com/api/userManagement/notifications/{guid}`
- `PUT https://response.bazaarvoice.com/api/userManagement/notifications/{guid}`

### Portal / Profile / Alerts

- `GET https://api.portal.bazaarvoice.com/alerts`
- `PATCH https://api.portal.bazaarvoice.com/alerts/{applicationId}/{alertId}`
- `DELETE https://api.portal.bazaarvoice.com/alerts/{applicationId}/{alertId}`
- `POST https://api.portal.bazaarvoice.com/alerts/{applicationId}`
- `GET https://preferences.portal.bazaarvoice.com/api/v1/storage`
- `GET /api/v1/notifications`
- `GET https://portal.bazaarvoice.com/accounts/users`
- `GET https://portal.bazaarvoice.com/profile/manage-alerts`
- `GET https://portal.bazaarvoice.com/profile/edit/notifications`

### Response 页面模板

- `connections.html`
- `respond.html`
- `_navbar.html`
- `_filters.html`
- `_connections_video.html`
- `_support_form.html`
- `_cant-answer-popover.html`
- `_not-my-product-popover.html`
- `_product-details-popover.html`
- `question-template.html`
- `review-template.html`

### 第三方/平台能力

- OneTrust：Cookie consent
- Pendo：Resource Center、guide、产品分析
- Sentry：前端错误上报

## 实现原理概览

### 前端架构

Response / Connections 更像一个传统 SPA：

- 使用 hash route，例如 `#/connections`。
- 页面主体由 HTML template fragment 加载。
- 列表、筛选器、弹层分拆为独立模板。
- 模板中存在 AngularJS 风格的 `ng-click` / model 绑定，例如 `publish()`、`saveView()`、`loadMore()`、`refresh()`。
- 前端根据 route 和用户操作调用 REST API 获取数据。
- 页面内状态包括筛选条件、排序、保存视图、当前客户、当前用户、内容列表。

Portal 则是较新的 SPA：

- 使用前端 bundle 和路由。
- 通过 identity service 获取 Portal token、用户信息、客户配置、capabilities。
- 根据 capability 决定导航项和客户可访问功能。

### 认证链路

大致链路如下：

1. 用户访问 Response 或 Portal。
2. 未登录时跳转 Portal signin。
3. 用户通过 Okta 完成认证。
4. Portal 调 `auth/verifyuser` 建立 Portal 登录态。
5. Portal `auth/user` 返回 token、expiration、signature。
6. Response app 调 `api/auth/sso` 建立 Response 应用会话。
7. Response app 加载当前用户、当前客户、sitegroup、content count、views、filters、reviews/questions/priority queue。
8. Portal profile 页使用 Portal 前端 bundle 和 alerts API 管理个人提醒；Connections 通知设置由 Portal UI 调用 Response 的 userManagement notifications API 读写。

### 数据与权限

核心维度：

- user：当前登录用户。
- client：当前客户实例，例如 Hisense。
- retailers：该客户在 Bazaarvoice 网络内连接的零售商。
- content：question/review 两种内容类型。
- state：read/unread、brand response、other response、without response、priority 等。
- saved view：用户保存的筛选视图。
- alert / notification preference：Portal profile 维度的提醒和邮件通知设置。

权限由 Portal capabilities 和 Response app 会话共同控制。当前账号能进入 Hisense 的 Connections，并能看到 unanswered questions 和 priority reviews。

## 对本地项目可能有用的接入点

如果后续要把 Bazaarvoice 数据接入本地分析系统，建议优先从只读能力开始：

1. 使用浏览器自动化或官方 API 取得登录态。
2. 拉取 `api/userinfo/contentCount/*` 做概览指标。
3. 拉取 `api/views` 和 `api/filters/config/hubs/` 建立维度字典。
4. 拉取 `api/reviews/` 获取问题/评论队列，按 content type 区分 question/review。
5. 拉取 `api/priority/` 辅助识别 priority review 队列。
6. 拉取 `api/userManagement/notifications/{guid}` 建立用户通知偏好快照。
7. 对 question/review 做本地清洗、脱敏、入库。
8. 暂不自动执行写操作，例如回复、Mark Read、Can't Answer、Save View。

本地可以映射的数据表：

- `bv_retailers`
- `bv_questions`
- `bv_reviews`
- `bv_content_responses`
- `bv_saved_views`
- `bv_filter_options`
- `bv_portal_notification_preferences`
- `bv_fetch_runs`

## 未执行或未完全展开的动作

以下动作会改变远端状态或存在误操作风险，因此本次没有执行：

- 提交品牌回复。
- 点击 `Mark Read`。
- 保存视图。
- 保存通知偏好。
- 确认 `Can't Answer`。
- 确认 `Not My Product`。
- Logout。
- 用户管理内部页。
- 创建 alert。
- 客户切换。
- Feature Tour 逐步导览。

第三轮修正：`More` 菜单当前实际只确认 `Manage Alerts` 可展开/进入；`Manage Users` 是 Support 区链接，目标为 Portal `/accounts/users`，但当前账号 route probe 会回到 `/home`。因此不能覆盖用户管理页内部的新增、编辑、删除、权限分配等功能。`Create alert` 按钮存在但 disabled，因此不能覆盖 alert 创建表单内部字段。

第四轮耗尽边界：

- Response 自动页面请求已覆盖 `userinfo`、`users/current`、`sitegroup/info`、content counts、`priority`、`views`、`filters/config/hubs`、`reviews` 的返回结构。
- Portal 自动页面请求已覆盖 `auth/user`、`users/clients/config`、`permissions/capabilities/client/Hisense` 的返回结构。
- 页面外直接 `fetch` Portal identity/alerts URL 返回 `TypeError: Failed to fetch`，Response API 页面外重放也多为 401/403；后续工程实现需要复用真实浏览器会话或改走官方授权 API。
- 当前 capability 只有 Connections；所有被 Portal bundle 静态声明、但 route probe 回首页的模块都不能再凭当前账号深入。
- FAQ/知识库/视频入口只能作为外部产品说明；除非拿到更高权限或执行写操作，否则无法继续展开用户管理、alert 创建、报表 builder、review response 提交后的确认/错误流程。

## 采集产物

本次临时采集产物位于：

- `/private/tmp/bv-automation/artifacts/connections-crawl.json`
- `/private/tmp/bv-automation/artifacts/connections-home.png`
- `/private/tmp/bv-automation/artifacts/answer-questions.png`
- `/private/tmp/bv-automation/artifacts/priority-reviews.png`
- `/private/tmp/bv-automation/deep-audit/deep-audit.json`
- `/private/tmp/bv-automation/deep-audit/portal-home.png`
- `/private/tmp/bv-automation/deep-audit/connections-home.png`
- `/private/tmp/bv-automation/deep-audit/response-more-menu.png`
- `/private/tmp/bv-automation/deep-audit/customer-dropdown.png`
- `/private/tmp/bv-automation/deep-audit/answer-questions.png`
- `/private/tmp/bv-automation/deep-audit/advanced-search.png`
- `/private/tmp/bv-automation/deep-audit/save-view-modal.png`
- `/private/tmp/bv-automation/deep-audit/cant-answer-popover.png`
- `/private/tmp/bv-automation/deep-audit/feature-tour.png`
- `/private/tmp/bv-automation/third-audit/link-inventory.json`
- `/private/tmp/bv-automation/third-audit/portal-static-signals.json`
- `/private/tmp/bv-automation/third-audit/portal-route-probe.json`
- `/private/tmp/bv-automation/third-audit/alert-form-probe.json`
- `/private/tmp/bv-automation/third-audit/alert-list-before-create.png`
- `/private/tmp/bv-automation/third-audit/portal-routes/profile-manage-alerts.png`
- `/private/tmp/bv-automation/third-audit/portal-routes/profile-edit-notifications.png`
- `/private/tmp/bv-automation/exhaustive-audit/response-api-schema-audit.json`
- `/private/tmp/bv-automation/exhaustive-audit/response-direct-api-probe.json`
- `/private/tmp/bv-automation/exhaustive-audit/response-sso-api-fetch.json`
- `/private/tmp/bv-automation/exhaustive-audit/response-respond-schema.json`
- `/private/tmp/bv-automation/exhaustive-audit/portal-identity-schema.json`
- `/private/tmp/bv-automation/exhaustive-audit/response-connections.png`
- `/private/tmp/bv-automation/exhaustive-audit/response-respond.png`
- `/private/tmp/bv-automation/exhaustive-audit/response-respond-after-readonly-toggles.png`
- `/private/tmp/bv-automation/exhaustive-audit/Connections_FAQ.pdf`
- `/private/tmp/bv-automation/exhaustive-audit/Connections_FAQ.txt`
- `/private/tmp/bv-automation/connections-response-page.png`

这些文件包含页面截图和结构化采集结果，仅用于本次分析。
