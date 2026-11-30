# 当前独立安装消费

按 [integration Skill](../SKILL.md) 绑定同一 CLI commit 构建出的 CLI/SDK 与真实 decoder。执行已有 `scripts/verify-artifacts.mjs`，由它打包、独立安装并调用 `scripts/verify-notion-sdk-installed.mjs`；不要再包一层安装 runner。

输入是同提交生成的 current HTTP fixture 与 `sdk-source-fixture.mjs`。安装后的真实 CLI/SDK 字节必须与 runtime manifest 一致，SDK 4、Consume 2、Resource Read 2 与 SKILL_REF_VERSION=2 capability 完整。组合 catalog-directory capability 已退役，旧字段也应失败。错包、错 hash、缺资源、退役命令及旧参数不能回落开发 shim、发布版或 checkout 缓存。

检查显式启动同包 CLI 的独立 `service run`，记录 PID、入口与 hash；结束仅关闭自有服务。空客户端经服务访问真实受控 HTTP：完整分页目录与 Files、主文、warm 复用、use、标量/批量资源、二进制、wrong owner/scope 和取消。HTTP 账本包括服务全部工作。语义写入为零，正文消费不启动 CLI 子进程；macOS 精确 `/bin/ps -p PID -o lstart=` 是引用回收的进程身份读取，单独计数，不能掩盖其他子进程。随包 Skill 的主文与每个参考资源都要在独立安装目录可读。

读取本次 manifest、commands、current-sdk/result、consumer-service 与 HTTP 日志，不只看退出码。该入口验证真实本地消费服务，但不启动 Pi，不能证明 live Notion、模型、原生终端或日用安装。AH-1370 的三机采用沿 [实际 Pi 地图](daily-installation-ui.md) 单独执行；OMP/Tern 延期。
