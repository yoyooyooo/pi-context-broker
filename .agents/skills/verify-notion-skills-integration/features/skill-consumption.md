# 当前消费链验证

当前消费是 `next` 单轨：Notion 管理最新内容，CLI/core 持有唯一真实文件 Store 与用户消费服务，SDK 4 提供 Consume 2/Resource Read 2，Broker 接纳本地 V 与固定会话字节。先读 [integration Skill](../SKILL.md) 与 [验证交接](../../../../docs/verification-routing.md)。

## 状态与必要守卫

| 阶段 | 必须证明 | 不能据此推断 |
| --- | --- | --- |
| Source ready | 当前配置、SDK capability、scope与来源有效 | 全目录或正文完整 |
| 显式远端目录 | 分页完整或明确 partial；stable ID、locator、enabled 和显式 View 正确 | Default 已安装或正文已投递 |
| 本地 V/S | Default 根及 Requires 完整文件、唯一真实路径与服务代次一致 | 用户请求已接受或永久 pin 已建立 |
| acquisition | 选择所需文件完整、owner/File/hash正确、权限有效 | 已投递或active |
| 当前请求 | 正文/资源和effect进入实际provider/serializer | 模型自然使用成功 |
| turn与会话 | 真实完成与当前分支合法绑定 | 另一个宿主、模型或未来权限仍有效 |

取消、缺失、权限、预算不足和迟到结果都保持实际失败。未选择Members不读正文；Requires按明确当前闭包获取。相同名称或相同字节不能合并不同来源身份。普通消费零语义写入，cache命中不制造新验证时间。

## 现有入口

- 代码范围：对应当前 SDK、adapter、pi-local-catalog、host-prepare、session、resource 测试；完整检查 `bun run check:broker`。
- 接线：`node scripts/skill-consumption-contract.mjs check-gates`，只验证现有入口确实被check/CI调用。
- 独立包：`scripts/verify-artifacts.mjs` 及其既有安装后SDK verifier；见 [installed-consumption](installed-consumption.md)。
- 状态与反例：[consumer-state Skill](../../verify-notion-consumer-state/SKILL.md)，保留 observations与consumer-state现有映射。
- 实际Pi：保留的 `scripts/notion-sdk-pi.mjs`，按选定场景检查实际工具与serializer。
- 真实日用：[安装/候选助手](daily-installation-ui.md)，AH-1370 在三机普通入口切换后执行。

当前 [Source 发现](source-configuration-discovery.md)、[本地分发](local-distribution.md)、[激活/资源](activation-snapshot-resources.md)、[会话缓存](session-cache-recovery.md)、[候选选择](dollar-completion-selection.md) 分别维护有限断言。旧总矩阵、CLI fixture、默认双宿主和历史证据合同不再是当前可执行地图。

## 成本与边界

按实际请求/字节计量：metadata、正文、资源、最终HTTP与模型usage分开。保持100条分页和现有limit/取消控制；不为省请求截断正文，不为验证而重复全文下载。冷、warm、拒绝、恢复使用真实缓存状态；不能用重复snapshot ID证明零网络。

当前实际请求内容唯一性沿 [context-once](../../verify-context-broker/features/context-once.md)。源码 oracle 只证明其断言，受控 HTTP 只证明请求边界；真实服务、实际 Pi、模型和 UI 各有结果。OMP/Tern 延期；原生终端以本轮实际动作的证据判断。

修改Skill时运行既有routing/contract测试并核对链接。结构检查通过不是独立agent已能冷启动使用；未做独立评估时明确 `instruction_evaluation:not_run`。不新增总runner或证据平台。
