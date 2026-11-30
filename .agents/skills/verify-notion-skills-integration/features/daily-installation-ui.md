# 实际 Pi 日用安装与界面边界

普通多机更新沿 [next 交付合同](../../../../docs/next-worktree-delivery.md) 使用同一配对归档和各机独立安装，核对普通入口与新 Pi 进程。下文 `plan/run/aggregate` 保留 AH-1197/AH-637/AH-1198 的历史 worktree 专项；它要求真实 next checkout，不应把独立安装目录伪装成 worktree。`scripts/verify-pi-daily-candidate.mjs` 是导入的实现模块，没有独立 CLI。真实表切换后，先核对有效 Pi 配置实际加载的安装，不能把工作树或独立临时包成功称为日用成功。

普通入口验收必须执行实际 PATH launcher 与正常 shebang，不把它替换成显式 Node。实际 Pi 可与 launcher 同 PID，也可经过保留进程的 Volta／shell 包装；后一种情况用现有 OS PID、PPID、启动时间双采样证明完整归属链，再以实际 Pi PID 归因 SDK 与 HTTP。wrapper 文本包含包路径不构成身份证明。

## 普通安装的跨会话缓存

明确的非 Default 缓存、TTL、库选择或会话复用变化，按实际影响选择 [受控 Pi 场景](session-cache-recovery.md#新进程复用)，再对实际日用安装运行。Default 分发与原生接纳另沿 [本地分发](local-distribution.md) 的 local-distribution 场景验证，不能由显式缓存场景代填：

```sh
node scripts/verify-pi-daily-installation.mjs cache-plan --config /absolute/owned/current-cache.json
node scripts/verify-pi-daily-installation.mjs cache-run --config /absolute/owned/current-cache.json --live
```

将配置中的占位值替换为实际输入，`evidenceRoot` 使用本轮未占用的自有绝对路径：

```json
{
  "version": 1,
  "scope": "ordinary-pi-cache-reuse",
  "brokerRoot": "/absolute/independently-installed/broker",
  "library": "REPLACE_WITH_CANONICAL_LIBRARY_ROOT_UUID",
  "query": "REPLACE_WITH_ONE_ACTUAL_SKILL_NAME",
  "evidenceRoot": "/absolute/owned/current-cache-result",
  "expectedMaxAgeMs": 3600000,
  "consumerService": {
    "entry": "/absolute/ordinary/paired/ntn-skills/dist/ntn-skills.js"
  }
}
```

可选 `pi` 为普通 `pi` 或其实际入口绝对路径，`cwd` 为日用工作目录绝对路径。
`brokerRoot` 必须是正常 Pi 配置实际加载的独立安装包；本动作不要求历史 next worktree。
保留正常 HOME、agentDir、配置和 Store，不清缓存或预植制品。`consumerService.entry` 是普通配对 CLI 的规范绝对路径；控制端观察同一 Store 的完整服务窗口，并在结束后恢复普通 supervisor。`expectedMaxAgeMs` 校验实际正文策略，不改写策略；已有内容不冒称冷读。

D 进程先通过公开 find 和 doctor 诊断；A/B 使用两个独立 Pi 进程和空 session。
A 是基线正文消费，允许如实计数的 Source HTTP；D 的目录诊断不等于正文预热。
核 B 的 Skill 根与实际 Requires 来自 `local_cache`，consume HTTP 为 0，snapshot 和 `validated_at` 沿用 A，完整正文进入实际 provider 请求。
分别记录目录、consume、其他 HTTP 和阶段时延；目录过期可刷新，Library 根结构 children 请求保留真实物理分类，不能隐去或改报成零正文请求。
本动作不判断目录刷新是否必要。非 Default 受控场景在全部 Default=false、没有同期后台工作时验证暖窗口零请求；普通生产服务的启动、后台观察/安装、重试和恢复全部单列，不能把 warm consume HTTP 为 0 写成总成本为 0。物理 HTTP 只计一次，客户端 metrics 提供归因；服务未计量的 OAuth/MCP/Git wire 保留未知或用完整观测补齐。
A/B 都通过实际 Pi RPC 提交 D 的公开 `find` 结果中的同一个 `$name@source`；别名、page、原始 prompt 和完整 provider 请求一并保留。这证明 `$` 消费路径，不代替菜单、按键或终端首帧的 PTY 验收。
现场 Skill 的 Requires 数量按实际记录；无 Requires 的现场结果不覆盖闭包正例，该正例由受控场景执行。

`cache-plan` 只准备输入；`cache-run --live` 证明普通安装、真实 Notion 与实际 Pi serializer 的缓存链路，受控 provider 不证明模型理解或自然任务。
两者不替代 next 交付或下面的 metadata `run/aggregate`；后者仍要求 provider/tool/body 为 0，不将缓存正文复验混入其成绩。

### GitHub Source 正文的 HTTP 归因

普通 SDK 的 canonical GitHub blob 读取使用原文响应，metrics 可能没有 response request ID
或 HTTP status。若本次基线可能读取此正文，配置可增加 `githubProviderBindings`，其值严格为
`{path,bytes,sha256}`，三字段均必需，路径为实际 canonical 绝对路径。它指向下列独立证据索引：

```json
{
  "version": 1,
  "kind": "ordinary-pi-github-provider-bindings",
  "library": "REPLACE_WITH_CANONICAL_LIBRARY_ROOT_UUID",
  "bindings": [{
    "evidence": {
      "path": "/absolute/owned/actual-capture/state.json",
      "bytes": 1234,
      "sha256": "REPLACE_WITH_64_HEX_ACTUAL_CAPTURE_SHA256"
    },
    "library_pointer": "/library_binding",
    "source_pointer": "/source",
    "owner_pointer": "/new_owner"
  }]
}
```

三个 JSON pointers 指向同一份已捕获原件；已有 owner 可以用 `/existing_owners/0` 等实际位置。
loader 核实际 Library/Source/Skill 的父库、page、ready、双向 Origin/Skills 关系、Skill/Main ID，
以及 Source accepted 的 upstream/commit/revision 和 `plan.base.source.files` 中唯一 Main
的 path/Git OID/bytes/SHA/mode。必须先取得这些独立事实，不能从待归因 HTTP URL 反填仓库。
多机映射须保留原 capture 字节与上层 custody；绑定文件及 capture 在运行前后重新核 bytes/SHA。
该输入仅供验证器使用，普通 Pi 仍收到原 `$name@source`，不向模型注入正文，也不预植缓存。

支持 SDK 的两条固定 GET 原文路径：`https://api.github.com/repos/<owner>/<repo>/git/blobs/<40-hex-oid>`，
以及 `https://raw.githubusercontent.com/<owner>/<repo>/<40-hex-commit>/<source-path>`。
两条预期 URL 都从独立 Source 事实构造；raw 路径按 SDK 对 `source_path` 的每段执行
`encodeURIComponent`，不接受 branch、观察 URL 反填的 commit/path 或自定义 endpoint。
被动 undici observer 保留完整 URL、实际 encoding、raw 和解压后 bytes/SHA，
只在内存保留最多 16 MiB，支持 identity/gzip/deflate/br；不改请求、流或缓存，不落正文/凭据。
验证器逐次核同 PID 的 SDK consume、完整实际 ready Source Main 正文及 owner/ref/snapshot，
再以独立 Source repo/blob 和正文摘要绑定唯一 HTTP 200。实际 request creation/end 必须在该
SDK operation 与 attempt 窗口内，HTTP/SDK/消费账本与原进程均已完整关闭。
同一 owner 的 API 与 raw URL 共同计入唯一性：即使先前请求失败或截断，也不能隐藏一次
transport 切换；不同 Requires 正文仍各自按独立 owner 归因。
SDK 的 null request ID/status 原样保留，另列 `provider_binding`，请求仍计入 SDK/Source/consume
成本，并单列 `provider_requests`。时间窗口只能收窄候选，不能代替正文与 Source 身份。

缺输入、旧 raw 缺正文摘要、错 repo/owner/blob、截断/未知 encoding、重试歧义或未关闭证据
均拒绝；保留旧失败，不补造缺失字段。custom JSON/base64 API 与其他 provider 不在此窄回退
范围。Notion 仍必须有独立匹配的 response request ID，B 的零
consume HTTP 和下节即时 A/B 的全目标零 HTTP 门不变。未归因的其他插件/host HTTP 单列，
不声称全局 HTTP 或 Git 为零。

### 首次物化后的即时复用

需要证明首次物化 F 结束后立即由新 Pi 复用时，在同一 `cache-run` 配置增加实际 F 回执的不可变绑定：

```json
{
  "immediateReuse": {
    "result": {
      "path": "/absolute/owned/actual-first/result.json",
      "sha256": "REPLACE_WITH_64_HEX_ACTUAL_FIRST_RESULT_SHA256",
      "bytes": 1234
    }
  }
}
```

`bytes` 可省略；其余字段必需。F 真实退出并保存回执后才生成这份配置，随后立即调用
`cache-run --live`。预先只准备模板，不猜 F 的结果、page 或 hash。字段缺省仍为 D→A→B；
字段存在但无效会在 Pi 启动前失败。即时模式执行 F→A→B→D，D 不得提前消耗目录有效期。

入口重读 F 的原进程 close、SDK settlement、native session、完整 graph 和逐份 provider wire，
按该 session 的 selected short-ref 绑定完整正文。F 必须已成功且未超过五分钟；
它的 query、Library、physical page、实际 Pi/runtime 与当前配置一致。
A/B 使用 F 的原始普通 `$name@notion` 输入及实际 graph 所选目标。后置 D 的真实 find
须确认同一 selection/page。管理、Store 和原首物化准入仍由原入口负责。

A 和 B 从进程启动到 close 的全部目标 Source HTTP、SDK HTTP、consume HTTP 均须为 0，
包括目录、metadata 和根结构请求。每阶段关闭后立即检查，失败不启动后继。
F/A/B 保持同一完整 graph、body/ref、snapshot、version、`validated_at` 和当前 eligibility；
只允许 F 的 `refresh/product` 转为 A/B 的 `default/product`，不延长 TTL。
F/A/B/D 各有新 PID/session，B 完成必须距 F prompt 完成少于五分钟。
`result.phases` 按 A、B、D 排列；按 phase 名读取 B，不能把最后一个 D 当作暖读。

### 普通插件的 Git 归因

普通 Pi 可加载会执行本地 Git 的插件。需要区分来源 Git 与本地插件时，控制器调用
`scripts/ordinary-pi-git-attribution.mjs`，保留所有原始 spawn/close、完整 argv/cwd/stack。
配置 version 为 1、kind 为 `ordinary-pi-git-attribution`，含绝对 `cwd`、`piRoot`，以及
`observer`、`git`、`plugin.package`、`plugin.captureModule`、`plugin.sessionModule` 五份
`{path,bytes,sha256}`。plugin.kind 固定为 `pi-subagents-watchdog-baseline`。
路径必须是实际规范路径；package 和两个 bundle 模块是已审阅的现役 pi-subagents 代码。

```sh
node scripts/ordinary-pi-git-attribution.mjs capture --config /absolute/owned/git.json --out /absolute/owned/before.json
# 在两次 capture 之间执行原 F 和即时 A/B/D，保留每个 Pi 的实际 observer 账本。
node scripts/ordinary-pi-git-attribution.mjs capture --config /absolute/owned/git.json --out /absolute/owned/after.json
node scripts/ordinary-pi-git-attribution.mjs classify --config /absolute/owned/git.json --before /absolute/owned/before.json --after /absolute/owned/after.json --ledger /absolute/owned/A.jsonl --ledger /absolute/owned/B.jsonl --ledger /absolute/owned/D.jsonl --out /absolute/owned/git-result.json
```

capture 只读文件，无 `--live`；输出须为新文件。observer 按实际 spawn 的 PATH/cwd 解析
可执行文件，在 spawn 前后读取同一规范路径的 bytes/hash，写入 `git_executable`，
不能用控制器的 `which git` 代证。无法解析、路径漂移或字节不符均保留 unknown。
只有匹配完整已绑定调用栈和精确本地 `rev-parse --show-toplevel HEAD` 参数、独立于 SDK，
并观察到原 child close 的调用才计 known_local。结果分别列 source、known_local、unknown；
source 或 unknown 非 0 失败。known_local 始终保留原计数，不写 global Git 0，
也不把异步子进程观察扩展为 sync/worker 证明。运行后才读取的插件 hash 不能倒证旧运行。

## 历史 worktree 与候选入口

```sh
node scripts/verify-pi-daily-installation.mjs plan --config /absolute/current-daily.json
node scripts/verify-pi-daily-installation.mjs run --config /absolute/current-daily.json
node scripts/verify-pi-daily-installation.mjs aggregate --config /absolute/current-delivery.json
node scripts/verify-pi-daily-installation.mjs candidate-plan --config /absolute/current-candidate.json
node scripts/verify-pi-daily-installation.mjs candidate-run --config /absolute/current-candidate.json --live
```

这里的绝对路径必须替换为本轮自有配置；缺输入保持 not_run 或具体 blocked，不创建虚假配置来取得退出 0。

| 动作 | required_inputs 与结果边界 |
| --- | --- |
| plan/run | version:1；同一新 delivery:{id:UUID,startedAt:UTC_ISO}、预期 library 根 UUID；实际日用包注册、source 配置、配对 roots/archive/hash、embedded CLI/SDK 和 entry hash、自有 evidenceRoot。run 还核正常 PATH、expectedFindRecord 和适用的 namespace review；plan 只输出准备信息。 |
| aggregate | version:1；同一 delivery、library、worktrees、cliRoot/brokerRoot；receipts.pro/mini 为两份本次日用 result.json 的绝对路径。重验真实 origin/next、当前构建、不同机器与完整 version:2 日用回执；单机、旧回执、候选、source-only 或缺项不通过。 |
| candidate-plan | version:1；自然旅程使用 scope:notion-agent-workflow 及 scenarioFile/scenarioId/profile/bindingsFile；原项目预检 scope 保留其 turns/expectedBodies。输出 prepared_not_executed。 |
| candidate-run --live | 自然旅程按 [工作流 Skill](../../verify-notion-agent-workflows/SKILL.md) 和 [当前候选配置](../../verify-notion-agent-workflows/references/running.md#当前候选配置) 绑定实际 fixture、独立配对包、明确的 verification 源码／远端／构建归档、source/library、注册位置与 evidenceRoot；原项目预检按其现有包/归档/所有权输入。正式模型为 magpie/group/worker、thinkingLevel:high。 |

## 准备历史 worktree 日用配置

先按 [next 交付合同](../../../../docs/next-worktree-delivery.md) 确定两机的同一目标提交和新 `delivery`。
以下是 `plan/run` 的完整配置形状。把全部 `REPLACE_`、绝对路径和示例数字换为实际输入，
再保存到本轮自有目录。`packageCount:2` 和 `packageIndex:1` 只是类型示例，index 从 0 开始。
不要沿用默认的 21 个包或第二个 slot 来猜当前安装。

```json
{
	"version": 1,
	"library": "REPLACE_WITH_EXPECTED_LIBRARY_ROOT_UUID",
	"delivery": {
		"id": "REPLACE_WITH_NEW_SHARED_UUID",
		"startedAt": "REPLACE_WITH_CURRENT_CANONICAL_UTC_ISO"
	},
	"worktrees": {
		"cli": { "root": "/absolute/cli-next", "commit": "REPLACE_WITH_40_HEX_CLI_COMMIT" },
		"broker": { "root": "/absolute/broker-next", "commit": "REPLACE_WITH_40_HEX_BROKER_COMMIT" }
	},
	"cliRoot": "/absolute/cli-next/packages/cli",
	"cliArchive": "/absolute/owned/archives/ntn-skills.tgz",
	"cliArchiveSha256": "REPLACE_WITH_64_HEX_CLI_ARCHIVE_SHA256",
	"cliEntrySha256": "REPLACE_WITH_64_HEX_RAW_CLI_SHA256",
	"cliShim": "/absolute/normal-path/ntn-skills",
	"brokerRoot": "/absolute/broker-next/packages/context-broker",
	"brokerArchive": "/absolute/owned/archives/pi-context-broker.tgz",
	"brokerArchiveSha256": "REPLACE_WITH_64_HEX_BROKER_ARCHIVE_SHA256",
	"embeddedCliSha256": "REPLACE_WITH_64_HEX_EMBEDDED_CLI_SHA256",
	"embeddedSdkSha256": "REPLACE_WITH_64_HEX_EMBEDDED_SDK_SHA256",
	"packageCount": 2,
	"packageIndex": 1,
	"findQuery": "REPLACE_WITH_REVIEWED_QUERY",
	"expectedFindRecord": {
		"selection": "REPLACE_WITH_QUALIFIED_SELECTION",
		"kind": "REPLACE_WITH_FIND_KIND",
		"source": "REPLACE_WITH_FIND_SOURCE",
		"page": "REPLACE_WITH_FIND_PAGE"
	},
	"evidenceRoot": "/absolute/owned/current-delivery"
}
```

按这些来源逐项填值：

- `library` 是本次预期消费的根 UUID。它不配置或覆盖产品默认库；实际普通 SDK 的
  `library-selection` 必须零 HTTP，`library` 和 `list` 必须归属于该根。
  source 名称或 Skill 名称相同不能代替 Library 身份。Source 省略 `library` 时，
  普通 CLI 全局配置仍须有正确的 `default_library`。
- 从真实 package 注册读回包总数和目标 slot。`configurationSnapshot` 读取正常
  `~/.pi/agent/settings.json` 及正常 Broker source 配置，校验 slot 指向 `brokerRoot`。
  它不接受 source override；启用的 Notion source 不得携带已退役的 `command`、`prefetch`、`cacheDir` 或 Default View 配置。
- `cliRoot` 和 `brokerRoot` 必须是对应 next checkout 的 packages 路径。
  归档来自本轮配对的实际打包或安装检查。`packageClosure` 逐项比较归档成员和这些目录中的字节，
  同版本字符串不能代替。分别计算归档、`cliRoot/dist/ntn-skills.js`、
  `brokerRoot/dist/ntn-skills.mjs` 和 `brokerRoot/dist/ntn-skills-sdk.mjs` 的 SHA-256。
  [文件身份命令](../../../../docs/current-context-candidate.md#freeze-file-identities) 也可输出 bytes。
- 在正常 PATH 上用 `command -v ntn-skills` 得到 `cliShim`。直接入口或 symlink 必须落到
  该 `cliRoot/dist/ntn-skills.js`。若使用 Volta，还须在同一配置增加
  `voltaIdentity:{"executable_sha256":"实际 volta SHA","dispatcher_sha256":"实际 volta-shim SHA"}`。
  取正常 PATH 的 `volta` 及其真实目录中的 `volta-shim` 原件计算，不猜 wrapper。
  `verifyDailyCliShim` 会调用该 Volta 的 `which ntn-skills` 并核实际 entry。
- 用实际公开 `/context-broker find 查询词` 的 metadata 结果冻结 `expectedFindRecord`。
  `selection` 是 `$` 行去掉首字符 `$` 后的完整值；`kind`、`source`、`page` 原样取同一记录的字段。
  不从名称拼 namespace，也不从旧会话猜 page。`validateDailyFind` 要求该 selection 恰好出现一次，
  且整个四字段对象精确相等。当前目标查不到时报告阻断。
- 保留普通 Pi 原生入口或现役 exec shim。回执分别记录 launcher 路径/hash 与被动观测的
  `host_process`：同一 owned PID 的实际 Pi package/bin/entry、Node executable/version、RPC 参数及退出。
  SDK observer 必须归属同一进程；launcher、Node、entry、package manifest 前后字节不变。
  wrapper 文本中的路径、runner 自身 Node 版本或缺少实际进程的回执不能通过 aggregate。

上述读取受现有访问权限约束。若执行环境不允许读取日用配置，按交付合同记 `blocked`，不要换路径绕读。
配置本身不含 token。`plan` 展示准备信息，不验证所有原件，也不证明 `run` 已成功。

SDK 4 验证根结构会读取该根的直属 children。HTTP observer 仅保全 ID、parent 和分页
状态，独立建立 root→直属 Database→Data Source 的绑定，不保存正文或字段内容。
`library` 操作只可读取认证、该根和这些结构描述；未完成分页、外根 child、孤立
Data Source、任意 Skill/File blocks 或 markdown 都会失败。`list` 的数据源查询也须
位于已验证的根内；View 列表须指定该根内的 Database，View 自身的独立响应还须证明
其 Database 和 Data Source 归属，再允许该 View 的查询。其他页面、properties、外库
View 和全局搜索不符合此日用检查。回执分别记录 `notion_body_requests` 中真实的根结构请求、
`metadata_http_requests` 与 `skill_body_reads:0`，不把根请求改报成 metadata 或隐藏计数。

### 只为已审阅的外部目录诊断提供例外

Doctor 无 namespace 失败时，省略 `namespaceDiagnosticsReview`。只有已确认不属于本次交付库的
外部目录失败，才在配置加入实际审阅文件的引用：

```json
{
	"namespaceDiagnosticsReview": {
		"path": "/absolute/owned/external-namespace-review.json",
		"sha256": "REPLACE_WITH_64_HEX_REVIEW_FILE_SHA256"
	}
}
```

该文件的完整形状如下。它记录实际审阅事实，不是生成成功的命令模板。
保留真实 Doctor 的完整失败行，包括前导空格；不能填示例值来消除失败。

```json
{
	"kind": "reviewed-external-catalog-diagnostics",
	"status": "outside-delivery-scope",
	"sourceDatabaseId": "REPLACE_WITH_CURRENT_ENABLED_SOURCE_DATABASE_ID",
	"declaredDatabaseIds": ["REPLACE_WITH_REVIEWED_EXTERNAL_DATABASE_ID"],
	"routerNames": ["REPLACE_WITH_ACTUAL_EXTERNAL_ROUTER_NAME"],
	"namespaceDiagnostics": ["REPLACE_WITH_COMPLETE_ACTUAL_FAIL_LINE"],
	"catalog": {
		"path": "/absolute/reviewed/catalog.yaml",
		"bytes": 1234,
		"sha256": "REPLACE_WITH_64_HEX_ACTUAL_CATALOG_SHA256"
	},
	"reason": "REPLACE_WITH_REVIEWED_SCOPE_AND_AUTHORIZATION_REFERENCE"
}
```

`run` 核 review 文件 hash，再核 catalog 原件的 hash 和 bytes。`validateDailyDoctor` 只接受
已列出的外部 `CATALOG_MEMBER_UNAVAILABLE` 行；当前 source 的库、必需 selection 所在 router、
新失败或变化后的行仍失败。没有已完成的范围审阅就保留失败，不能为了通过新写例外。

## 项目级候选与自然任务

候选配置的完整 JSON、`ownershipReceipt` 和当前 v2 `artifactReceipt` 来源见
[项目级候选准备](../../../../docs/current-context-candidate.md#configure-the-project-candidate)。
它们不是上面普通日用配置的附加 flags。两机 `aggregate` 配置仍沿
[next 交付合同](../../../../docs/next-worktree-delivery.md#每次更新的完成条件) 使用两份本次原始日用回执。

沿配对 CLI 合同索引 C10/T21 检查每个入口的 required_inputs；双机交付以 [next 工作树交付](../../../../docs/next-worktree-delivery.md) 的同一流程收口。run 与 aggregate 验普通日用装载和 metadata，仍将正文与模型任务记为 not_run；candidate-run 是项目级候选，不能代替两机普通日用入口。计划和帮助都不算执行成绩。运行前阅读实际输出并消除配置/字节/协议不匹配，不把旧 source.command 或旧 selector 加回产品。

T16/T17 沿 [工作流 Skill](../../verify-notion-agent-workflows/SKILL.md) 的自然 scope 使用同进程有限事件：采用 A、真实发布 B 并独立读回、继续 A、只看 B、继续 A、明确采用 B。普通继续保持原进程；restart/fork/compact 各有真实入口和分支证据。源码或受控结果不代填，未执行项仍为 not_run。

T22 的本地充分负例在 daily 普通 Pi 中证明目标由原生全局发现加载、远端目标在实际模型目录可见，再用 tool-attempts 断言 notion_use 尝试为零（含失败与撤回）。全工具 toolCallCount 不能替代专门计数。适用远端任务增加 no-native-skills 对照；-ns 不清除 Broker local。保留必要远端、真正歧义、等价与互补等独立判据。

分别观察：当前 Source可发现；目录完整；实际选择绑定；完整正文/资源进入实际provider/serializer；取消不产生迟到激活；turn完成；后续会话按固定选择恢复。真实模型需要成功响应及实际任务证据，不由 mock、receipt 或模型自述代填。

受控实际 Pi 的 SDK 场景仍在 `scripts/notion-sdk-pi.mjs`，先读 `--help` 并使用匹配的安装/输入。包检查只证明包与HTTP，二者均不能自动证明日用有效配置。

## 界面范围

原生终端候选、Tab、光标、焦点和菜单操作必须实际驱动并观察。Pi 的 `$` 专项沿 [候选地图](dollar-completion-selection.md) 运行实 Editor 回放与当前 `scripts/pi-dollar-pty.mjs`，分别记录首次菜单、服务完成后下一独立输入的接纳、原生 `/skill:` 补全、Esc、高亮身份、排队输入、网络故障及实际正文交付。受控 PTY 与每机普通安装读回各自留证，不能互相代替。旧 CLI fixture PTY、OMP adapter、Tern companion 和对应 daily UI 驱动已删除；OMP/Tern 新适配延期，不把 Pi 结果外推为其他宿主支持。

清理仅限本轮自有进程与绝对scratch路径，经系统Trash。不要复制用户凭据、重置用户会话或以全局重装绕过身份问题。结果分别记录源码、安装、SDK/HTTP、Pi、真实Notion、模型和UI。
