# 本地分发与 Pi 接纳

当前合同由配对 CLI 的 `docs/local-distribution.md` 和 AH-1370 维护。沿 [integration Skill](../SKILL.md) 验 SDK 4、Consume 2、Resource Read 2 与实际安装，沿 host-prepare、installed-entry、pi-local-catalog 和 session 回归核宿主守卫。

## 唯一所有者

Notion 管理最新内容。CLI/core 持有唯一真实文件 Store、完整包与引用，独立用户服务拥有远端观察和安装。Default 资格是 Enabled 且 Default Context 且 kind 不是 prompt，包含 router。服务完成根与全部 Requires 的真实文件后，原子发布本地视图 V 和受管软链 S。业务 Default-off 撤下目录，不释放已接纳会话的固定引用。

Broker 只读取本地 V。它不启动远端刷新计时器，不写正文副本、stub 或第二份候选事实。Pi 接收 core Store 的真实路径。受管 S 不再作为另一份 Pi 发现输入；普通本地 Skill 保留自己的来源。显式 `notion_list(view=...)` 仍是一次远端查询，不能改变 Default 权威。

## 接纳边界

冷 session_start 与下一独立用户 input 可以接纳新 V。同一 activity 的 steering、follow-up、retry、continuation 保留原目录，直到真实 agent_settled。Pi 1.6.0 的最小 bridge 只替换同一个 ResourceLoader registry，使模型目录、原生命令、get_commands 和补全一起更新。启动和首次 `/reload` 共用 `_buildRuntime` 捕获点；消息注入不能代替命令更新。

接纳前原子 reserve 本次 V 与仍有效的旧 pins，菜单观察不 commit。只在匹配的实际用户输入被接受时 commit；取消、过期、被覆盖或迟到的候选必须释放。过期 commit 拒绝旧候选，不能把随后正文接到新请求。session switch/branch 释放不再活动的实例，新会话读取历史绑定前重新 reserve。

非 Default 继续明确远端发现和按需消费。已固定且本地完整的读取与导出直接使用 core 文件，即使服务停止也能完成；缺字节才发起明确的服务准备，不能在服务失败后回退到旧协议。Builtin 随包离线消费。

## 实证

运行 `scripts/notion-sdk-pi.mjs --scenario local-distribution` 的实际安装场景。保留服务首次安装、Default-off/on、原生 root 加 Requires、get_commands 变化、服务停止后的资源读取和每段总 HTTP。provider oracle 对原生正文核精确路径、名称及 Pi 的完整投影，原文件的 frontmatter/换行另按 bytes/hash 保留。

真实终端补全、旧进程 `/reload` 与转换后会话恢复需要各自实际动作。RPC 无公开 reload 命令；已有扩展的 `ctx.reload()` 与 TUI `/reload` 是真实入口。转换过持久历史的会话必须重开，reload 不会自动重读 SessionManager 已载入的历史。未执行的层级保持 not_run。成本包括服务后台观察、安装、重试、恢复与用户请求，不以 PI 请求减少代替总收益。
