# Source 首次引用的实际 Pi 验证

沿 [integration Skill](../SKILL.md) 选择本轮配对的私有 packed build；CLI 的 verify-notion-source-onboarding 拥有业务管理与原件合同。本页只负责真实 Pi 的输入授权、管理交接、普通消费、provider 字节及新客户端复用。

## 输入

使用同一 CLI 提交的 `/absolute/selected/cli/scripts/sdk-fixture.ts --catalog --materialization` 生成新目录。输入只含独立远端事实、真实 Git 原件和固定 commit/blob/hash/bytes/mode，不含消费者 snapshot、SQLite 或 cache。包必须是独立安装目录，CLI、SDK、management 三个模块和 runtime manifest 的 hash 相符。选定实际 Pi 的绝对 entry；不要把源码单测当作这个入口的执行。

上游 fixture 的 HEAD 必须已经前移，且 root 的正文与已接受 commit 不同。runner 先实际读取 Git HEAD 和对应正文，再要求 Source plan 与最终 provider 完整正文仍绑定旧 accepted commit；只改无关文件不能证明没有误跟 HEAD。

runner 启动实际 Git smart HTTP backend、受控 Notion HTTP、同一安装包的固定 manager 和真实 Pi RPC/provider serializer。manager 拥有隔离的 canonical Store 和与消费者不同的受控凭据；启动器在进程初始化前传入配置中同一 request_scheduler_root，不能让初始 admission 打开用户日用队列；client binding 只能选定固定命令，不能覆盖 generation、Source 集合、凭据、origin 或 Store。回执 scope 必须来自 SDK 对消费者的实际鉴权，manager_scope 保留管理端的实际鉴权；runner 从两边 SQLite identities 独立读取后比较，不能只比较请求回显。正常成功路径的 manager scope 与 consumer scope 可以相同或不同；两者分别来自各自的实际鉴权，不能互相替代。本受控场景特意使用能产生不同 scope 的凭据，独立证明这次分离。命令使用本轮明确选定的受支持 Node 绝对路径；示例 `node` 表示该路径。

## 来源选择前件

先读取有效配置和普通 `$` 的完整本地目录，包含 `requireAutoload: false` 时可显式引用的 Skill。Notion 中 owner/Main 缺失，只证明该成员未导入；不能据此断定裸 `$name` 会选择 Notion。普通 registry 已选中本地 Skill 时，不应调用 Source-member 发现或 manager。

保留同名本地 Skill、原裸名称和原候选事实。使用配置中真实的 namespace 提交普通 `$name@namespace`，并记录实际 prompt 与有效配置身份；namespace 不是上游 repo 或注册 Source ID。不要删本地文件、改优先级、注入 source_id，或先调用远端 list/source-members/consume 来制造冷启动前件。裸名本地正文成功、0 management 与 qualified Notion 首引用成功是两项独立证据；正文命中同名本地对象不能算作 Notion 物化通过。

`source-materialize-first` 的两个客户端都保留同名、不同完整正文的本地 canary，且没有 autoload 标记。首引用和独立客户端使用 `$lazy-root@current-sdk`，完整 provider 必须包含已接受 Git 原件并排除本地 canary；暖读继续使用首次未物化候选的原精确 token。host 回归另验证裸名只交付本地正文且 source-members/management 为 0、qualified 输入完成管理和正文闭包、未知 namespace 不回退同名本地对象。

命中所选 namespace 后，partial 目录即使 candidates 为空也不能证明「未找到」。核可见 `CATALOG_INCOMPLETE` warning、0 management、没有替代 Skill 正文；保留普通任务继续运行的非阻塞语义，不把其普通 provider 回答计作 Skill 交付。complete 空目录仍可报告无匹配，完整目录中的歧义保持明确拒绝。

日用验证还须记录普通启动 shell/argv、继承的 PATH，以及实际解析的 Git 绝对路径、版本和文件 hash。用该实际二进制执行只读 capability 检查 `git --no-lazy-fetch --version` 并保留原退出状态；不能仅凭版本字符串假定选项可用。同一 Node/Pi/HOME 不证明同一 Git；远端非交互 SSH 与用户 login shell 也不能互相代证。复现日用启动方式后再提交首引用。受控 runner 的显式工具 PATH 只证明受控环境；不要临时 prepend Git 后称为日用通过，也不要把执行环境 PATH 遗漏解释成用户日用安装损坏。

## 执行

~~~sh
node scripts/notion-sdk-pi.mjs run --package /absolute/selected/broker \
  --fixture /absolute/owned/materialization-fixture/fixture.json \
  --source-http-helper /absolute/selected/cli/scripts/sdk-source-fixture.mjs \
  --pi /absolute/installed/pi/dist/bundle/cli.js \
  --scenario source-materialize-unprepared-members --out /absolute/owned/materialize-unprepared-members
node scripts/notion-sdk-pi.mjs evidence --evidence /absolute/owned/materialize-unprepared-members

node scripts/notion-sdk-pi.mjs run --package /absolute/selected/broker \
  --fixture /absolute/owned/materialization-fixture/fixture.json \
  --source-http-helper /absolute/selected/cli/scripts/sdk-source-fixture.mjs \
  --pi /absolute/installed/pi/dist/bundle/cli.js \
  --scenario source-materialize-first --out /absolute/owned/materialize-first
node scripts/notion-sdk-pi.mjs evidence --evidence /absolute/owned/materialize-first

node scripts/notion-sdk-pi.mjs run --package /absolute/selected/broker \
  --fixture /absolute/owned/materialization-fixture/fixture.json \
  --source-http-helper /absolute/selected/cli/scripts/sdk-source-fixture.mjs \
  --pi /absolute/installed/pi/dist/bundle/cli.js \
  --scenario source-materialize-unprepared-source --out /absolute/owned/materialize-unprepared-source
node scripts/notion-sdk-pi.mjs evidence --evidence /absolute/owned/materialize-unprepared-source

node scripts/notion-sdk-pi.mjs run --package /absolute/selected/broker \
  --fixture /absolute/owned/materialization-fixture/fixture.json \
  --source-http-helper /absolute/selected/cli/scripts/sdk-source-fixture.mjs \
  --pi /absolute/installed/pi/dist/bundle/cli.js \
  --scenario source-materialize-growth --out /absolute/owned/materialize-growth
node scripts/notion-sdk-pi.mjs evidence --evidence /absolute/owned/materialize-growth

node scripts/notion-sdk-pi.mjs run --package /absolute/selected/broker \
  --fixture /absolute/owned/materialization-fixture/fixture.json \
  --source-http-helper /absolute/selected/cli/scripts/sdk-source-fixture.mjs \
  --pi /absolute/installed/pi/dist/bundle/cli.js \
  --scenario source-materialize-native-root --out /absolute/owned/materialize-native-root
node scripts/notion-sdk-pi.mjs evidence --evidence /absolute/owned/materialize-native-root

node scripts/notion-sdk-pi.mjs run --package /absolute/selected/broker \
  --fixture /absolute/owned/materialization-fixture/fixture.json \
  --source-http-helper /absolute/selected/cli/scripts/sdk-source-fixture.mjs \
  --pi /absolute/installed/pi/dist/bundle/cli.js \
  --scenario source-materialize-cancel-late --out /absolute/owned/materialize-cancel-late
node scripts/notion-sdk-pi.mjs evidence --evidence /absolute/owned/materialize-cancel-late

node scripts/notion-sdk-pi.mjs run --package /absolute/selected/broker \
  --fixture /absolute/owned/materialization-fixture/fixture.json \
  --source-http-helper /absolute/selected/cli/scripts/sdk-source-fixture.mjs \
  --pi /absolute/installed/pi/dist/bundle/cli.js \
  --scenario source-materialize-cold-budget --out /absolute/owned/materialize-cold-budget
node scripts/notion-sdk-pi.mjs evidence --evidence /absolute/owned/materialize-cold-budget

node scripts/notion-sdk-pi.mjs run --package /absolute/selected/broker \
  --fixture /absolute/owned/materialization-fixture/fixture.json \
  --source-http-helper /absolute/selected/cli/scripts/sdk-source-fixture.mjs \
  --pi /absolute/installed/pi/dist/bundle/cli.js \
  --scenario source-materialize-metadata-retirement --out /absolute/owned/materialize-metadata-retirement
node scripts/notion-sdk-pi.mjs evidence --evidence /absolute/owned/materialize-metadata-retirement

node scripts/notion-sdk-pi.mjs run --package /absolute/selected/broker \
  --fixture /absolute/owned/materialization-fixture/fixture.json \
  --source-http-helper /absolute/selected/cli/scripts/sdk-source-fixture.mjs \
  --pi /absolute/installed/pi/dist/bundle/cli.js \
  --scenario source-materialize-blocked-member --out /absolute/owned/materialize-blocked-member
node scripts/notion-sdk-pi.mjs evidence --evidence /absolute/owned/materialize-blocked-member
~~~

上述五个成功场景先运行实际模型工具的 readonly list，再提交用户字面 `$lazy-root`、growth 的 `$lazy-required`，或同名混合来源 first 场景的 `$lazy-root@current-sdk`。覆盖已登记行 Content/Current State 属性存在且值为空、仅 Source 无 Skill、Source 的 Content/Contributions 全空、已 ready 集合扩展四种初态。unprepared-source 保留管理尚未准备的真实注册事实：Status=applied、Operation 为空、Last Revision 是原 Git commit；该 commit 仅冻结所选 Git 输入，不能充当 current plan authority。原行保留 page、Main File ID、stable Skill ID 和人工字段；Members 中的 sibling 不展开，Source 声明集合不能被局部选择替换。unprepared 两例用真实 Requires 关系证明完整闭包；两者都使用当前 Library、Source 管理与消费协议，没有旧 Store 或协议 reader；source-only 不凭 frontmatter 发明不存在的依赖关系。native-root 另以真实 native 主文为明确根，沿实际 Requires 修复旧 Source 依赖，保留 native 权威和三篇完整正文；authorization_root 的 physical page、scope 和 requires_digest 必须保持，Members 不展开。

物化 ready 回执只覆盖这次 root/Requires，不构成完整目录或正文交付。Broker 请求现役 SDK serviceSync，由用户服务退休旧事实并观察当前 Library；随后普通只读 consume 精确证明所选闭包。记录管理、service-sync、consume 与 provider 的实际顺序，不恢复 Broker 全目录 reader 或第二份 Default View。同步失败、错 scope、消费不完整，或等待期间取消/切换 session 都须阻止本次交付；独立明确 metadata refresh 不应取消或改绑已接纳任务。服务的 Default 下载与其它后台 HTTP 同样计入本次窗口成本。

这五个成功场景随后启动相同 Store 的另一个空 Pi session/PID，确实在五分钟内复用第一次消费取得的缓存；Notion HTTP、Git HTTP、管理新调用均为 0。source-only 使用首次未物化候选的原精确 `alias@skill%3A<stable-id>@namespace` token，物化后的真实目录必须直接复用它，不能偷偷改成另一次宽松别名匹配。最后启动全新独立 client-2，配置、Store、cache、session 不与 client-1 共用，未复制消费者文件；它从同一 Notion 事实与 Git 取得自身原件，语义写为 0。

## 成员能力阻断与零派发

source-materialize-blocked-member 保留真实 Source-only 注册、固定 commit 的 Git 原件和有效 fixed-manager 配置，只给缺失成员声明 legacy Options.settings.member_patches 中一处有效 SKILL.md description 引号补丁。未改 Git 字节，不注入 SDK 返回值，也不删 manager binding。新的空 Pi 直接提交普通 qualified `$lazy-root@current-sdk`；初态不预热 list/source-members/consume。

SDK 必须从真实 Git metadata 发现唯一候选，完整目录返回 blocked / CURRENT_SOURCE_WRITE_UNSUPPORTED，并保持精确 Source、member、stable Skill、commit/revision 与 scope。进程级 observer 从 Pi 加载到实际 exit0 全程闭合，SDK start/end 配对且无在途请求；管理 diagnostic、固定 manager spawn、替代管理子进程和 consume 都为0。有效 launcher 的 PID 文件保持缺失或空，原 manager Store 的 operations 集合不变；受控 Notion 全部请求为只读，Source/Skill/File/关系/投影事实逐值不变。

远端不变的基线必须在真实 HTTP 服务启动完成后、任何 manager/SDK/Pi 客户端启动前保存为 before-blocked-member.json。先将这份完整服务状态与原输入逐值核对，只允许本场景已声明的缺失 blocks 属性初始化为空映射；其它启动变动必须失败。blocked-clients-start.json 绑定基线原字节 SHA 与单调时间，要求基线早于客户端边界，客户端边界早于原 Pi spawn。结束后与这份实际 before 全值比较，包含 blocks；基线缺失、伪造或采集过晚都不能通过，不能删除字段消除差异。

provider wire 要排除原主文和补丁后的整篇主文，原 Pi session 不得有 selected graph 或 materialization receipt，并保留明确的阻断提示。一次普通回复完成不等于 Skill 交付；本负例不产生暖读成功证明。先在前代独立包保留 materializable 假阳性失败，再在本轮配对新包通过同一 run/evidence 入口。Source 声明级 supported 不能替代成员能力；完整 immutable 文件证明仍由 writer 的实际 manifest/blob 校验负责。

## 冷目录与真实慢请求

`source-materialize-cold-budget` 使用独立的 unprepared-source 远端事实与空客户端，第一次用户消息就是 `$lazy-root`。 该预算切片明确配置私有消费服务 `libraries:[]`、默认并发 2；服务接收明确操作，但不在首条输入前自动观察 Library。原始启动 status 必须记录该配置，不能关闭正在运行的下载或清 Store 冒充冷启动。后台 Default 的并发和总成本另沿 local-distribution、http-smart-revalidate 与 cold50 实证核验。提交前不得执行 `notion_list`、consume 或来源发现，也不得产生 Notion HTTP。保留原五例的只读工具权限检查；这些先查目录的用例不能代替本例。

启动时本地 scope 尚未知不能永久阻断这一条明确输入：它自己的服务请求通过原 input/session/Library/观察代次检查后，可以继续管理准备及完整 root/Requires 消费，native V 仍在原接纳边界内。服务按 freshness 合同返回的未过期缓存也可有效，不能把“新增 HTTP 为 0”当成缺少资格；过期、offline、旧输入迟到及没有新请求的旧记录另有消费者状态回归。此处真实 Pi 必须运行含该接力的实际安装包，不能用预热目录或仅修改观察脚本掩盖旧产品阻塞。

沿现有 HTTP fixture 的精确 hold 复现发现、管理和消费收尾串联的路径。首次目录和初次 consume 仍是真实冷读，逐请求观察，但不再人为增加 48 秒等待；普通 read 的 60 秒边界由 core 回归覆盖。source-members 的 root GET 等 14 秒，children 和 Skills、Files、Records、Sources 四个 schema GET 各等 20 秒，共 114 秒。固定 manager 的 root、children、Skills 和 Files schema GET 各等 20 秒，共 80 秒。管理 ready 后，service-sync 的 root、children、Skills schema GET 各等 12 秒；最终普通 consume 的根与 Requires owner GET 各等 18 秒。post service-sync 与最终 consume 分别有 36 秒延迟，发现与它们合计 186 秒，全部人工延迟为 266 秒。每个请求由实际 SDK 或原 manager 发出，单次延迟低于 CLI 默认 30 秒期限；不改 SDK、产品时钟、manager 配置或 HTTP 事实。

通过须由原件重算实际时间。`cold-budget.json` version 3 将每个消费者 hold 绑定原 SDK ID，将管理 hold 绑定原 request_id 与 manager PID，并保存阶段、HTTP 开始、到达、释放、结束和实际 close。source-members 必须完整结束后才出现唯一管理请求。原 manager 的实际 spawn/close、完整 stdout/stderr 和已验证 ready 回执由同一 evidence 入口联合核对。发现开始到原 manager close 的跨度必须超过 180 秒，整次 prompt 到完成超过 240 秒；不能只相加计划延迟声称复现。实际 discovery 小于 180 秒，管理诊断小于 600 秒，初次读取小于 60 秒；ready 后到最终 consume 完成的可见跨度小于 180 秒，发现至最终 consume 的跨度扣除完整管理诊断后大于 180 秒，整次观测小于 840 秒。service-sync 和最终 consume 各自必须包含至少 36 秒的实际延迟。

管理子进程关闭后，公开管理 API 仍可能读取 Library 来验证消费者 scope。若待延迟的 post-service-sync-root 捕获了这类 GET，controller 验证仍是同一未完成管理请求、没有活动消费者 SDK 后立即释放，并重新等待相同路径。每次即时释放单列在 `deferred_holds`，保留原 request/PID、零人为延迟、完整 HTTP close；最多八次。它们不能兼任延迟样本，也不能计为 ready 后的 finalization。随后只有实际 ready 诊断之后的 SDK service-sync 可以接收三个同步延迟；两个正文延迟必须属于同一最终 ready consume。

这些观测区间不等同于产品内部的精确计费时点。管理诊断包含边界前后的少量工作，不能仅减去 manager 子进程生命周期来计算非管理时间。精确累计、切换和到期由 core 时间回归证明，包括 125 秒 discovery、163 秒 management、36 秒 service-sync、30 秒 consume 的真实 production hook 路径。真实 Pi 必须继续完成完整根与 Requires 的 provider 正文，不能拿 manager ready 代替交付。原 360 秒 RPC 外层期限保留，它容纳这次受控延迟组合，不证明实际等待了 600 或 840 秒；若外层先结束，保留原失败和未结清管理事实，不推断产品已耗尽自己的额度。run 的 `cold-budget-phase-observation` 输出实际 SDK/request/PID 和各段时长，evidence 从同一批原件重新核算。

保存全部原始账本，沿同一 evidence 入口独立复算，拒绝错 SDK/request/PID、重复请求、未闭合 manager、过短延迟或过期区间。随后仍执行同一 case 的不同 PID、五分钟内 0 Notion / 0 Git / 0 management 暖读，以及独立空客户端。旧包失败与新包结果使用不同输出目录，旧 Store 和失败标签不改。现役 core 回归另覆盖 finalization 与 discovery 的独立余额、多 root/Requires/queued input 累计、找不到候选、Stop/session switch、重入/迟到 scope，以及过期 timer 尚未执行的边界。

## 当前多 selection 目录退休

`source-materialize-metadata-retirement` 使用尚未就绪的登记 Source 事实、空客户端和真实只读发现。随后仅在场景自有 Store 增加当前 shared_library v2 的同 scope、同 Library 多 selection 目录，含完整与不完整两类。另保留同 scope 的另一 Library 目录、另一 scope 的目录及各自 fence，作为字节不变的对照。seed 不含已安装 package 或会话；通过真实 `packages/<artifact>/manifest.json` 清单核对，不读取已退役的 snapshots 表，也不保留旧目录升级场景。

被动 observer 在真实 manager close、管理模块结果、service-sync 完成和后续明确 list 返回处同步保存 payload、generation 与退休 fence。两份额外 seed selection 在 manager close 前须字节不变；实际被查询的当前 selection 可以提前由服务刷新。管理结果必须退休 close 时实际观察到的各 generation，不能只退休最初 seed 的数字。无关 Library 与跨 scope 对照的 payload、generation 和 fence 始终不变。

消费服务拥有唯一 CLI 目录事实，service-sync 可以重建这些事实；任何重建都必须严格新于实际退休的 generation，并保持完整 coverage、正确 scope／Library／物理数据库与记录身份。这个事实更新不表示 Broker 当前输入接纳了新的 V。所选 consume 仍须在服务同步后完成，并向真实 provider 交付完整 root＋Requires。随后明确 list 的 refresh 必须来自下一次独立用户请求：实际 Pi RPC 中先出现前一活动的 `agent_settled`，再出现新用户消息与 `notion_list(refresh:true)`；不能用同活动续跑代替。返回的新鲜目录须与该次服务事实及真实 HTTP 对应。不同 PID 的五分钟内暖读与独立空 client 继续验证。

`metadata-retirement/seed.json`、逐时点原件及索引和 `metadata-retirement-result.json` 由同一 evidence 入口独立复算。缺退休、fence 只覆盖旧 seed、错 scope／记录、无关字节变化、重新发布已退役 generation、没有明确刷新、消费先于服务同步完成、同活动伪装独立输入、缺原始 stderr 或实际 close 均失败。Node 负例破坏这些原件，不能只测试作者摘要。旧包失败与新包复验保留不同输出目录，不修改冻结包、旧 Store 或失败标签。

## 管理结果与消费者失败

CLI 只有在原 transport envelope、request、execution binding、library、receipt、target 和 authorization_root 全部通过后，才可在消费者 scope/load/invalidate 失败的 SkillsError.details 中提供 phase:consumer_finalization、同 outer code 的 local_error_code 和 verified_management。后者保留原 request_id、已验证 execution_id、library 和原 manager receipt；scope 仍是 manager scope。验证之前失败或 transport 未知不带这个证明。已知未派发的 SourceManagementUnavailable 保持 remote_writes:none；没有可信回执或结果不确定时保持 unknown。

Broker 再核当前 request/library/target/authorization_root、phase/code 及严格 receipt codec。execution_id 仅作为配对 SDK 已验证的 transport 事实保存，不能宣称 Broker 有第二份独立配置绑定。失败或 receipt 后取消保留原管理 status/operation/effects/scope，但不调用 onReceipt、不构造 consumer scope、不发布 ready、目录或正文。实际准备预算到期仍拒绝本轮交付，不能重新计时或丢掉已经验证的管理事实。这些是具体协议与存储升级义务；消费者有限模型没有管理 transport 或 SQLite schema 变量，TLC 结果不能替代这些实际回放。

## 前台预算与超时

每次 Pi context 共用四个累计额度和一个独立总墙钟上限：

| 状态 | 累计额度 | 计入的工作 |
| --- | --- | --- |
| read | 60 秒 | 尚未进入授权 Source 准备的普通目录/consume，以及准备 scope 返回后的 task prompt 与 active restoration |
| discovery | 180 秒 | 当前 Source scope 内三个既有 metadata 发现入口的 `withDiscovery` 调用，包括显式根和 Requires 查找 |
| finalization | 180 秒 | 授权 Source 准备的默认阶段：receipt 校验、service-sync、普通 consume，以及同次图展开中非 discovery/management 的工作 |
| management | 600 秒 | 当前有效 Source scope 内公开 management API 的等待，包括该 API 内部的消费者 load/invalidate 收尾 |
| context | 840 秒 | 从本 context 开始经过的全部墙钟时间；不等于四份额度的总和 |

真实字面 `$` 必须通过原有当前输入、来源、目标及在线条件，才可 `begin` 进入 finalization；新增计时方法不授权远端写，也不给普通已 ready 根或模型工具额外时间。`withDiscovery` 只包住三个既有 metadata 发现调用，`withManagement` 只包住原公开管理调用；两者必须由当前有效 scope 从 finalization 进入，退出后继续扣原 finalization 余额。下一条 Requires 再发现时恢复的是同一 discovery 余额。同一 context 的多个 root 和 queued inputs 共用四份余额，重复 begin、阶段切换、失败返回或第二个 manager 都不续期。重叠、重入、已返回或迟到的 scope 不得取得另一个 owner 的额度；scope 返回后仅恢复剩余 read 额度。

```mermaid
stateDiagram-v2
    direction TB
    [*] --> read
    read --> finalization: 原有授权入口 begin
    finalization --> discovery: 当前 scope 的 withDiscovery
    discovery --> finalization: 调用完成或抛错
    finalization --> management: 当前 scope 的 withManagement
    management --> finalization: 调用完成或抛错
    finalization --> read: 当前 Source scope 返回
    read --> closed: context 返回或取消到期
    discovery --> closed: context 取消或到期
    finalization --> closed: context 取消或到期
    management --> closed: context 取消或到期
    closed --> [*]
```

每次切换和最终返回都检查已耗时间，即使 timer 回调尚未运行。实现显式保留总墙钟 840 秒；四桶剩余总和更大也不能延长它。源码回归覆盖每个桶累计、多 root/Requires/queued input、失败调用、旧 scope、纯 ready 的 60 秒边界和未执行 timer 的扣账。管理的 `finally` 扣账不能丢弃真实 receipt；已验证回执仍先沿现有 `onReceipt` 退休共享事实，再由取消/当前输入守卫决定是否允许本轮发布。真实 Pi 的 cold-budget 场景证明慢发现后仍能完成慢服务同步、完整消费与新进程复用。TLC 继续验证取消、owner 和发布资格的抽象，不把 SelectionGraph 的字节预算或有限模型结果当作墙钟、Promise 调度或精确分桶证明。

超时和 Stop 只结束前台等待及旧 session 的发布资格，不终止已接纳 writer、不创建新 request、不删除 pending。固定 manager 的服务端时限与未知派发恢复仍由它自己的配置和 Store 决定。迟到回执可以失效共享事实，不能追加到已取消 session、激活选择或进入 provider。未捕获 manager exit 时如实记录未捕获；PID 消失不能推断 exit 0。原独立 cancel-late 场景继续核实际取消、session 替换、原 writer 迟到结清和后续正常消费。

## 真实取消与迟到结果

source-materialize-cancel-late 使用自己的 Source-only HTTP facts、canonical SQLite、request 与真实 Pi，不重用五个成功初态的运行目录。先让精确 Source Content PATCH 到达服务端并阻塞；原 Store 必须已保存同一 request 和 Source operation intent。随后通过 Pi 原生 RPC abort 取消当前等待，再用原生 new_session 在同一 PID 切到新 session。管理子进程和原 HTTP 保留，取消回执按结果未知记录，不能因等待取消而认定远端零写或已结清。

在新 session 普通输入无 Skill 正文后，释放原 HTTP。被动 observer 保留固定管理子进程的原始 stdout/stderr、PID 和真实 close/exit；该原 request 的成功 receipt、实际 HTTP 完成以及同一 SQLite 原意图退休共同证明结清。取消 session 的原始 JSONL 不能变化，新 session 不能出现旧 materialization receipt、selected graph 或正文；迟到前后两次实际 provider 请求也必须排除完整原件。最后在新 session 明确提交一次 `$lazy-root`，重新走普通 consume 并核完整 serializer 字节；不能重放原业务 mutation。

该场景沿同一 evidence 入口独立复算因果时间、原 request/operation、SQLite 原件和 provider/session 原件。Node 负例必须拒绝错 request、替换 Store、提前释放、把 unknown 写成 none、signal 退出冒充成功、残留 pending 以及隐藏在序列化内容中的正文。它与 CLI 固定 manager 的 late-dispatch 四例分开报告：前者证明真实 Pi 取消和 session 发布边界，后者证明未知业务/控制派发和 successor 的处理。任何失败或未知原 Store 都保留，禁止通过重置远端/删除 intent 制造成功。

## Provider 正文契约

首引、根与 Requires、普通新 PID 缓存、CLI parity 和自然任务使用同一验证模块
`scripts/provider-body-contract.mjs`。`notion-sdk-pi.mjs` 的 `assertWireSources`
和自然观察器的 `candidatePayloadBodies` 分别导出这个模块的断言与纯计数器；
live 和 `evidence` 回放必须使用同一版本。记录 verification commit/文件 hash，
与实际 CLI/SDK/Broker runtime、manager 和安装回执分别绑定。仅验证脚本或 Skill
变化不自动要求更换未改变的运行包。

以独立取得的完整原文、UTF-8 bytes/SHA 为期望。真实 `context-broker-record`
的 `<body>` 区域必须完整等于原文仅对 `&`、`<`、`>` 编码一次的结果；
不能全局 HTML unescape、反复解码、去空白或用生产 formatter 生成自己的期望。
JSON 工具结果只从实际 content/body/text 路径取正文，metadata、tool arguments
和 observer receipt 不作正证。缺失、截断、错正文、双重编码、整个 envelope 被转义、
字面 `&lt;` 被改成 `<` 都必须失败。手写 root + Requires wire 正例同时含
HTML/script、裸 `&`、字面实体、伪 closing tag 和多字节字符。

`assertWireSources` 对每个显式绑定的节点要求恰好一份、不重用物理 span；
`{text, ref, name}` 将正文绑定到同一 XML envelope 或 JSON record。
日用适配器从实际 native short-ref → selected root 映射取得 ref，不能从待测 wire
反推期望。显式 ref 不匹配时不得退回任意 raw 命中。旧字符串调用只证明完整正文，
按原文多重集核精确份数，允许不同 root/Requires 具有相同正文；不能把 body SHA 当作 owner 唯一性。身份仍须由原 SDK/native binding 检查证明，它不声称 owner/ref 已验。
`candidatePayloadBodies` 保留自然任务的被动计数范围，包含实际交付的 CLI JSON main/reference 等字段；对原 native deferred receipt 使用的其他 XML 容器也计完整单次编码文本，以同起点长 span 优先去掉重叠；身份和交付仍由原 receipt 独立证明。它不把计数等同于来源身份。`assertWireSources` 额外启用 `sourceOnly`，只从协议正文路径取正证。
禁止出现的正文仍扫描原 native entry 嵌套内容和转义文本，保留取消与 blocked 的负向覆盖。

先运行现有 `node --test scripts/notion-sdk-pi.test.mjs scripts/verify-pi-daily-candidate.test.mjs scripts/verify-pi-daily-cache.test.mjs scripts/notion-agent-analysis.test.mjs`。
随后按本页执行新的实际首引 F → 立即新 PID A → 新 PID B → 后置 D → 独立客户端。
普通安装使用 [即时复用入口](daily-installation-ui.md#首次物化后的即时复用)，由 F 的实际结果
绑定 target/graph、原始普通输入、完整 provider 和 close，后置 D 核真实 find。
A/B 全目标 Source HTTP 均须为 0，B 完成距 F prompt 完成少于五分钟；
诊断不能插在 F 与 A 之间。普通插件的本地 Git 沿同页的实际代码/可执行文件/完整调用栈
归因并保留原计数，source 或 unknown 非 0 仍失败。单测或旧 wire
离线复算不代填这些阶段。原首引若已物化而验证助手失败，保留原 exit/status 和未跑的 warm；
只读重算使用新结果，不能覆盖旧失败或重放该成员制造“首次”。

## 证据

每个 manager 必须由原请求、固定 binding、子进程 PID、完整 stdout envelope/receipt 与真实 child close 绑定；stderr 包括空文件也保存字节/hash。远程 wrapper 的 close 不等于远端 manager close，PID 消失不等于 exit 0，缺失时如实标未捕获。

保留 source-facts、after-materialization、after-independent-client、Notion/Git 原始账本、manager immutable inventory/绑定、真实 manager PID/exit、完整 stdout/stderr 字节与 hash、Pi PID/session/lifecycle、SDK 诊断、完整 wire 及每个原文 hash。现役 `notion-sdk-pi.mjs evidence` 独立复核 provider 文件与这些阶段事实，不能只看汇总 status。

`context-broker.notion-materialization` 和 session 的 `context-broker-materialization` 是管理证据；普通 `context-broker.notion-sdk` consume 及原始 provider 序列化是另一层证据。管理成功后才允许普通 consume 形成新选择。consume.remote_writes 恒为 none，投影写尝试恒为 0；body 来自完整 Git 原件，旧 Notion 生成正文不能充当 oracle。

其余 authority/receipt 负例沿以下现有单测核对：真实 input receipt、精确 roots/scope/session/branch、引用/代码围栏美元名、取消与撤销；请求/返回 Library、注册、commit/revision 和 physical identity；pending/blocked、迟到 receipt、旧 pin 和最终 provider fence。它们不能替代上述实际 Pi 成功和取消路径。

~~~sh
bun test packages/context-broker/scripts/preparation-authority.test.ts packages/context-broker/scripts/source-materialization-contract.test.ts packages/context-broker/scripts/source-member-candidates.test.ts packages/context-broker/scripts/notion-management.test.ts packages/context-broker/scripts/source-materialization.test.ts packages/context-broker/scripts/source-materialization-service.test.ts packages/context-broker/scripts/notion-sdk.test.ts
bun test packages/context-broker/scripts/host-prepare.test.ts packages/context-broker/scripts/resource-read-host.test.ts packages/context-broker/scripts/host-content-search.test.ts packages/context-broker/scripts/nonblocking-context.test.ts
PI_QUEUED_INPUT_PACKAGE=/absolute/installed/pi bun test packages/context-broker/scripts/pi-queued-input.test.ts
node --test scripts/notion-sdk-pi.test.mjs scripts/notion-sdk-pi-metadata-retirement.test.mjs scripts/skill-consumption-source-observer.test.mjs scripts/notion-skill-graph-model-evidence.test.mjs
~~~

未知写另由 CLI operation/source-writer 的真实 HTTP/Store 回放和 current-lifecycle 的 SourceWriterSettlement 负责。业务/控制 PATCH 结果未知时，即使 desired 相等也不能派发第二次；唯一原写终结前拒绝 successor，任一子意图未结清就不能先替换父 Source。客户端取消仅撤销等待和发布资格，不删除 manager pending 或因超时自动接管。

消费者另有 `SourceMemberSelection` 有限切片，区分已有本地选择、所选 namespace、complete/partial 及 0/1/多个匹配；三个删守卫负例分别检查来源边界和 partial 管理准入。它以真实解析后的选择和目录作为输入，不证明普通 registry 构造、完整名称解析或启动 shell 的 Git 选择，也不证明 manager 完成。保留上述 mixed-source host/实际 Pi 和日用环境前件，不能用模型通过替代它们；具体动作/源码对应见 consumer-state Skill 的 `SourceMemberSelection` 合同。

如果目录、TTL、readiness 或事实失效发生变化，还必须运行 [新进程缓存四例](session-cache-recovery.md#新进程复用) 的 http-warm-restart、http-warm-directory-expired、http-smart-revalidate、http-smart-current。它们拥有原先缓存全链路回归，新增物化案例不替代它们。

现役 CI 使用同一冻结 CLI 生成器、独立安装 Broker 与 Pi 1.6.0 执行原五例、独立取消迟到例和冷目录慢请求例与当前多 selection 目录退休例，以及成员能力阻断负例，随后逐例运行同一 `evidence` 入口。失败也保留原始证据。`verification-skill-routing.test.mjs` 要求生成器、九次实际执行、九次独立回放及各自上传目录齐全；文档有命令不能替代该自动执行链。

## 结果范围

实际 Pi 加真实 Git backend、受控 Notion/provider 记 controlled-Pi。live Notion、自然模型及普通日用安装各自保留 not_run，直到同一候选实际执行。管理 ready、完整 consume、provider bytes、provider 接受和 turn 结束分别报告；Source materialization 不承诺人类阅读投影。

原始失败保留，新结果给 retest_of。未做独立冷启动 Skill 使用评估则 instruction_evaluation:not_run。清理只限本轮已退出的进程和自有绝对目录；任何仍有未知派发的 manager Store/原件都必须保留，不以删除或强制 ready 获得通过。
