# 当前消费成本观察

成本必须与同一当前候选、同一任务和完整性结果绑定。先读 [消费链](skill-consumption.md)、[请求引擎](request-engine.md) 与 [实际Pi日用](daily-installation-ui.md)。不保留旧CLI/SDK双轨基线或固定历史场景分母作为日常门槛。

## 分开计量

| 数值 | 实际来源 | 禁止推断 |
| --- | --- | --- |
| metadata/body/resource请求 | SDK实际request metrics、独立服务全部工作与受控HTTP账本 | 命令次数或相同snapshot ID不等于网络次数 |
| 来源正文bytes | 已校验的完整文件 | 字符数、marker次数或截短文本不等于完整bytes |
| provider内容 | 实际序列化payload | tool receipt或session details不等于已发送正文 |
| HTTP发送bytes | 当前run可归属的实际transport | in-process mock不等于wire |
| 模型usage/耗时 | 实际已完成响应 | 未完成任务的usage不能用下界填成总量 |

冷、warm、拒绝、取消、重新选择的初态要明确。使用独立客户端造冷状态，不改用户原缓存。记录原validated_at、scope、本地V及明确查询的完整目录；显式窄View、禁用本地Skill、换模型和不同任务各自是策略差异，不能混成一项Broker收益。

服务观察、Default 全文件安装、重试、恢复与 foreground 操作都计入同一窗口。共享 operation 的 SDK 指标与服务账本去重，不将同一物理请求按 waiter 相加，也不要求服务请求属于 Pi PID。服务存在未知字节时保留 unknown，不从前台零请求推断总成本为零。

远端消费 RPC 被取消后，SDK 的显式 `null` 只说明单次归因不可用；`serviceSync` 的聚合同步也使用该值。自然旅程须等私有服务正常关闭，再封存并重读同轮 SDK response、Source、HTTP 与实际进程账本。绑定同一 runner、Pi/服务 PID、显式 state/config/cache 根身份、Source/Library 和完整时间窗口后，才可用全窗精确 Notion REST 读路由证明没有 Notion 语义写入。实际工具 owner/effects 守卫仍生效；缺失回调、损坏 trace、本地操作缺指标、MCP/OAuth、未知路由或跨 Store 证据不能豁免。单次 HTTP 数量仍为 unknown，精确请求数断言继续拒绝；其他 provider、Git wire 与无关插件也不据此计零。旧失败记录不重写，新配对复验使用独立 run 身份。

## 复用现有观察器

`skill-consumption-cost.mjs`、`skill-consumption-provider.mjs`、`skill-consumption-source-observer.mjs` 和 `notion-request-metrics.mjs` 的当前metrics/provider oracle供实际Pi候选助手复用。保留原始请求归属、完整body/hash、zero-write、cancel和错误检测；不复制一套runner或证据矩阵。

代码与包范围按 [integration](../SKILL.md) 的当前检查执行。实际Pi使用 `notion-sdk-pi.mjs` 的明确场景；真实日用使用已保留的安装/候选助手。`all`、某个专项和CI安装检查各自报告真实执行范围，不能把历史 all14 成绩变成当前门槛或当前通过。

## 生产者增长与失败清理

复用配对 CLI 的 `local-distribution.node.test.ts`、`cache-retention.node.test.ts` 和 `consumer-service.node.test.ts`，分别指向无变化、成功、失败、取消后的实际 SQLite 与文件结果。无变化须核 V revision、包目录集合和正文下载没有新增；取消须区分仍在工作的共享 producer 与已结束的 producer，未知管理引用继续保护原件。配置上限和测试名称不能代替这些结果。

状态写入失败沿现有私有服务 fixture 验证：以目录阻挡 `status.json`，确认连续已完成的失败写入不积累本次拥有的 `.pending`，原目标和其他临时文件不被删除；移开阻挡后，同一服务恢复写入。公开配置 writer 保留原始文件系统错误。关停证明使用公开 stop 与完整进程终态；fixture 的信号清理不能冒充正常停止，崩溃中断的未完成写入单独记录。

迟到配置读取使用同一服务入口和现有 Source fixture：暂停配置读取，公开 stop 后确认 owner 写锁已释放及 `runConsumerService` 已返回，再放行读取。旧进程不得新增 catalog 请求、状态发布、collection 或 timer。socket 消失早于最终状态写入，不能代替 owner 释放与函数终态；已开始的共享工作仍按原关停流程结账。

在既定工作负载和 teardown 结束后，先用所选安装包的 `ntn-skills service status`、`ntn-skills service results` 和离线 `ntn-skills cache retention` 保留实际结果，再只读清点 packages、acquisition、retired、retired-links 与服务 pending 的数量、字节、最早时间和保护原因，并对应有效 client/producer、未结 OP 与退休记录。metadata 引用和有效进程引用分开说明；补充 SQLite 盘点使用只读连接，不执行 migration、checkpoint 或 VACUUM，也不为清点额外运行 GC。任务证据、原始观察账本、恢复档案和作者保全副本单列，不计作生产缓存泄漏；不要清空 Store 来制造零增长。

## 比较与判断

比较之前固定实际包、SDK、Source/scope、任务、工具和模型、cache初态及可接受的完整性结果。保留失败和not_run，不因结果不利事后改分母。样本不足时报告原值与限制；不生成无意义p95或声称因果确定。

完整性、权限、取消或零写红线失败时，不以更少请求或更短耗时宣布改进。已选本地文件和远端最新内容分开；旧pin不提供Notion历史恢复。当前 [context-once](../../verify-context-broker/features/context-once.md) 判断同请求内必要全文与结构的复用，不能按名字或相同字节合并不同身份。
