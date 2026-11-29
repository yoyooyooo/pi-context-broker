# Broker 参考

[English](./reference.md) | [中文](./reference.zh-CN.md) · [项目概览](https://github.com/yoyooyooo/pi-context-broker/blob/main/README.zh-CN.md)

Pi/OMP broker 的完整配置、发现与注入参考。首次使用先看[快速开始](../README.zh-CN.md#快速开始)。

[Skills](#skills) · [Routers](#routers) · [配置](#配置) · [Sources](#内置-sources) · [规则](#rule-files) · [命令](#命令) · [补全 CLI](#补全-cli)

### Library 身份与会话选库

Source 使用 `library` 配置根页面 UUID 或 Notion URL，即 CLI 初始化返回的
`library.library_id`。Skills、Files、Records、Sources 四张直属子表的 ID 是物理绑定，
不能作为选库参数。SDK 4 校验 descriptor v2、根页面与四张表；空库同样先验证绑定。
旧的 `source.database`、`--database`、`--entry` 选择参数不再支持。

Broker 通过同一 SDK 解析 CLI 全局 `default_library`，没有第二套全局默认库。
每次输入调用只读 `selectLibrary` 读取本地配置，配置中的默认库变化从下一次输入生效；
切到新根身份时调用 `resolveLibrary` 校验远端绑定，同根后续输入复用已验证的上下文。
`/context-broker library ROOT` 切换当前会话分支，`default` 选择 CLI 默认库。
Source 省略 `library` 时只绑定这一个默认库；所选根页面必须恰好匹配一个启用的 Source。
切库失败保留 blocked 请求，后续默认操作不会回落到之前的库；修复后明确重选。
命令只接受根 UUID、Notion URL 或 `default`。无效参数在接收选库请求之前报错，不改当前选择。
明确的 Notion View 或 Profile 查询始终限定到所选 Library。Broker 不再有 Source 级 Profile 或 Default View 覆盖；CLI 策略和查询结果都不替代服务发布的本地 Default 视图。

每次 interactive/RPC 输入被接收时冻结 Library。A 切 B 只改变后续提交的默认发现、
新候选范围和 `notion_ctl` 的 `cli_source: null`。已经发出的短引用、已接收任务、活跃根与快照 pin
保留原身份。带完整 `library=ROOT_UUID` 的引用可路由到其他已启用 Source，
不改变默认库。CLI 管理和消费统一传返回的根身份：`--library ROOT`。

普通 `$name` 和默认发现只查询当次接收输入时选定的 Library。明确的 `$name@source`
或配置的 namespace 按需查询对应已启用来源，然后保留其完整根身份。同次输入可以明确使用
多个 Source；外库结果不会进入默认菜单或改写 Profile。元数据工具省略 `source` 时使用
已接收任务的 Library，明确指定时只查询该启用的 Source。


## Skills

Context Broker 通过原有 `skillRoots` 和内置 filesystem source 发现 `SKILL.md`，通过内置 Notion source 发现远端 Skill 元数据。

原有 roots 的 `$` 发现与配置驱动的 Skill 调用均按 root 顺序扫描，同一规范化 Skill 名称只保留首个命中的记录。Source 记录保留独立 identity 和 canonical token，见[内置 sources](#内置-sources)。希望优先使用已分发版本时，把运行时目录放在源码目录前面。扫描会跟随目录和 `SKILL.md` 软链接，但保留发现时的路径作为相对引用基准；断链和指向祖先的循环链接会跳过，深度、忽略目录和文件大小限制仍然有效。这不会重写 Skill 正文中的链接或 Router 显式成员路径。

```markdown
---
name: design-review
description: Review architecture and API trade-offs.
autoload:
  enabled: true
  aliases:
    - architecture-review
---

Review the design for ownership, boundaries, failure modes, and migration cost.
```

`requireAutoload` 默认为 `true`，配置驱动的 Skill 调用和关键词规则仅匹配 `autoload.enabled: true` 的 Skill。显式 `$name` 查找和补全不受此开关限制。`CONTEXT_BROKER_REQUIRE_ENABLED` 可以覆盖配置调用和规则使用的开关。

## 随包 Skills

普通产品维护与 Source 同步默认使用实际配对包中的 `ntn-skills-maintain`、`ntn-skills-sync`。指引提供普通原生 `read` 所需的精确路径，只有 shell 时提供配对 CLI 的 `skills get NAME` argv，不预加载正文。`get` 默认输出 Markdown；`--path RELATIVE_FILE` 读取一个参考文件，`--full` 包含所有支持文件，`--json` 输出结构化结果。`skills list` 发现包内目录，`skills path NAME` 定位匹配当前包版本的实际目录。这些命令离线工作，无需 Notion 库或独立的 Skill 安装。工作流来源与数据目标分别选择：写入 Source 和 Library 必须明确，不隐式取第一个来源。普通业务 Skill 的发现规则保持不变。

明确选择的 Notion 团队流程保留精确来源、记录和已选版本。需要发现时查询该来源，再读取精确 ref；查看不代表采用。真正采用时调用 `notion_use` 加载 Requires，已经准备完整闭包时可复用。没有原生 use 工具但有 shell 时，沿所选来源的 CLI 执行 `use EXACT_REF --library ROOT_UUID --json`；CLI ref 必须是规范引用，不能使用会话 `sr:` 句柄。两条路线都不可用则报告无法采用。通用宿主使用实际可用的 `skill_prepare` purpose `use`。pending、partial 或访问失败都不能静默换成 Builtin。被编辑 Skill 本身只 inspect。本地和随包流程保留原生选择路线；已选指引保留到明确刷新。

`$ntn-skills@builtin`、`$ntn-skills-maintain@builtin` 和 `$ntn-skills-sync@builtin` 是 Broker 与独立 Tern query 随包提供的普通本地 Skill。只有配置了至少一个未禁用的 `type: notion` source，才会在 `$` 发现与补全中出现；零已启用 Notion source 时文件仍随包保留，但不会显示候选。即使尚未完成 Notion 连接/认证、没有全局 `ntn-skills` executable，已启用时也能离线读取随包入口与相对参考文件。选择、草稿与加载均使用普通 `$` 链路。

在 Pi 中，零已启用 Notion source 的普通本地会话不暴露 Notion 候选、工具或系统指引。明确初始化时，仍可通过 CLI 的 `skills get ntn-skills-maintain --path references/setup.md` 读取离线入口。日常 CLI 是 `ntn-skills list [--query TEXT]`、`read REF`、`use REF`；`files` 和 `export` 按需使用，管理命令收在 `ctl`。Pi 中需要执行已授权维护或同步任务时，按需发现 `notion_ctl`，用 `{cli_source:"SOURCE_ID"}` 取得所选来源的 executable 与 Library 根页面范围；这条路线要求 `bash` 已启用。取得目标范围不改变指引来源。OMP/Tern 演进延期。

私有随包内容使用 `builtin:<name>` 身份，启用后使用固定 `@builtin` 选择器。同名 filesystem 或 Notion 条目保持独立身份与选择器；namespace 为 `builtin` 的配置来源也不能冒用这三个官方 token。指向同一随包文件的物理别名先去重，再处理本地名字优先级。

升级 Broker/配套插件即可升级配对的 CLI、工作流与资源，扩展代码变化后重启宿主。随包 Skill 没有独立安装状态或更新流程。Notion 和显式配置的本地 Skill 保持各自的身份与生命周期。包版本变化不会静默替换当前任务已选中的指引。

宿主命令面保留 `/context-broker` 的 Library 选择、明确同步与诊断。CLI 任务通过普通 `$` 工作流或实际 CLI 完成，不再注册 `/ntn-skills`、专用 save 包装和 Tern 管理/schema 面板。

## Routers

Router 写在 discovery catalog 里。它注入索引，不注入完整成员文件。

Notion Router 使用 `ROUTER.md`；CLI 统一生成正文和确定性成员索引。Broker 只加载选中的入口。订阅 Router 只有在 CLI 已发布活动成员映射后才可用。

```yaml
version: 1
records:
  - kind: router
    name: workspace-collab
    description: Collaboration contexts for documents, chat, and tasks.
    aliases:
      - collab
    render:
      type: member-index
      rules:
        - This is a context router index, not a concrete skill.
        - Select the needed member before acting.
        - Read the selected member file before using member-specific details.
    policy:
      memberBody: read-before-use
      scope: members-only
    members:
      include:
        - docs
        - chat
```

输入 `$workspace-collab` 时，模型会看到 bundle 描述、policy 和成员列表。它不会自动收到 `docs` 和 `chat` 的正文，除非后续步骤读取它们。

规则也可以注入同一份轻量索引，而不加载成员正文：

```yaml
id: collaboration-keywords
inject:
  - router:workspace-collab
match:
  - contains:
      - 团队协作
```

规则目标必须显式使用 `router:` 前缀；不带前缀的目标保持原有的 Skill-only 行为。Router 规则只按已配置 discovery catalog 中的精确 name 或 alias 匹配，不做模糊匹配。

## 内容生命周期

CLI 目录只返回 `records`，每条必须包含 `id/kind/locator/name/alias/description/default_context/entrypoint/ref`。Broker 拒绝未知 kind、错误 locator 和旧 `skills/skill` 字段。选中消费将完整主文与文件清单绑定到同一 source、scope、record 和不可变快照；兼容路径的完整导出还核对 portable manifest v2 与每个文件。入口文件为 `SKILL.md`、`ROUTER.md` 和 `PROMPT.md`。

用 `$alias@notion` 显式选择 Prompt。每次提交新建 invocation、会话 generation 与 prepared 集合，同轮预检和派发共用固定快照；下一轮再次引用会完整加入本轮用户任务，保留原文与图片。Prompt 不进入原生 Skill、Default 安装、关键词自动激活或 system prompt。取消、超时和切会话阻止旧轮派发。双宿主及 detached 补全在 v1 中共享 `identity/kind/source/ref` 与原 UTF-16 编辑范围；接受候选只改草稿。

`agent_start` 释放 preparation 后，本轮已提交的 Prompt 快照仍决定入口与资源读取，上游更新不会替换本轮资源。轮次结束、取消、重置/刷新和会话边界清除这份权限；新提交重新准备正文与资源，不写入会话级 loaded 标记。

旧 Bundle catalog 和 session 标记通过 `node scripts/migrate-content-assets.mjs INPUT OUTPUT` 显式转换。运行时只接受 Router；转换写独立输出，保留不可变快照和资源路径。
转换限于 catalog 记录及已识别的 Broker session envelope/details。正文、不可变 snapshot ID、资源路径和未知嵌套字段按原值保留；只迁移 schema 所属 kind、Router 引用及来源回执身份。混合 catalog 结构及非法 member 在输出前失败。仓库根目录可执行独立回归 `bun test scripts/migrate-content-assets.test.mjs`。

## 配置

配置解析顺序：

1. `CONTEXT_BROKER_CONFIG`
2. `<agentDir>/context-broker/config.yml`
3. `<agentDir>/context-broker/config.yaml`
4. `<agentDir>/context-broker/config.json`

设置了 `PI_CODING_AGENT_DIR` 时，`agentDir` 使用该路径。否则使用宿主默认值：

- Pi: `~/.pi/agent`
- OMP: `~/${PI_CONFIG_DIR:-.omp}/agent`

完整配置示例：

```yaml
skillRoots:
  - ~/context/skills
extraSkillRoots:
  - ./.agents/skills

# 不设置时，broker 使用配置文件旁边的 rules 目录。
ruleRoots:
  - ./context-broker/rules

discoveryCatalogs:
  - ~/context/catalogs/workspace.yaml
extraDiscoveryCatalogs:
  - ./context/catalogs/project.yaml

requireAutoload: true

# absolute | home-relative | basename | hash
pathMode: home-relative
logPaths: false

scan:
  maxDepth: 8
  maxSkillBytes: 65536
  ignore:
    - .git
    - node_modules
    - dist
    - build
    - coverage
```

### 内置 sources

`sources` 与 `skillRoots`、`extraSkillRoots` 和 discovery catalogs 并存。Filesystem 相对路径以消费端工作目录解析，`~/` 展开为 home。Notion 内容统一位于配对 CLI/core Store。

```yaml
sources:
  - id: local
    type: filesystem
    roots: [~/context/skills]
    requireAutoload: false
  - id: notion
    type: notion
    library: 00000000-0000-0000-0000-000000000000
    discovery: {maxAge: 5m, offline: false}
    activation: {maxAge: 1h, offline: false}
    requestTimeoutMs: 30000
```

| 字段 | 适用来源 | 含义与默认值 |
| --- | --- | --- |
| `id` | 两者，必需 | 唯一来源身份，允许字母、数字、`.`、`_`、`-` |
| `type` | 两者，必需 | `filesystem` 或 `notion` |
| `enabled` | 两者 | 默认 `true`；`false` 撤下发现并阻止新激活 |
| `namespace` | 两者 | 默认 `id`，用于限定选择器 |
| `roots` | Filesystem，必需 | 非空 Skill 根路径列表 |
| `scan` | Filesystem | `maxDepth`、`maxSkillBytes`、`ignore`，继承顶层 `scan` |
| `requireAutoload` | Filesystem | 继承顶层值，再默认 `true`；按 `autoload.enabled` 过滤发现 |
| `library` | Notion | Library 根 UUID 或 URL；省略绑定 CLI `default_library`，不推断首个来源 |
| `discovery` | Notion | 明确元数据查询的 `maxAge`、`offline` 策略 |
| `activation` | Notion | core 执行的选中消费 `maxAge`、`offline` 策略 |
| `preparation` | Notion | 可选 `maxNodes`、`maxDepth`、`maxInstructionBytes`、`maxContextBytes`，约束选中图准备 |
| `requestTimeoutMs` | Notion | 每次网络尝试时限，正整数且 ≤ 2147483647；CLI 默认 30000 ms |

`maxAge` 接受 `0` 或整数加 `s`、`m`、`h`、`d`。`offline:true` 仅使用合格本地事实与文件，不可用时明确失败。[Schema](../examples/config.schema.json) 拒绝已退役的 `command`、`cacheDir`、`prefetch`、`default_view_id` 和 `profile_id`。Broker 没有远端刷新计时器或私有内容缓存。

用户消费服务拥有远端发现、完整 Default 安装与发布，通过已安装配对 CLI 配置和运行。Default 根必须 Enabled、Default Context，且类型是 Skill 或 Router。根与全部 Requires 的完整文件安装后，服务才发布本地视图 V 和受管软链 S。取消 Default 撤下后续发现，已经接纳的固定版本保持。明确的 `notion_list(view=...)` 只是远端查询，不取代 V。

session_start 与下一独立 input 在更新 Pi 原生目录前 reserve V 和仍有效的 pins，只有匹配的实际输入被接受时才 commit。过期、取消、被覆盖或迟到预约不能转为有效引用。Pi 1.6.0 的同一 ResourceLoader registry 提供模型目录、原生 `/skill:`、`get_commands` 和补全；bridge 排除 S 的重复发现并保留普通本地 Skill。同一 activity 的 steering、follow-up 和 retry 保持原目录直到 `agent_settled`。空闲轮询和同屏自动热接纳延期。

`$` 补全筛选本地候选与 SDK 纯本地 candidate snapshot，元数据不证明当前授权或完整指令。非 Default 通过明确操作经服务发现和消费。Esc 关闭等待中或已展开菜单，普通和排队输入保留已接受的准确 Skill、Source 和 Library，后续草稿不换绑。

Default 文件与已经完整存在的固定文件直接用 core 本地 reader，服务停机仍可读取。非 Default 缺少字节时才发起明确服务操作。`consume` 返回完整选中主文与 Requires、固定文件身份和真实本地 descriptor。完整 manifest 不代表非 Default 的所有支持文件都已在本地。Broker 直接读取同一 Store tree，不创建 alias 主文、stub 或私有资源副本。Prompt 每次明确提交取得本轮内容，Builtin 继续随包离线消费。

### 首次显式选择已登记的 Source 成员

真实用户提交的 `$` 可以为已登记但还没有 current 消费内容的上游成员执行有限的增量准备。Broker 先精确绑定 Library、登记 Source、member 与稳定 Skill 身份。尚无 Skill 行的成员只存在于候选元数据中，不伪造 page ID 或 `skill://` 引用。缓存候选区分 `ready`、`materializable`、`preparing`、`blocked` 和 `unknown`；按别名唯一匹配需要完整目录，部分发现不能授权写入。

已配置的 manager 经独立配对管理入口执行物化，保留已有物化成员，为 use 准备必要 Requires，Members 继续按需加载。该路径只写后续消费必需的持久契约，不生成 Notion 阅读投影。manager 未配置、身份歧义、策略阻止或写入未决时明确失败，不临时换成本地任意 CLI，也不为了让首次使用成功而跟随新的上游版本。

原生根没有登记 Source、但 Requires 中存在尚未就绪的登记 Skill 时，SDK 为该真实根返回新鲜且完整的 Requires 关系证明。manager 重新校验根身份与关系摘要，只准备这些依赖，随后 Broker 再次消费原根。错误文本与 Members 不构成管理权限。

管理回执通过核验后，CLI 退休相关持久事实，Broker 退休本作用域元数据与过期的明确等待，请求服务同步后重新走普通只读 `consume`。完整图、正文和文件目录仍须通过原有消费验证才交给 Pi。管理完成不等于 loaded 或 delivered。回执 `scope` 由消费端真实凭据校验，`manager_scope` 独立保留固定写入方作用域，两者不同不能混用。管理 effects 与消费 effects 分别记录，pending/unknown 不会被随后消费的零写结果覆盖。

已就绪内容仍走原缓存消费路径，不附加 discovery 或 management 调用。列表、补全、模型 read、恢复与可配置规则注入均没有管理权限；Markdown 代码和引用示例中的 `$` 也不授予该权限。取消只结束前台等待与本输入的发布资格，已经受理的管理操作保留可恢复状态。已有会话 pin 不被自动替换。

配对 runtime 要求 SDK 4、Consume 2 和 Resource Read 2。消费零远端语义写，不接收 `readOnly`。`readLocalView`、`reserveLocalSelection`、`consumeInstalled` 与固定读取使用 core 本地文件；明确远端操作交给用户服务。`readCandidateSnapshot` 是纯本地元数据读取，不再有全目录与 Default View 的组合操作或 catalog-settled 回调。能力不匹配在派发前失败。

Git-only 与混合 Skill 都暴露完整的当前文件目录。CLI/SDK 以每文件显式 native、resource 或 source descriptor 决定权威；编辑 Notion 阅读投影不会自动接管 Git/resource 内容，主文以 Notion 为权威。Broker 只消费准确正文和 File 绑定，不执行 adoption、不维护第二套归属。Notion 页面历史和 Git 历史不属于该消费协议。

认证沿用 `ntn-skills` 项目已有 token；需要显式配置时，通过可信秘密输入管道执行 `ntn-skills ctl config set-token --stdin`。CLI 优先选择 saved token，再选择非空 `NOTION_API_TOKEN`；缺少凭据返回 `AUTH_REQUIRED`。Broker 和 Tern 配置没有 token 字段。

构建把独立 `ntn-skills` CLI、三份工作流 Skill、运行依赖与许可声明随两个产品分发。Pi 的 SDK 与 CLI 来自同一份选定的 `ntn-skills` 包，具体版本由[构建输入](../CONTRIBUTING.md#bundling-cli-and-skills)决定。在线 Notion source 使用项目自己的 HTTP 引擎。`/context-broker doctor` 调用随包 CLI 的 `ctl doctor --library ID`，要求 `transport: direct_http`、`notion_api_version: 2026-03-11` 及有效认证，可能填充缓存。未显式选库时，CLI 使用自己的全局默认库。Offline Notion 发现要求已有完整缓存，随包 Skill 则无需 Notion 访问或这些缓存。

来源失败保留脱敏 source/code/message。合法的部分远端目录保留精确记录和非阻断 `CATALOG_INCOMPLETE` 提示，不证明无结果或名字唯一。认证、物理权限、网络失败和业务资格分别判断。本地 Default 发现使用服务接纳的 V，明确查询不替换它。选中正文仍受完整固定文件校验约束，本地 Skill 与普通聊天继续。

Pi 从本地状态注册扩展和编辑器。interactive、RPC、print 和 JSON 的普通输入都不启动或等待远端目录。明确选择或工具请求可以在自身取消与时限边界内等待服务操作。

Pi 从已经接纳的原生 registry 构建模型 Skill 目录。Broker 不再注入第二份 Default 目录或目录卡片历史。纯元数据候选支持明确发现，不会因此成为原生 Default。选择仍须通过完整图、授权、身份与固定文件校验，旧会话不能向新会话发布迟到准备结果。

当前有效请求中，同一身份、同一版本的完整 Skill 与资源正文只保留一份。重复 `read` 或 `notion_use` 仍执行用户明确要求的操作，但模型投影可复用已存在的完整正文和生成目录，只保留必要确认与各次 effects。只有同一请求中存在可信完整副本时才能省略，摘要或历史 loaded 标记不能替代全文。原始会话和工具结果保持完整。撤下旧正文也不抹掉已经发生或尚未确认的操作结果。详见[正文与模型投影](skill-consumption-runtime.md#presentation-and-proof)。

Notion 网页修改发生在 CLI 缓存之外。精确引用固定身份，不承诺每次联网：当前读取可以复用仍合格的观察，固定读取保留历史。Broker 保留 SDK 原始验证时间和 remote/cache 来源，metadata、read 与 use 共用同一 scoped 资格观察；旧缓存或历史 pin 不能清除较新的拒绝。精确依赖失败只更新实际依赖，不猜成根节点禁用。取消、旧代次与同代次迟到旧请求均不能覆盖已经接受的新验证。

`notion_list({query?,source?,view?,limit?,cursor?,refresh?,search_in?})` 默认是明确的元数据查询；只有 content 模式启动全文搜索。`refresh:true` 请求准确来源的当前事实，省略 source 时使用已接受输入的 Library。服务持有 freshness 和远端工作，各 Broker waiter 保留自己的取消与时限；刷新不取消另一调用者，也不替换原生 V、selected 图或固定引用。缓存读取不更新原验证时间。`/context-broker refresh` 先明确请求服务同步，再刷新本地发现。

### 显式远程内容搜索

用户要求搜索 Skill 内容时，调用 `notion_list({search_in:"content",query:"独特词句",source:"team",limit:20})`。省略 `search_in` 或使用 `search_in:"metadata"` 保持原元数据查询，不启动 MCP 或 OAuth。内容查询要求非空 query、已启用且在线的 Notion 来源、已验证的 Library root，以及 1–50 的 limit。省略 source 时使用已接收任务选定的 Library；指定 source 可查询另一已启用来源。SDK 先确认根页面及其表绑定的访问，再把 query 发到该连接，不向多个连接广播。

MCP transport、OAuth 和凭据只由同包 CLI/core 持有。REST 与 MCP 凭据相互独立；显式 MCP Token 优先，其失败不切换到另一个 OAuth 账号。缺少可用 grant 时，显式 Pi 前台内容搜索可以显示授权屏并打开系统浏览器，Esc 只取消当前查询的等待者。headless、RPC、print、JSON 不打开浏览器；授权需求结果提供 `ntn-skills auth mcp login` 供用户主动登录。宿主总预算至多六分钟，SDK 分别限制授权五分钟、搜索六十秒。回调不可用、拒绝和超时都会结束等待。

成功命中经过 fresh REST 的精确 owner、物理页面、Source 和 Skill Enabled 准入；支持文件命中归到所属 Skill。结果标记 notion_remote_match、native/projection/supporting_file 表示、coverage:remote_non_exhaustive 和 exhaustive:false。Notion 标题或投影命中不证明固定 Skill 快照或 Git 资源的精确字节包含该词。空结果、过滤后的空集合和 partial 不能证明不存在。

内容搜索不建立本地全文索引，也不缓存结果页；始终返回 next_cursor:null 和 pagination:not_supported。任何 content cursor，包括旧 metadata cursor，都在 MCP I/O 前拒绝，原 metadata 分页不变。refresh:true 只刷新所选 REST 目录，不承诺刷新远程全文索引。搜索不采用指令，不修改 root/Requires pins 或 active 图。请求、session/branch/tree、来源、metadata 或已接纳资格发生变化时，旧正结果、空结果和错误均不可发布。授权成功只恢复参数未变且仍有效的原请求。

用户点名询问某个 Notion Skill 是否存在或可用时，Agent 必须把名称作为 `query` 调用 `notion_list`，并设置 `refresh:true`。已有会话、先前查到或没查到、本地 Default 目录已显示该名称，都不能省略这次核验；仍遵守用户明确指定的来源。查询只读元数据，保留已选 root/Requires 的固定版本。存在性与声明用途直接依据返回的元数据回答；用户要求检查或采用指令时，再读取或使用正文。只有当前新鲜且完整的查询才能说明搜索范围内未找到可用项；离线、过期、失败或部分结果不能证明当前不存在。 显式 source 只刷新该来源，省略则刷新已接收任务选定的 Library；离线策略保持不变。后续分页沿返回的 cursor 继续，不再次刷新。Disabled Skill 可以不出现在可用目录中，这不代表对应 Notion 页面不存在。

当前资格、固定选择和已投递文字分别处理。Enabled 与 Default 变化影响新发现和新选择，不悄然拆开已经接纳的完整任务。已知物理权限拒绝或认证 scope 变更可以阻止后续 Broker 受控交付，不改写历史或撤回已发请求。明确新图只有在完整文件、身份与预算校验通过后才替换原选择。

`Default Context` 与 Enabled、kind 共同决定完整本地分发。完整 Skill 或 Router 可以进入 V，Prompt 不进入。取消 Default 在下一接纳边界撤下原生入口，已接受根与 Requires pins 保持固定。Notion View 是明确远端查询过滤器，不是 Default 权威。

Pi 在第一次异步本地接纳前同步固定输入、图片、Library 与 selection receipt。原生 `/skill:` 使用已经接纳的真实文件路径，由 Pi 自己展开；Broker 核对完整 native 正文后才认领交付，并只补尚未交付的 Requires。明确选择与恢复使用可取消的 context 边界。普通 read 共用 60 秒；授权 Source episode 的 discovery 和 finalization 各累计 180 秒，management 累计 600 秒，总墙钟最多 840 秒。finalization 包括服务同步和完整消费。多个 root 与排队工作共用 episode，不重置预算；预算不授予管理权限。Stop、Escape、RPC abort 和切会话撤销 waiter 及其发布资格，已受理管理操作保留可恢复 Store。准备失败暂不交付不完整指令，以 warning 继续原用户请求。

公开 `notion_list` metadata 调用、`notion_use` 调用与 `notion_ctl cli_source` 验证各有 60 秒操作预算。Broker 拥有的单项 read 在引用解析、准备和原生文件读取之间共用此预算；无法接管原生 read executor 时，read hook 的来源获取仍有界。普通原生 read 保持原参数、结果与执行预算。内容搜索沿用 360 秒总预算，并包含最初的 Library 解析；资源 batch 沿用显式 `timeBudgetMs`（默认 30000，最多 120000）和 `RESOURCE_TIME_BUDGET` 错误。期限到达或用户取消都会结束 Broker 边界等待，即使 producer 忽略 signal。超时返回受控工具失败，对话继续；迟到结果不能新增来源回执或激活。`cli_source` 的时限只覆盖 root 验证，另行授权的 CLI 进程仍使用自身时限。

序列化之前，降级会按经过验证的回执范围或归属明确的工具结果移除 Broker 指令，保留用户原文与图片。最终 payload 降级仅修改能识别的原生消息位置和 tool-call ID，保留其他工具声明、图片及 provider 签名。目前只有 OpenAI-completions 配合已有 Undici 观察能证明实际请求字节；其他 serializer 不会被标为 wire-confirmed。未知 payload 形状依赖前面的安全上下文投影，不递归猜测并替换任意字段。请求已发送后的失败不能撤回已发字节，也不能据此产生新的 active 确认或持久化回执。

Pi 仅在当前请求未取消，且 `after_provider_response` 返回 2xx 状态时记录 active 指令。写入 `context-broker-active-sources` 前，会核对本次请求中的完整正文；Notion 记录还须匹配固定的 `use` 图。该事件发生在收到响应头时，早于响应流结束；它只确认逻辑上的请求接受，不代表模型完成，也不是最终 wire 投递。`before_provider_request` 不是最后一次载荷修改：更晚的 handler 仍可替换 payload，响应事件也不含 body。普通 `openai-completions` HTTP 路由会先核对序列化后的工具结果和 Broker 拥有的 user/custom 投递，绑定实体摘要，并且只有 Node Undici 在该 run 的模型端点上观察到同一摘要时才记录 wire 回执。已知不一致不会确认 active、selected 或 persisted。已经发出的 body 保持 dispatched，不会被改写成 provider 状态 0。其他 API、mock provider 和非 Undici 传输明确不是 wire 证明。`/context-broker request` 最多打印 32 条内存记录，只含哈希、计数、固定 snapshot pin、copied/reused/retired、净化后的 `remote_writes`/`author_content` 和错误，不含源正文、path、ref 或密钥，也不新增模型工具。标量和批量 `contextBrokerResource` 与主文、preparation 一起核对。同一模型端点上无法归属到单一 run 的并发发送记为 unknown，不能变成 wire 成功。进程内 mock payload 即使 2xx 也只是 logical-only。缓存文件、`ready` 结果、选中图、摘要和仅展示的 loaded 日志都不能单独证明 active。[Skill 消费运行时](skill-consumption-runtime.md) 说明这些独立的当前状态。

Pi 1.6.0 通过最小 bridge 在声明的接纳边界替换现有 ResourceLoader 数组。启动与首次 `/reload` 共用 `_buildRuntime` 捕获点，模型描述、原生命令、命令发现与补全使用同一数组。原生命令由 Pi 直接读取真实已安装主文。消息注入成功不能代替命令刷新证明。`/reload` 保留内存会话，一次性转换了磁盘 transcript 后须重开才能读到新历史。

OMP 与 Tern 的验收延期，不保留另一套远端 Default View owner、预取通道或兼容内容 Store。本轮宿主验收以真实 Pi 原生 registry 和 provider 证据为准。

配对 CLI/core 拥有唯一持久 Store、凭据与 Library 隔离、current evidence 和远端请求调度。用户服务执行远端操作，Broker 只保留会话选择、投递和本地接纳状态。Source ID 与 namespace 仍属于选中身份，但不创建另一份内容 Store。

未显式配置 activation 或共享 Profile 规则时，Skill 消费继承配对 SDK 的一小时正文默认值。已有 `activation.maxAge: 5m` 仍是五分钟覆盖；改为 `1h` 才会采用新时长。本地 Library 路由不会另行启动远程验证。同一凭据作用域和 Library 下，新进程可直接复用完整且未过期的 root 与 Requires 图，无需 HTTP，并保留原始 `validated_at`。显式刷新、过期、缺字节和未知凭据作用域继续走在线准入；已知精确拒绝仍阻止消费。目录保持独立策略，正文仍有效时也可能刷新元数据。

目录年龄从 SDK 原始 `validated_at` 计算，读取缓存和重启进程不续期。纯本地 candidate snapshot 不产生远端 I/O，明确远端查询才刷新元数据。服务独立观察已配置 Library 并发布完整 V。现有菜单和进行中的 activity 保持稳定，直到声明的输入或明确发现边界。固定激活与资源身份不等于元数据 freshness。

新会话没有预期 Notion 候选时，检查启用的 Source、实际配对安装路径和 `ntn-skills service status`。Default 项须完整安装，V 为空或仍有 pending 不能证明远端 Skill 不存在。非 Default 用明确发现入口。刷新不转换旧 schema，也不执行升级后的扩展代码。

`SOURCE_RESPONSE_INVALID` 也可能表示 source CLI 与当前宿主实际安装的 Broker 使用不同 wire schema。例如 CLI 目录已有合法的 `upstream: {repo}` 元数据，旧 Broker 的严格 record schema 尚未声明该字段，就会拒绝整份目录。核对真实 CLI 响应和安装目录中的 `src/notion-source.ts`；checkout 验收通过不代表安装包已更新。安装匹配的 Broker 构建并回写该宿主的 package 引用后，重启 Pi，或在 OMP 执行 `/restart`。目录 refresh 只重读数据。最后使用日常 source 配置，在真实终端核对候选、Tab 接受和完整正文投递。


记录身份为 `JSON.stringify([sourceId,sourceScope,kind,locator.type,id])`，source 独立为 local/notion；filesystem 使用真实文件路径。Notion 自动补全通常插入 `$alias@namespace`，重名时加 page ID。已接受的选择在当前 preparation gate 开始时同步冻结；前一轮准备或执行期间接受的新草稿不会改变前一轮身份，也不会被前一轮结束清掉。

独立 query/手动搜索统一插入既有完整身份语法：Notion 使用 `$alias@<规范化-page-id>@namespace`，filesystem 使用 `$name@<编码-local-id>@namespace`，原有本地 roots 使用 `local`。别名改名后仍按相同精确身份解析。官方随包 Skill 固定使用 `$name@builtin`；候选 label 保持简短可读。`skillRoots` 内同名仍按 root 顺序保留首项，独立 source 与 kind 不合并，共享选择器仍拒绝歧义。

CLI 目录带有 `upstream: {repo}` 的 Skill，在自动补全与手动搜索中显示 `repo/skill name [skill]`，例如 `pstack/correct [skill]`。`repo` 取已校验 Notion 订阅 `Name` 对应的调用 alias，不取仓库 URL 或 registry slug；Skill 名使用原始 `name`。输入 `$pstack/` 浏览该订阅下的 Skills，继续输入 `$pstack/cor` 缩小范围。已知订阅前缀只返回该订阅成员，不会因其他订阅的描述包含此前缀而混入。自动补全接受来源限定的选择器，独立 query/手动接受额外包含精确 page ID；两者都保留 source/page identity。此字段用于显示和搜索，不参与正文、快照或身份校验。

返回的完整选择器优先于 source alias 简写。本地 `$name@local` 在补全显示无后缀名字时也可调用，并选择保留的本地记录。因此 namespace 为 `local` 的 source 不会让已接受的本地 token 与带 page ID 的 source token 再次歧义；真正共享同一本地选择器的条目仍拒绝调用。

Source id 与 namespace 内部的点保留为选择器的一部分，例如 `$ui-alpha@team.prod`；句末句号不计入调用引用。

名字冲突时，自动补全显示来源限定的候选。已接受选择的精确 read 返回目标 not-found 时，用户收到提示，模型收到 `context-broker-unavailable` 和 `state: not-loaded`。完整身份 token 不在当前目录时报告 `catalog-unavailable`，不虚构 Notion 查询结果或 metadata。这些记录绝不算 loaded；同一提交重复组装 context 时不重读、不重复追加缺失说明，下一次用户提交仍可重试。

未知裸名 `$name`、简单 `$name@namespace`、金额、`$bunfs/root/chunks/cli-nxfh2cp0.js` 等路径、转义与 Markdown 示例继续按普通文字处理。缺失选择旁的原文与图片仍只派发一次。Pi 遇到歧义或已选记录的权限、网络、source、目录、完整性错误时，扣留未确认的指令并提示 warning，用户请求继续，不悄然改选其他来源。

### Pi 会话短引用

Pi 为 Notion 记录提供归属当前会话分支的不透明引用。它们是定位符，不是凭据或文件系统路径。

| 前缀 | 绑定内容 | 返回入口 |
| --- | --- | --- |
| `sr:C` | 已授权目录候选，尚未固定选中快照 | `notion_list` 与 View 元数据 |
| `sr:S` | 选中主文的确切 scope、record、snapshot、version、File 和正文 hash | `notion_use` 与完整原生主文 read |
| `sr:R` | 属于某个 `sr:S` 的资源，固定 owner、path、File、bytes 和 hash | 准备结果的目录或原生 read 的 `skill-directory` 尾部 |

### 精确 Skill 引用

统一协议为 `skill://<稳定-skill-id>[/<path>][?library=<library-root-uuid>][&snapshot=<snapshot-id>]`。
CLI、SDK 与 Broker 共享 `ntn-skills/ref`，均要求 `SKILL_REF_VERSION = 2`。
消费时复制返回的引用。`sr:C`、`sr:S`、`sr:R` 属于当前会话分支；可移植身份使用 canonical `skill://`。

| 引用 | 含义 |
| --- | --- |
| `skill://architect` | 已明确绑定的 Library 中稳定 ID 为 `architect` 的 Skill；读取其所选版本的主入口。 |
| `skill://architect/references/review.md` | 该 Skill 的准确文件路径；Library 来自实际包含链接的所选文件或入口已绑定的库。 |
| `skill://architect?library=44444444-4444-4444-8444-444444444444` | 完整当前身份 `{ libraryId: "44444444-4444-4444-8444-444444444444", skillId: "architect" }`。 |
| `skill://architect/references/review.md?library=55555555-5555-4555-8555-555555555555` | 显式指定另一套已配置 Library 中的目标，独立校验目标权限与所选快照。 |
| `skill://architect?library=44444444-4444-4444-8444-444444444444&snapshot=s_<64位十六进制>` | 从指定不可变 manifest 选择该 Skill 的主入口。 |

`library` 是 Library 根页面的规范 UUID。Skills、Files、Records、Sources 四张表都是它的直系子项。Source alias、显示名和表 ID 不用于选库。
省略它需要真实上下文：实际包含链接的所选文件，或命令/source 入口明确绑定的一套库。
没有上下文就报错；全局只找到一个同名 Skill 也不能补出作用域。
记录的 `id` 是完整 root URI，`ref` 带明确主文路径；locator 中的 `shared_skill` 仅保留为 Notion adapter 类型。

URI 中只使用稳定 Skill ID，不以 name、alias 或物理页面 ID 兜底。
新 ID 使用小写 ASCII 字母、数字、`.`、`_`、`-`；改显示名不会改变 ID。
文件路径保持大小写，空格和 Unicode 按路径段编码。重复或未知 query、编码后的分隔符、越界路径与 fragment 都拒绝。
省略 path 表示 Skill 本身，读取时使用对应 current/fixed manifest 的主入口，不把所有 kind 都写死为 `SKILL.md`。

固定引用只在目标所选 manifest 中解析。路径或旧字节缺失时，不切到当前版本。
原生 File ID 保留为内部 binding 证据；冻结 Source 文件可以没有投影的 Notion File 行。
公开 `file_id` 参数与旧 `shared_skill:…` 前缀不再接受。迁移旧 File-ID 引用必须先核对原 manifest，
再生成准确路径 URI；直接删参数可能读到另一个文件。

同一 Skill 内的文档继续使用相对路径。跨 Skill 优先写稳定 URI；只有实际包含链接的文件保留可靠
Source 原路径与固定 revision 时，才可解析跨 Skill 相对路径。缓存布局不构成相邻关系。
`read({path:"skill://architect/references/review.md", from:FIXED_CONTAINING_FILE_REF})`
从包含文件绑定省略的 Library；同 owner 继承该文件的 pin，跨 owner 保持目标自己的会话 pin。
显式跨 Library 还需要目标来源自己的配置与权限。
Members 与 Requires 仍是同库关系：Requires 显式维护；导入只在 Members 省略时，才可能从准确、有效且
唯一的链接推断成员。不确定就跳过，显式空列表保留，后续人工关系修改不被自动覆盖。
读取引用本身既不激活 Requires，也不修改这两类关系。

`notion_use({ref:REF})` 接受返回的 `sr:C`、`sr:S` 或 canonical 主入口 `skill://` 引用；`ref` 也可以是本次需要一起使用的多个根。它加载根与完整 Requires 闭包，以应用其指令。介绍、摘要或检查 Skill 使用原生 `read({path:REF})`，不启用 Requires。资源复制系统返回的准确引用。按需发现的 `notion_ctl({refs:[REF]})` 可导出固定 `sr:S`、`sr:R` 的 canonical 证明，未固定的 `sr:C` 不能提供该证明。

读取相对链接时，`read({path:RELATIVE_PATH, from:FIXED_CONTAINING_FILE_REF})`
接受选中的 `sr:S`、`sr:R` 或固定 canonical File ref。基准必须是实际包含链接的
文件。跨 Skill 解析需要该文件当前 Source 贡献映射，继续使用目标自己的会话固定
版本，并保持检查语义。未固定候选、资源批读和 `refresh:true` 不能用于这个入口。
详见[相对文件读取](fixed-resource-batches.md#relative-paths-from-a-selected-file)。

Pi 的正常 use 结果呈现所选根引用、完整正文和精简资源/关系目录。完整 hash、graph lock、规范身份与物化证明保留在工具 details 和显式证明导出中。确定性编译器逐字保留作者正文，用版本化回执将源 hash、渲染 hash 与实际内容位置绑定；重复读取和显式新选择只派生新的 provider 投影，不编辑会话原件。OMP 保留既有结果形状。[呈现与证明合同](skill-consumption-runtime.md#presentation-and-proof) 定义当前回执和完整内容边界；公开消费使用 list/read/use。

`notion_list` 保留完整名称、说明、来源、可用状态和分页，重复 `id/scope` 留在宿主 details。复制 `next_cursor` 继续同一查询；覆盖不完整或来源失败不等于空目录。当前 Notion 选择只注入固定引用、可用资源目录和完整正文，通用规则由宿主集中提供。恢复选择使用 canonical 固定引用，不把重启后的目录宣称为已注册资源入口。完整原生主文 read 保留精确正文前缀并复用精简目录，完整目录留在 `contextBrokerRead.directory`。源内容和 Notion 管理数据保持完整。详见[呈现与证明合同](skill-consumption-runtime.md#presentation-and-proof)。

`notion_ctl` 注册为 deferred，默认未启用。需要管理或导出证明时，可通过 Pi 可选的 `tool_search` 按需发现；禁用了工具发现的宿主需显式启用该工具。`notion_ctl({cli_source:"SOURCE_ID"})` 请求一个已启用 Notion source 的本机 CLI 调用元数据，要求 `bash` 已启用，且与 `refs` 互斥。返回 `{kind:"host_cli_scope", sourceId, command, database?, executed:false}`，解析真实配置命令或随包入口，不假设全局 CLI 已安装，不访问网络或执行命令。未知或禁用来源明确失败。取得元数据不授予执行权限，也不证明连通性。图与 `refs` 导出保持可移植且不含机器路径。

OMP 保留既有宿主协议的 `skill_search`、`skill_prepare({roots,purpose})` 和 `skill_graph`。这些是兼容调用方，不是第二套 Pi 默认工具。历史调用、pin 和会话回执保留原版本，不在持久会话中批量改名。

绑定先写入分支记录，再对外显示，并在 resume 时重放。当前分支没有的引用明确失败。每次使用仍校验当前授权来源、完整 owner 身份及固定快照。未知、格式错误、scope 不符或 owner 不匹配的引用不能回退为文件系统读取或当前内容。分配引用本身不读取或激活正文；`sr:S`、`sr:R` 也不证明已经投递。

### Pi 读取标题

Notion 主文在收起时沿用 Pi 原生 Skill 标题：
`[skill@notion] repo-docs-governance (ctrl+o to expand)`。支持文件显示
`[file@notion] repo-docs-governance / references/guide.md`，批量读取显示第一个路径和其余文件数。
展开提示跟随 Pi 配置的快捷键。展开后保留原始读取引用与原生结果；本地 Skill 继续显示 `[skill]`，
错误、图片提示、读取行号与工具背景沿用 Pi 的行为。

`@notion` 标识提供该 Skill 的 Notion 目录，其中的文件也可以由 Git 或其他资源提供字节。
已知重名条目会附上来源信息。标题直接使用本次准备或资源读取取得的元数据，不额外查询或读取正文。
显示元数据随工具结果保存，重放会话保留当时的名称与实际文件路径。缺少有效显示元数据的旧结果或未知版本使用原生标题。
名称不改变工具参数、准确引用、授权、选择状态或投递回执。

### Pi list 和 use 结果

Pi 将 `notion_list` 显示为 `[list@notion]`，包含查询词、结果数和紧凑的候选预览。分页区分当前页与全部匹配项。折叠时仍保留部分覆盖、来源失败、过期或离线提示。只有保存的响应明确证明目录新鲜、在线、完整且没有来源失败，空结果才显示为没有匹配项。远端内容搜索始终不保证穷尽；展开后保留命中片段与限制说明。

`notion_use` 显示 `[skill@notion]`、选定根的名称、其他根数量，以及去重后的已加载 Requires 数量。`loaded` 只表示本次调用准备了指令，不表示工作流已经执行，也不证明后续 provider 接受了请求。显式刷新成功显示 `reloaded`，不据此断言版本发生变化。展开后直接显示解码后的 Markdown 正文及资源、关系目录。目录条目不代表支持文件已经读取。

两个工具沿用 Pi 主题、原生工具外壳和用户配置的展开快捷键。加载中、取消和错误摘要保持可见；展开错误保留原始诊断。渲染器只使用已记录的结果，不做查询，不改变工具正文、引用、选择或交付凭证，因此会话恢复使用当时记录的名称和正文。无法识别的结果格式回退到原始文本。现有原生 `read` 渲染保持不变。

### 宿主发现与选中激活

Notion 用法指引由 Broker 在运行时负责，不在全局 `AGENTS.md` 或 `CLAUDE.md` 重复常驻；这些文件只保留跨 Agent 的偏好与行为规范。正常 Pi 指引只讲选路和授权边界，分页、刷新与参数细节留在工具定义中，具体工作流留在选定的 Skill 正文中。原生能力不足时才补充对应来源的 CLI 后备路径。没有启用 Notion source 时，不注入 Notion 指引、目录或工具。

Pi 在 provider 派发前根据公开的 active-tool 列表生成 `<ntn-skills-guidance>`。日常消费使用 `notion_list`、原生 `read` 与 `notion_use`；本地 Skill 保留原生发现和读取。原生读取接受准确的 `sr:C`、`sr:S`、`sr:R` 和 canonical `skill://` 引用。原生发现与读取齐全时，不附上重复 CLI argv 或 shell 模板。缺少能力时，仅在 `bash` 已启用的情况下提供所选来源的 CLI 后备说明；指引不会启用工具。管理使用上文按需发现的 `notion_ctl`。普通续问复用完整正文，当前明确要求的 read/use 仍通过可用且已授权的入口执行。介绍与检查把指令当作内容，不采用其中的工作流或前置检查。`notion_use` 保持模型直接调用；Code mode 内层成功不能证明模型收到完整正文。

OMP 与没有公开工具能力 API 的宿主保留既有 CLI 指引。argv 与宿主命令使用同一 resolver，保留各已启用来源的 id 与可选 database，`list-args`、`read-args`、`files-args`、`resource-read-args` 提供带范围的后备语法。保留 JSON 输出核对 `ok`/`error` 和快照身份，语法失败查看子命令 help。两种指引本身均不发现内容、执行命令或激活 Skill。

会话 `sr:` 句柄归属 Broker，独立 CLI 不接受它们。CLI 后备路径使用已返回的 canonical 引用或已选 snapshot/path。只有会话句柄时，可用所选来源的 CLI `list`，按确切 record 身份取得同一候选的 canonical 引用；不由名称猜身份，也不向 `sr:` 追加路径。资源优先复制系统返回的 canonical ref。

宿主观察当前随包 CLI 的字面 `ctl library import` 和 `ctl library source` 调用。Source 动作为 `apply`、`refresh`、`enable`、`disable`、`remove`、`takeover` 和 `restore-follow`。结果必须匹配实际命令、operation 及准确的 library/database/data-source 身份。import 核对稳定 Skill、合法物理页面与准确库归属。删除后重建可以改变物理 page ID；结果只触发重新发现，不直接提供替换正文。Source 声明核对全部子结果：仍存在的成员为 ready，上游删除的成员为 removed 且 files=0，删空也按此收敛。文件接管仍要求 ready 子结果，并匹配 Source 路径、稳定 File 和目标 Skill。启停结果须匹配请求的布尔值及准确的 metadata target 绑定；移除必须返回 `action: remove`、`state: removed`、`status: removed`，ready 子任务回执不能证明 Source 已清退。Source 页面始终不作为 Skill 页面。

成功 `applied` 或 `removed` 只让对应配置来源在下一次发现时刷新。普通 `unchanged` 不刷新；同 operation 的显式 `--resume`，以及 `--supersede OLD --operation NEW`，返回 unchanged 时可恢复此前写入的可见性。supersede 要求新旧身份不同，并与 resume、真正的 dry-run 互斥。数据库 ID、HTTP(S) Notion URL 和精确配置别名采用同一归属。旗标接受等价语法、import 的多个不同 `--native PATH` 以及精确文件接管参数。takeover 默认 resource，`--as native` 明确选择可编辑正文。拒绝重复单值参数、重复 native 路径、动作不支持的旗标、真正的 dry-run 和复合 shell。

写入失败时，如果错误携带已确认且匹配的当前 operation，也可让目录失效，因为部分内容可能已经写入。import 要匹配 Skill 上下文；Source 要匹配有限父意图与输入指纹，子任务不能冒充父任务。supersede 交接前的错误可以仍指向显式指定的旧意图，这只允许保守重读，成功结果必须属于新 operation。错误仍是错误。识别到真实宿主截断 footer 且 entry 能精确归属时，只保守刷新一次，不声明成功，不补读 artifact 或声明文件。没有 operation 上下文的本地预检失败、未知输出、多个 JSON 或 JSON 正文内的截断标记都不算完成写入。

自动刷新保留来源 offline 策略，不取消已接受草稿，不替换会话已经选择的内容。宿主观察之外的写入继续依赖正常时效或 `/context-broker refresh`。旧 create/apply/sync 回执、独立 operation 路由与 OMP artifact 跟随已从此 observer 退役。

CLI 成功读取返回顶层 `content`（正文）、pinned `ref`（相对 `read --from` 的基准）和 `snapshot_id`（`files` 的目标）；`record` 是元数据。资源使用清单返回的文件 ref/path。介绍与摘要只描述工作流，不执行其准备、仓库检查或运行步骤。

Pi 只在 provider 投影中替换本扩展拥有的旧指引，不重写原始 JSONL。工具变更、重复、fork、持久续接、压缩和回退后都提供一份当前指引；公开 `context_with_system` handler 在 conversation context handlers 完成后复核当时的工具列表，并保留原 leading system 消息。用户/助手/工具中的示例和仅含标记的摘要保持普通内容，不能压掉扩展自己的指引。OMP 保留原有效上下文去重与恢复方式。

宿主/Broker 提供的完整 Skill 正文或成功读取返回的正文可以直接使用。介绍、摘要无需再次读入口、列缓存目录、查包清单或代理界面元数据；只有当前任务确实需要资源内容时才读取支持文件。本地 Skill 的相对路径以实际包含链接的文档目录为基准。Pi 读取 Notion 相对引用时，把该文档的固定 ref 传给 `from`；CLI 使用同一 ref 的 `--from`。跨 Skill 的 Source 链接通过身份映射解析，不从缓存目录猜相邻路径。Pi 与 OMP 保留各自可用工具，目录 description 不算已加载正文。

Pi 与 OMP 的选中 Skill payload 在完整正文旁提供经过转义的 `skill-directory` 和按任务读取资源的指引。Notion 记录还提供选中版本的 pinned `skill-ref` 与 `snapshot-id`。Pi 的 `hash`、`basename` 模式隐藏本地目录后，原生工具仍可使用公开的固定引用及准备结果中的资源目录。使用 CLI 的宿主继续保留来源与 Library 范围，执行 `files EXACT_REF --library ROOT` 或 `read EXACT_FILE_REF --library ROOT`。已加载正文的提示明确保留用户任务边界：加载不授权执行工作流、环境探测或前置动作；介绍只把这些指令作为内容说明。

普通本地 Skill 保留原始路径与 Pi 原生读取。Filesystem Source 重新核对身份并读取选中原文件，Broker 不再创建进程 snapshot 或元数据 stub。Notion Default 只来自完整 V；非 Default 保持明确候选，Prompt 仍为显式任务输入。

Pi 的同一原生 registry 发布 Default Skill 和 Router。`/skill:` 展开直接读取 core Store 真实主文；Broker 对照固定图核验完整展开正文，认领已经交付的 root，只补其余 Requires 一次。参数和图片保留原输入。再次选择可复用有效上下文中的完整自有投递证明；标签或用户写入的 XML 不能证明已交付。

SDK 4 返回 Consume 2 图和 Resource Read 2 结果。Broker 验证 scope、owner、snapshot、文件绑定与完整字节，再使用返回的 `local.directory` 和 `local.entry_path`。标量与批量资源读取使用同一不可变 tree，二进制保持原字节。未知路径、未完成准备或 hash 不符不能成为 ready。完整固定文件不依赖服务 IPC；缺字节须经过授权获取，不承诺远端历史快照恢复。

`manifest_complete`、`local_files_ready` 和 `materialized_paths` 描述准备，与 `loaded` 分开。完整原生资源结果带 `contextBrokerResource` 身份和 hash，但不是主文激活回执。原生命令、`$` 和 `notion_use` 仍须满足选中根的完整 Requires 闭包，Members 只有独立选中后才读取。

Pi 的准备 widget 和 transcript row 显示 loading、ready、loaded、read 或 unavailable。ready 只说明字节已取得；loaded 须有实际 provider 接受和完整投递证明。展示行不携带模型正文，不进入压缩。Stop 移除等待状态，不把用户取消改成失败。context 等待期间，原生编辑器与后续输入队列保持可用。

新会话实例须 reserve 并 commit 历史固定根与 Requires artifacts，即使 transcript 的完整正文证明仍有效。有效证明省去重复指令，不代表文件永久 pin。固定 artifact 缺失时暂不交付受影响闭包，给出有界 warning，不换成新版。切会话、换分支、取消与迟到完成保持原 ownership 守卫。

`/context-broker refresh` 明确同步所选服务 Library，再刷新本地发现，不重新执行扩展代码或修改已接纳 snapshot。受控 `/reload` 在空闲边界采用新扩展并保留内存会话；磁盘 transcript 转换后须重开会话。

验证入口为 [broker verification](https://github.com/yoyooyooo/pi-context-broker/blob/next/.agents/skills/verify-context-broker/SKILL.md)、[Notion integration](https://github.com/yoyooyooo/pi-context-broker/blob/next/.agents/skills/verify-notion-skills-integration/SKILL.md) 和配对 CLI 领域 Skill。`bun run check:broker` 检查源码；integration 分别检查 installed SDK/service、真实 Pi/provider、原生 PTY 与 live 日用。AH-1370 拥有本轮验收，历史 Issue 通过不代表当前通过。OMP/Tern 验收延期。

### 环境变量

| 变量 | 作用 |
| --- | --- |
| `CONTEXT_BROKER_CONFIG` | 使用一个显式 config 文件 |
| `CONTEXT_BROKER_ROOTS` | 用 path-list 替换 `skillRoots` |
| `CONTEXT_BROKER_EXTRA_ROOTS` | 追加 skill roots |
| `CONTEXT_BROKER_DISCOVERY_CATALOGS` | 用 path-list 替换 `discoveryCatalogs` |
| `CONTEXT_BROKER_EXTRA_DISCOVERY_CATALOGS` | 追加 discovery catalogs |
| `CONTEXT_BROKER_REQUIRE_ENABLED=0` | 规则匹配时允许所有发现到的 skills |
| `CONTEXT_BROKER_REQUIRE_ENABLED=1` | 强制要求 `autoload.enabled: true` |
| `CONTEXT_BROKER_LOG_FILE` | 写入 JSONL decisions 和 injections |
| `CONTEXT_BROKER_HOST=pi\|omp` | 选择配置与独立补全的备用默认路径，保留当前宿主的 Adapter |

Path-list 分隔符跟随平台：macOS/Linux 用 `:`，Windows 用 `;`。

## Rule files

Rule files 默认放在 `context-broker/rules/*.yml`。每个文件描述一个触发 profile。

```yaml
id: architecture-review
inject:
  - design-review
  - router:workspace-collab
match:
  - exact:
      - review this design
  - regex:
      - '^design review:'
  - contains:
      - architecture
    not:
      - contains:
          - no context
```

一个生成文件也可以通过顶层 `rules` 数组声明多个 profile；这适合由同一份场景配置投影一组 Router 触发规则：

```yaml
version: 1
rules:
  - id: scene-coding
    inject:
      - router:scene-coding
    match:
      - contains:
          - 编码场景
  - id: scene-research
    inject:
      - router:scene-research
    match:
      - contains:
          - 深度研究
```

旧的单 profile 文件格式继续兼容。若顶层 `rules` 非空，插件以其中的有效规则为准。

如果想换 rule 目录，设置 `ruleRoots`。

## Discovery catalogs

Catalog 是独立 YAML 或 JSON 文件。YAML 更容易 review，是推荐格式。

成员可以按 name 引用已发现 skill：

```yaml
members:
  include:
    - docs
    - chat
```

成员也可以指向 catalog 相对路径下的文件：

```yaml
members:
  - type: local
    path: ./members/docs/SKILL.md
```

如果文件是 `SKILL.md`，Context Broker 可以从 frontmatter 读取 `name` 和 `description`。只有需要覆盖 metadata 时，才需要手写这两个字段。

远端成员固定使用 `{type: remote, source: {namespace: production}, id: "skill://review?library=44444444-4444-4444-8444-444444444444", locator: {type: shared_skill, library_id: 44444444-4444-4444-8444-444444444444, skill_id: review, page_id: <UUID>, database_id: <UUID>, data_source_id: <UUID>}, ref: "skill://review/SKILL.md?library=44444444-4444-4444-8444-444444444444"}`。`ref` 可附加 `&snapshot=s_<sha256>` 固定版本，不填写 path、scope 或 cached path。`source.namespace` 精确匹配已启用配置源的 namespace，未配置 namespace 时匹配该源 id；不从 label 推测，也不通过 catalog 授予凭据权限。

Broker 在源目录发现后按当前凭据范围内的 record、完整 locator、kind 和 ref 解析成员，只读元数据。未知、离线或歧义成员保留在索引中并明确标记 unavailable，同时进入 doctor 诊断；本地成员继续可用。Agent 按需读取成员 ref。已有远端 Router 可直接作为 `kind: router` 加同一 remote 身份字段的 catalog record（入口为 ROUTER.md），不重复生成页面或成员；已交接的 scene 应移除重复的本地 Router 与规则。

本地 Router 声明的入口缺失（`ENOENT`/`ENOTDIR`）或超过发现扫描上限（`LOCAL_ENTRY_TOO_LARGE`）时也保留在目录中：保留声明的 name、path、ref、id 与明确 unavailable 原因；超限时同时保留 bytes/max。它们仍计入 Router 数量，发现阶段不读取不可用入口正文。

完整示例见 [`discovery-catalog.example.yaml`](../examples/discovery-catalog.example.yaml)。

## 注入 payload

Skill 注入：

```xml
<context-broker-record kind="skill" name="design-review" path="~/context/skills/design-review/SKILL.md">
<body>
Review the design for ownership, boundaries, failure modes, and migration cost.
</body>
</context-broker-record>
```

Router 注入：

```xml
<context-broker-record kind="router" name="workspace-collab" path="~/context/catalogs/workspace.yaml">
  <description>Collaboration contexts for documents, chat, and tasks.</description>
  <rules>
    <rule>Read the selected member file before using member-specific details.</rule>
  </rules>
  <policy memberBody="read-before-use" scope="members-only"></policy>
  <members>
    <member name="docs" path="~/context/skills/docs/SKILL.md">Document reading and editing context.</member>
  </members>
</context-broker-record>
```

## 命令

```text
/context-broker status
/context-broker doctor
/context-broker refresh
/context-broker sources
/context-broker connect SOURCE ENTRY --config /absolute/config.json
/context-broker roots
/context-broker catalogs
/context-broker find <query>
/context-broker explain <record>
```

用子命令，不要用 colon-style command name。Pi 会把 colon suffix 用于命令冲突消歧。

`/context-broker find <query>` 列出每条匹配记录的选择器、kind、来源和完整路径，包括共用一个选择器的记录。它不注入记录。

`/context-broker sources` 显示当前来源状态、固定身份、freshness 与安全错误码。服务准备通过配对 CLI 的 `service status` 查看，文件存在或 ready 不代表指令已经交给模型。

## 安全与隐私

这个包运行在宿主 agent 进程里，权限等同于宿主。只从可信来源安装。

Context Broker 的设计目标就是把你选中的上下文发给模型：

- 匹配到 `skill` 时，完整 `SKILL.md` body 会发送给模型，并写入本地 session history。
- 匹配到 `router` 时，只发送成员 name、description、policy 和 member path，不发送成员 body。
- Session JSONL 会保存注入内容。
- `CONTEXT_BROKER_LOG_FILE` 会记录匹配 query 和 record name。除非设置 `logPaths: true`，否则不会记录路径。
- `pathMode: home-relative` 会尽量避免暴露完整 home 目录路径。
- `pathMode: hash` 可以进一步隐藏路径。

请使用可信 roots、catalogs 与 Notion databases。Skill 本质上是 prompt content，可以指挥模型。Notion 认证留在 CLI 既有凭据存储/环境中；元数据与选中的正文/资源缓存在本地，选中内容会发给配置的模型 provider。

## 会话去重

Broker 注入前检查当前分支的有效上下文。再次提交同一记录会提示 `already loaded`，不会追加第二份正文；已加载的正文仍随会话上下文发送给模型。

Fork 保留正文时仍跳过；回退或压缩移除正文后可以重新注入。普通用户、助手或工具消息里的 XML 示例不算加载证据。

## 补全 CLI

npm 包提供 `context-broker-complete`，从 stdin 接收一条 version 1 JSON 请求，向 stdout 返回一条 JSON 响应。它按 `cwd` 查询随包 Skills、配置中的 sources、原有 roots 和 catalogs，不继承宿主系统提示中的 Skill。Notion 补全使用配置的 discovery 策略与 CLI 既有认证查询元数据，不返回 Skill 正文。Source 失败仍保留可用候选，另通过可选 `failures` 数组返回，Tern 提示后继续打开可用候选。无效请求或配置仍以非零退出码失败，诊断写入 stderr。

```json
{"version":1,"text":"Use$des","cursor":7,"cwd":"/workspace/example"}
```

可选字段 `config` 用于指定 broker 配置路径。所有偏移都以 UTF-16 code units 计数，包括 `edit.len` 中的原始文本长度：

```json
{
  "version": 1,
  "edit": {
    "from": 3,
    "to": 7,
    "len": 7,
    "prefix": "$des"
  },
  "items": [
    {
      "identity": "[\"local\",\"\",\"skill\",\"local\",\"local:/workspace/example/skills/design-review/SKILL.md\"]",
      "kind": "skill",
      "source": "local",
      "ref": "/workspace/example/skills/design-review/SKILL.md",
      "value": "$design-review@local%3A%2Fworkspace%2Fexample%2Fskills%2Fdesign-review%2FSKILL.md@local",
      "label": "$design-review [skill]",
      "description": "Review architecture and API trade-offs."
    }
  ]
}
```

这个响应假设 Skill 位于配置 roots 中的示例路径；value 携带完整精确身份，label 保持可读。`edit: null` 表示光标前没有 `$` 补全前缀；光标落在 emoji surrogate pair 中间会被拒绝。别名、模糊排序与 Router 优先规则和 broker 共用；调用方应用编辑前必须检查草稿没有变化。



## 原生读取、缓存与会话固定版本

Pi 通过 `read` 检查远程 Skill 后，只有实际完整交付的工具正文才可供后续问答复用；这不证明 Requires 已准备或该工作流已 active。随后明确 use、`/skill:` 或 `$` 仍须满足所选根和完整 Requires 的合同，复用有效正文时不重复注入。部分读取、错误结果、用户粘贴的标签或已被压缩移除的正文都不能替代实际交付。

会话续接沿用原来选定的固定快照，包括关联资源。Notion 后续更新由新的当前读取或显式复验发现，不会把旧会话的 A 主文与 B 资源混合。新会话可以复用有效 core Store；已有会话是否保留正文是另一层状态。模型提供方自己的 token cache 与这些应用缓存互相独立。
