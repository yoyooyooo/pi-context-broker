# 当前请求与限额验证

请求引擎由 CLI/core 拥有，远端消费统一由独立用户服务执行。Broker 通过同包 SDK 提交明确远端动作；本地 V、完整固定文件与引用操作不依赖 IPC。跨仓输入按 [integration Skill](../SKILL.md) 绑定，状态性质按 [consumer-state Skill](../../verify-notion-consumer-state/SKILL.md) 复验。

保留分页、并发、队列、retry/backoff、cancel 和预算守卫。Notion 查询 POST 属于 metadata，其他语义写入不可被归为读取。显式目录只投影必要列；非 Default 未选择时不取全文，Default 则必须由服务完整安装根和 Requires。完整正文不可为减少请求而截断。

现有 `safeRequestMetrics` 与请求ledger只接收有界、安全的实际metrics，不收集credential、headers或任意原始URL。trace缺失、drop或无法归属时记unknown，不填零。请求数量、request/response bytes、正文bytes、队列与retry时间分开；相同snapshot ID不是cache命中的证据。

源码覆盖当前SDK/adapter/cache/host-prepare；真实HTTP由现有installed SDK verifier执行。它检查未声明请求、分页、取消、精确owner/scope、零语义写入与零CLI正文子进程。CLI的真实Node/SQLite与请求调度回归由其既有验证Skill负责，不在Broker复制runner。

总成本包含服务后台观察、安装、重试、恢复和前台请求，不能把 Pi 请求移到服务后记作节省。真实 Notion、实际 Pi/provider 和模型成本沿 [日用地图](daily-installation-ui.md)。受控 HTTP 的零外部网络不能冒称真实冷服务成本；模型没有结束时整任务 usage 保持 unknown。OMP/Tern 延期。
