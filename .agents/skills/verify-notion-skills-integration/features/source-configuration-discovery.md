# 当前来源配置与发现

[当前 integration 入口](../SKILL.md) 负责配对 SDK 与安装；本页只列来源边界。

远端 `type: notion` 配置使用当前 Library root 与明确 Source/namespace，消费通过同包 SDK 4。旧 custom command、cache identity fallback、notion_page/subscription locator 不可用。`cacheDir`、`prefetch`、`default_view_id` 和 `profile_id` 不再是 Broker 配置。UUID/URL 可作为用户输入，经当前目录和精确物理归属检查后才成为 current identity。

核对 source-connection、installed-entry、notion-source-sdk、remote-catalog、shared-notion-adapter 与 catalog-cache 的现有回归：多 Source 隔离；同名消歧；未认证/拒绝/缺失页保留错误；false-enabled 不曝光；完整分页后才声称显式远端目录完整；一处失败不能掩盖其他来源或恢复错误来源的旧正文。

显式远端发现只读取 metadata，不写 Notion。Default 的本地目录来自已完整安装的 V，沿 [本地分发](local-distribution.md)。服务拥有观察、完整准备与 S 发布；Broker 不写 stub 或正文目录。菜单读取不能更新远端验证时间，也不能新增永久 pin。

`STATE_CUTOVER_REQUIRED` 保留明确断代错误。旧 Store 和历史会话只进行经审计的一次性转换，核原作者 bytes、固定版本与未结管理 operation，随后删除转换器。`NTN_SKILLS_CACHE_HOME` 不能替代 state.sqlite 断代。不要擦用户状态来制造通过；受控空客户端与实际日用迁移分别验收。

实际安装用 integration 的 current HTTP 路径，真实 Pi/Notion 由 [日用地图](daily-installation-ui.md) 执行。OMP/Tern 延期。
