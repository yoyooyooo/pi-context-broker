# Broker reference

[English](./reference.md) | [中文](./reference.zh-CN.md) · [Project overview](https://github.com/yoyooyooo/pi-context-broker#readme)

Full configuration, discovery and injection reference for the Pi/OMP broker. Start with the [quick start](../README.md#quick-start).

[Skills](#skills) · [Routers](#routers) · [Configuration](#configuration) · [Sources](#built-in-sources) · [Rules](#rule-files) · [Commands](#commands) · [Completion CLI](#completion-cli)

### Library identity and session selection

A Source uses `library`, the root page UUID or Notion URL returned as
`library.library_id` by CLI initialization. The four direct child databases are
physical bindings, not alternate selectors. SDK 4 verifies descriptor v2,
the root and all four table bindings before use, including an empty Library.
Old `source.database`, `--database` and `--entry` selectors are rejected.
The session command accepts a root UUID, Notion URL or `default`. Invalid arguments
are rejected before admitting a selection and leave the current selection unchanged.

Explicit Notion View or Profile queries remain scoped to the selected Library. Broker has no Source-level Profile or Default View override. CLI policy and a query result do not replace the service’s local Default view.

Broker resolves the CLI global `default_library` through the same SDK; it has no
second global default. Every accepted input uses SDK `selectLibrary` to read local
selection without Notion I/O. `resolveLibrary` verifies the root and tables, with
that validation reused for the same root. External default changes affect the
next input; accepted tasks retain their original root. `/context-broker library ROOT` changes only the active
session branch; `default` selects the CLI default. A Source without `library`
binds that default. The selected root must match exactly one enabled Source.
A failed switch records a blocked request; default operations cannot fall back
to the previous root. Retry an explicit selection after correcting access.

Every accepted interactive/RPC submission retains its Library. A switch changes
future default discovery, short references and `notion_ctl cli_source: null`.
Existing tasks, active roots and snapshot pins keep their original identity.
Fully qualified references can select another enabled Source without switching
the default. CLI management uses the returned `library` with `--library ROOT`.

Unqualified `$name` and default discovery query only the accepted Library. An
explicit `$name@source` or configured namespace queries that enabled Source on
demand, then retains its full root identity. A submission can explicitly use
several Sources; foreign results never enter the default menu or change a Profile.
Metadata tools follow the same rule: omit `source` for the accepted Library, or
supply one exact enabled Source ID.


## Skills

Context Broker discovers `SKILL.md` files through legacy `skillRoots` and built-in filesystem sources, and Notion Skill metadata through built-in Notion sources.

For legacy `$` discovery and configured skill invocations, roots are scanned in configured order and the first normalized
skill name wins. Source records keep separate identities and canonical tokens; see [built-in sources](#built-in-sources). Put a distributed runtime root before a source catalog when the
installed copy should take precedence. Directory and `SKILL.md` symlinks are
followed, but the discovered path is preserved for relative references. Broken
links and ancestor cycles are skipped; scan depth, ignore, and size limits still
apply. This does not rewrite links inside skill bodies or explicit bundle member
paths.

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

`requireAutoload` defaults to `true` and filters configured Skill invocations and keyword rules to Skills with `autoload.enabled: true`. Explicit `$name` lookup and completion discover configured Skills regardless of that gate. `CONTEXT_BROKER_REQUIRE_ENABLED` overrides the gate for configured invocations and rules.

## Bundled Skills

Ordinary product maintenance and Source sync default to the actual paired package's `ntn-skills-maintain` and `ntn-skills-sync`. Guidance advertises their exact paths for native `read`, or the paired CLI's `skills get NAME` argv when only shell is available; it does not preload either body. `get` emits Markdown by default; `--path RELATIVE_FILE` selects a reference, `--full` includes all supporting files, and `--json` returns structured output. `skills list` discovers the package catalog and `skills path NAME` locates the matching package directory. These commands work offline without a Notion library or a separate Skill installation. Workflow origin and data target are independent: choose the write Source and Library explicitly, without falling back to the first configured source. Ordinary business Skill discovery remains unchanged.

An explicitly chosen Notion team workflow retains its exact source, record and selected version. Discover it in that source if needed, then inspect its exact ref. Inspection does not adopt it. To apply it, call `notion_use` with that ref to load Requires, unless the closure is already prepared. With shell access and no native use tool, use that source's CLI `use EXACT_REF --library ROOT_UUID --json`; CLI refs must be canonical, never session `sr:` handles. If neither route is available, report unavailable adoption. Generic hosts use their available `skill_prepare` purpose `use` route. Pending, partial or failed access never silently switches the selected workflow to a Builtin. The edited Skill itself stays inspection-only. Local and packaged workflows keep their native selection path; selected instructions persist until explicit refresh.

`$ntn-skills@builtin`, `$ntn-skills-maintain@builtin` and `$ntn-skills-sync@builtin` are ordinary local Skills shipped with the Broker and standalone Tern query. They appear in `$` discovery only when at least one configured `type: notion` source is enabled (`enabled` is not `false`); without enabled Notion sources they remain packaged but are hidden from discovery. The installed entrypoints and relative references are readable offline even before Notion authentication succeeds and without a global `ntn-skills` executable. Choosing them follows the same discovery, draft and loading path as any other `$` Skill.

In Pi, ordinary local sessions with no enabled Notion source expose no Notion candidates, tools or system guidance. Explicit setup can still read `skills get ntn-skills-maintain --path references/setup.md` through the CLI, including offline. Daily CLI consumption is `ntn-skills list [--query TEXT]`, `read REF` and `use REF`; `files` and `export` are optional helpers, and management commands live under `ctl`. In Pi, an authorized management task can discover the deferred `notion_ctl` tool and request `{cli_source:"SOURCE_ID"}` for the chosen source's bundled executable and Library root scope; `bash` must be active to use this route. This locates a data target without changing the instruction source. OMP/Tern evolution is deferred.

Private package content has a `builtin:<name>` identity and a fixed `@builtin` selector when enabled. A same-name filesystem or Notion entry remains independent and receives its own selector. A configured source named `builtin` cannot claim these official tokens. Physical aliases of the same bundled entry are deduplicated before local name precedence.

Upgrading the Broker/companion upgrades its paired CLI, workflows and resources. Restart the host after changing extension code. Bundled Skills have no separate installation state or update procedure. Notion and explicitly configured local Skills keep their own identities and lifecycle. Package changes do not silently replace an active task's selected instructions.

The host command surface is `/context-broker` for Library selection, explicit synchronization, and diagnostics. CLI tasks use ordinary `$` workflows or the actual CLI directly; `/ntn-skills`, its save wrapper and Tern management/schema palettes are no longer registered.

## Routers

Routers live in discovery catalogs. They inject an index, not the full member files.

Notion Router records use `ROUTER.md`. The CLI owns their body and deterministic member index; the broker loads only the selected entry. Subscription Routers are usable only after the CLI publishes an active member mapping.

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

When you type `$workspace-collab`, the model sees the bundle description, policy, and member list. It does not receive `docs` and `chat` bodies unless a later step reads them.

Rules can inject the same lightweight index without loading member bodies:

```yaml
id: collaboration-keywords
inject:
  - router:workspace-collab
match:
  - contains:
      - team workspace
```

The `router:` prefix is required for rule targets. Unprefixed rule targets keep the existing Skill-only behavior. Router rule lookup uses exact names or aliases from configured discovery catalogs and does not fuzzy-match.

## Content lifecycle

Every CLI catalog exposes `records` with required `id/kind/locator/name/alias/description/default_context/entrypoint/ref`. The broker rejects unknown kinds, malformed locators and legacy `skills/skill` responses. Selected consumption binds the complete main body and file manifest to one source, scope, record and immutable snapshot. Entry files are `SKILL.md`, `ROUTER.md` and `PROMPT.md`.

Select a Prompt explicitly with `$alias@notion`. Each submission owns a new invocation, session generation and prepared snapshot set; preflight and dispatch reuse that exact snapshot. Repeating the same Prompt on the next submission appends its full requirements again at user-task level, preserving original text and images. Prompt never enters native Skills, default discovery, background preparation, keyword activation or system prompts. Stop, timeout and session changes invalidate pending dispatch. Completion acceptance changes only the draft; all hosts and detached completion share `identity/kind/source/ref` and existing UTF-16 edit ranges in protocol v1.

The submitted Prompt snapshot remains the authority for entry and resource reads after `agent_start` releases preparation. Upstream changes cannot replace it during that turn. Turn end, cancellation, reset/refresh and session boundaries discard this authority; a new submission prepares fresh requirements and resources without a session-level loaded marker.

Old domain Bundle catalogs and stored session markers require explicit conversion with `node scripts/migrate-content-assets.mjs INPUT OUTPUT`. Runtime discovery accepts only Router records. Conversion writes a separate output and preserves immutable snapshots and resource paths.
Conversion is limited to catalog records and recognized Broker session envelopes/details. It preserves authored text, immutable snapshot IDs, resource paths and unknown nested fields literally; only schema-owned kinds, Router references and source receipt identities change. Mixed catalog envelopes and malformed members fail before output publication. Run the standalone regression with `bun test scripts/migrate-content-assets.test.mjs` from the checkout root.

## Configuration

Config resolution order:

1. `CONTEXT_BROKER_CONFIG`
2. `<agentDir>/context-broker/config.yml`
3. `<agentDir>/context-broker/config.yaml`
4. `<agentDir>/context-broker/config.json`

`PI_CODING_AGENT_DIR` sets `agentDir` when present. Otherwise the plugin uses the host default:

- Pi: `~/.pi/agent`
- OMP: `~/${PI_CONFIG_DIR:-.omp}/agent`

Full config example:

```yaml
skillRoots:
  - ~/context/skills
extraSkillRoots:
  - ./.agents/skills

# If omitted, the broker uses rules next to the config file.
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

### Built-in sources

`sources` adds typed sources beside `skillRoots`, `extraSkillRoots`, and discovery catalogs. Filesystem paths resolve against the consumer's working directory, and `~/` expands to the home directory. Notion content belongs to the paired CLI/core Store.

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

| Field | Applies to | Meaning / default |
| --- | --- | --- |
| `id` | Both, required | Unique source identity; letters, numbers, `.`, `_`, `-` |
| `type` | Both, required | `filesystem` or `notion` |
| `enabled` | Both | `true`; `false` skips discovery and prevents new activation |
| `namespace` | Both | Defaults to `id`; qualifies selectors |
| `roots` | Filesystem, required | Nonempty paths containing Skills |
| `scan` | Filesystem | `maxDepth`, `maxSkillBytes`, `ignore`; defaults to top-level `scan` |
| `requireAutoload` | Filesystem | Defaults to the top-level value, then `true`; filters discovery by `autoload.enabled` |
| `library` | Notion | Library root UUID or URL; omission binds CLI `default_library`, never the first configured Source |
| `discovery` | Notion | Explicit metadata query policy with `maxAge` and `offline` |
| `activation` | Notion | Selected consumption policy with `maxAge` and `offline`, enforced by core |
| `preparation` | Notion | Optional `maxNodes`, `maxDepth`, `maxInstructionBytes`, `maxContextBytes` for selected graph preparation |
| `requestTimeoutMs` | Notion | Per-network-attempt timeout, positive integer ≤ 2147483647; CLI default 30000 ms |

`maxAge` accepts `0` or an integer followed by `s`, `m`, `h`, or `d`. `offline:true` permits only eligible local facts and files. An unavailable local result fails explicitly. The [schema](../examples/config.schema.json) rejects retired `command`, `cacheDir`, `prefetch`, `default_view_id`, and `profile_id` configuration. Broker does not own a remote timer or content cache.

The user consumption service owns remote discovery, complete Default installation, and publication. Configure and run the service with the installed paired CLI. Default eligibility requires Enabled, Default Context, and a Skill or Router kind. The service publishes local view V and managed symlinks S only after the complete root and Requires files are installed. Default removal withdraws later discovery without changing accepted fixed versions. Explicit View queries through the CLI/SDK remain remote interactions and never replace V.

Session start and the next independent input reserve V plus still-active pins before Pi changes its native registry. Only a matching accepted input commits that reservation. Expired, cancelled, superseded, and late reservations cannot become accepted references. One Pi 1.6.0 ResourceLoader registry supplies model descriptions, native `/skill:` commands, `get_commands`, and completion. Its bridge excludes S as a duplicate input and preserves ordinary local Skills. A running activity, steering, follow-up, and retry keep the admitted registry until `agent_settled`. Idle menu polling and automatic same-screen adoption are deferred.

`$` completion filters local candidates and the SDK's local candidate snapshot. That metadata does not prove current authorization or complete instructions. Explicit non-Default discovery and consumption go through the service. Esc closes pending and open menus, and accepted ordinary or queued inputs retain their exact Skill, Source, and Library identity. Later drafts cannot rebind them.

Default files and fixed files already complete in the Store use the local core reader even if the service is stopped. Missing non-Default bytes require an explicit service operation. `consume` returns the full selected main and Requires instructions, fixed file identities, and real local descriptors. A complete manifest alone does not mean every non-Default supporting file is local. Broker reads those files from the same Store tree as they arrive; it creates no alias main, stub, or private resource copy. Each explicit Prompt submission obtains its own material. Builtin files remain in the installed package.

### First explicit selection of a registered Source member

A literal `$` submitted by the user can prepare a registered upstream member that
has no current consumable content yet. Broker first resolves its exact Library,
registered Source, member and stable Skill identity. A member without a Skill row
remains a metadata candidate; it never receives a fabricated page ID or `skill://`
reference. Cached candidates expose `ready`, `materializable`, `preparing`,
`blocked` or `unknown` readiness. A complete directory is required for unique
alias matching; a partial result does not authorize a write.

The configured manager performs the finite, incremental operation through the
separate paired management entry. It retains existing materialized members,
prepares the necessary Requires closure for use, and leaves Members lazy. It
writes only the persistent consumption contract; Notion reading projections are
not part of this path. Missing manager configuration, ambiguous identity, blocked
policy and unresolved writes fail explicitly. Broker does not substitute an
arbitrary local CLI or follow a new upstream revision to make the request pass.

If a native root has no registered Source but its Required dependencies include
unready registered Skills, the SDK supplies a fresh complete Requires observation
for that exact physical root. The manager rechecks the root and relation digest
before preparing only those dependencies. Error messages and Members never grant
this authority. Broker then consumes the original root again.

After a validated management receipt, the CLI retires affected persistent facts
and Broker retires its scoped metadata and stale explicit waiters. It requests
service synchronization, then the ordinary readonly `consume` operation must prove the complete graph, body and file directory
before Pi receives any instructions. A management receipt is not a loaded or
delivered receipt. Its `scope` is verified under the consuming client; `manager_scope`
retains the fixed writer attribution when the credentials differ. Management effects are recorded separately from consumption
effects; pending or unknown writes remain pending or unknown.

Ready selections keep the normal cached consumption path without a discovery or
management call. Lists, completions, model reads, restoration and
configurable rule injections do not acquire management authority. Code examples
and quoted Markdown `$` text do not grant it either. Cancellation ends the
foreground wait and retires that input's publication authority; an accepted
management operation keeps its durable recovery state. Existing session pins
are preserved.

The paired runtime requires SDK 4, Consume 2, and Resource Read 2. Consumption performs no remote semantic writes and has no `readOnly` option. `readLocalView`, `reserveLocalSelection`, `consumeInstalled`, and fixed reads use core files; explicit remote operations use the user service. `readCandidateSnapshot` is a local metadata read. There is no combined catalog/Default-View operation or catalog-settled callback. Incompatible packages fail before dispatch.

Within the effective outgoing request, a complete Skill or resource body appears once for its exact identity and selected version. Explicit repeated `read` and `notion_use` operations still run, but their model projections can reuse a complete body and generated directory already present in that same request. Each operation retains its own effects. Summaries and past loaded flags are not complete-content witnesses. Original session entries and tool results remain intact. Retiring old source text does not erase an observed or unknown operation outcome. See the [projection contract](skill-consumption-runtime.md#presentation-and-proof).

Authenticate using the existing `ntn-skills` project token. If explicit configuration is needed, use `ntn-skills ctl config set-token --stdin` with a trusted secret-input pipeline. The CLI prioritizes its saved token, then nonempty `NOTION_API_TOKEN`; missing credentials return `AUTH_REQUIRED`. Broker and Tern configuration have no token field.

The build packages a standalone `ntn-skills` CLI, its three workflow Skills, runtime dependencies and license notices in both products. Pi's SDK is bundled from the same selected `ntn-skills` package as the CLI. [Build input selection](../CONTRIBUTING.md#bundling-cli-and-skills) determines the shipped version. Online Notion sources use the project's direct HTTP engine. `/context-broker doctor` invokes the bundled CLI's `ctl doctor --library ID`, requires `transport: direct_http`, `notion_api_version: 2026-03-11` and authenticated access, and can populate caches. Without a Library selector, the CLI resolves its configured default. Offline discovery requires complete existing Notion caches; packaged Skills require neither Notion access nor those caches.

Source failures retain safe source/code/message information. A valid partial remote directory keeps exact records and a nonblocking `CATALOG_INCOMPLETE` warning, without proving absence or unique names. Authentication, physical permission, transport failure, and business eligibility remain distinct. Local Default discovery uses the service’s accepted V; an explicit query does not replace it. Complete fixed-file checks still gate selected body delivery, while local Skills and ordinary chat remain available.

Pi registers the extension and composer from local state. Interactive, RPC, print, and JSON ordinary inputs do not start or await remote directory work. An explicit selection or tool request can wait for its own service operation within the corresponding cancellation and deadline boundary.

Pi builds its model Skill directory from the admitted native registry. Broker does not inject a second Default catalog or a history of catalog cards. Local metadata candidates support explicit discovery without becoming native Default entries. Selections still require complete graph, authorization, identity, and fixed-file checks; an old session cannot publish late preparation into its replacement.

Notion UI changes are external to the CLI cache. Exact references fix identity, not freshness: current reads can reuse an eligible observation, while fixed reads preserve history. Broker retains the SDK's original validation time and remote/cache origin. Metadata, read and use update one scoped eligibility owner; older caches or historical pins cannot clear a newer denial. Exact dependency failures update that dependency, not a guessed root. Cancelled/retired operations and older in-flight results cannot replace a newer accepted verification.

`notion_list({query?,source?,view?,limit?,cursor?,refresh?,search_in?})` is an explicit metadata request unless content mode is selected. `refresh:true` requests current metadata for the exact source, or the accepted turn’s Library if source is omitted. The service owns freshness and remote work. Each Broker waiter has its own deadline and cancellation; a refresh does not cancel another caller or replace native V, selected graph pins, or fixed references. Reading cached results does not renew their original verification time. `/context-broker refresh` explicitly requests service synchronization before local discovery.

### Explicit remote content search

`notion_list({search_in:"content",query:"a distinctive phrase",source:"team",limit:20})` searches Notion content only when the user's task requests that search. Omitted `search_in` and `search_in:"metadata"` retain metadata discovery and never start MCP or OAuth. Content mode requires a nonempty query, an enabled online Notion Source with a verified Library root, and a limit from 1 to 50. Omitting `source` uses the accepted turn's Library; an explicit source ID can select another enabled Source. The query goes only to that connection after the SDK checks its root and table bindings.

The bundled CLI/core owns MCP transport and credentials. REST and MCP credentials remain separate. A configured MCP token takes precedence; rejection does not switch to another OAuth account. Without a usable grant, an explicit foreground content search can show Pi's authorization screen and open the system browser. Esc cancels that search's waiter. Headless, RPC, print and JSON modes do not open a browser; authorization-required output provides `ntn-skills auth mcp login` for an explicit CLI login. The host allows at most six minutes overall, with the SDK's separate five-minute authorization and sixty-second search budgets. Missing callback capability, rejection and timeout end the operation.

Successful records have passed fresh REST owner, physical page, Source and Skill Enabled checks. A supporting-file hit identifies its owning Skill. The result reports `notion_remote_match`, its native/projection/supporting-file representation, `coverage:"remote_non_exhaustive"` and `exhaustive:false`. Matching a Notion title or projection does not establish that the fixed Skill snapshot or Git-backed resource bytes contain the query. Empty, filtered and partial results do not establish absence.

Content search stores no local full-text index or result-page cache. It returns `next_cursor:null` and `pagination:"not_supported"`; every content cursor, including a metadata cursor, is rejected before MCP I/O. Metadata cursor behavior is unchanged. `refresh:true` refreshes the selected REST directory without claiming to refresh Notion's remote search index. Searching does not select instructions, change root/Requires pins or replace the active task graph. All hits, empty results and errors are retired if the request, session/branch/tree, source, metadata or accepted qualification changes while they are pending. A valid authorization resumes only the original still-valid parameters.

When a user asks whether a named Notion Skill exists or is available, the Agent must call `notion_list` with that name as `query` and `refresh:true`, including in an existing conversation and after an earlier hit or miss. The local Default catalog and conversation history do not replace this check. Explicit source choices still apply. The lookup reads metadata only and keeps selected root/Requires versions fixed. Answer existence and stated-purpose questions from the returned metadata; inspect or apply the instructions only when that is the user's request. A fresh, complete lookup can establish that no available match was found in the searched scope; offline, stale, failed or partial results cannot establish current absence. Continue pagination with the returned cursor and without another refresh. A disabled Skill may be absent from the available directory; this does not prove its Notion page is missing.

`freshness.sources` reports each selected source's original SDK `validated_at`, elapsed `age_ms`, `max_age_ms`, `policy` and `stale` separately from `coverage.sources[].exhaustive`. Missing observations have null fields, not a new verification timestamp. Repeated list calls advance the reported age without renewing validation. Failure and partial coverage remain visible even when some metadata is available. A successful fresh lookup and a complete lookup are separate claims. Cursors bind to the metadata publication as well as effective availability and View/coverage, including a refresh that returns identical entries. Restart pagination after refresh; `cursor` with `refresh:true` is rejected before acquisition.

Current eligibility, fixed selection, and delivered text are separate. Enabled and Default changes affect new discovery and selection; they do not silently split an already accepted complete task. Known physical permission denial or a changed authenticated scope can block further Broker-controlled delivery, without editing history or retracting a sent request. An explicit new graph replaces the old selection only after complete files, identity, and budget checks succeed.

`Default Context` selects complete local distribution together with Enabled and kind. A complete Skill or Router enters V; a Prompt never does. Removing Default withdraws the native entry at the next admission boundary, while accepted root and Requires pins remain fixed. Notion Views are explicit remote query filters, not a Default authority.

Pi captures the accepted input, images, Library, and selection receipt synchronously before asynchronous local adoption. Native `/skill:` preparation uses the admitted real path and Pi’s own expansion; Broker verifies that complete native body before crediting its delivery, then supplies missing Requires once. Explicit selection and recovery use the cancellable context boundary. Ordinary reads share 60 seconds. An authorized Source episode has separate cumulative discovery and finalization allowances of 180 seconds each, a 600-second management allowance, and an 840-second wall limit. Finalization covers service synchronization and complete consumption. Multiple roots and queued work share the same episode without resetting its budget. These budgets grant no management authority. Stop, Escape, RPC abort, and session changes retire the waiter and its publication rights; an accepted management operation keeps its recoverable Store state. Preparation failure withholds incomplete instructions, reports a warning, and continues the original conversation.

Public `notion_list` metadata calls, `notion_use` calls and `notion_ctl cli_source` verification each have a 60-second operation budget. A Broker-owned scalar read shares that budget across lookup, preparation and its native file read; if the native read executor cannot be installed, the read-hook acquisition is still bounded. An ordinary native read keeps its original arguments, result and execution budget. Content search retains a 360-second total budget, now including initial Library resolution. Resource batches retain their explicit `timeBudgetMs` (default 30000, maximum 120000) and `RESOURCE_TIME_BUDGET` error. Both deadlines and user cancellation settle the Broker boundary even if a producer ignores its signal. A timeout becomes a controlled tool failure while the conversation continues; late results cannot add source receipts or activation. The `cli_source` limit covers root verification; a separately authorized CLI process retains its own timeout.

Before serialization, fallback removes Broker-owned instructions at verified receipt spans or owned tool-result boundaries while preserving ordinary user text and images. The final-payload fallback edits recognized native message slots and tool-call IDs, retaining unrelated tool declarations, images and provider signatures. Only OpenAI-completions with the existing Undici wire observation can prove exact request-byte delivery; other serializers are not promoted to wire-confirmed delivery. An unknown payload shape relies on the earlier safe context projection and receives no speculative recursive rewrite. A failure after a request was sent cannot retract those bytes and does not create a new active confirmation or persistence receipt.

Pi records active instructions only for the current, uncancelled request after `after_provider_response` receives a 2xx status. It checks the complete bodies in that request and, for Notion records, their fixed `use` graph before appending `context-broker-active-sources`. This event reports response headers, before the response stream finishes; it confirms logical request acceptance, not model completion and not final wire delivery. `before_provider_request` is not the last payload mutation: later handlers can replace it, and the response event has no body. On the normal `openai-completions` HTTP route, the broker checks serialized tool results and broker-owned user/custom deliveries against that context, binds the entity digest, and records a wire receipt only when Node Undici observes the same digest on that run's model endpoint. A known mismatch does not confirm active, selected, or persisted state. A body already sent stays dispatched and is not rewritten as provider status 0. Other APIs, mock providers, and non-Undici transports stay explicit non-wire coverage. `/context-broker request` prints at most 32 in-memory hashes, counts, fixed snapshot pins, copied/reused/retired state, sanitized `remote_writes`/`author_content`, and errors. It stores no source body, path, ref, or secret, and it adds no model tool. Scalar and batch `contextBrokerResource` results are checked with main and preparation results. A same-endpoint concurrent dispatch that cannot be tied to one run is unknown, not a wire success. An in-process mock payload remains logical-only. Cached files, a `ready` result, a selected graph, a summary and display-only loaded logs do not establish active state. The [Skill consumption runtime](skill-consumption-runtime.md) describes these separate current states.

Pi 1.6.0 uses a small bridge to replace the existing ResourceLoader array at the declared admission boundary. Startup and the first `/reload` share the `_buildRuntime` capture point. Model descriptions, native commands, command discovery, and completion use that one array. Ordinary native command expansion reads the real installed main. Message injection alone is not command-refresh evidence. `/reload` preserves the in-memory session; reopening is required to read a transcript that a one-time migration changed on disk.

OMP and Tern acceptance is deferred. They do not retain a separate remote Default View owner, prefetch lane, or compatibility content Store. Pi’s actual native registry and provider evidence define this round’s host acceptance.

The paired CLI/core owns one persistent Store, credential and Library isolation, current evidence, and remote request scheduling. The user service owns remote operations; Broker retains only session selection, delivery, and local admission state. Source IDs and namespaces remain part of accepted identity, but do not create another content Store.

Catalog age uses the SDK’s original `validated_at`. Cache reads and process restarts do not renew it. Local candidate snapshots can be inspected without remote I/O; only explicit remote queries refresh metadata. The service independently observes configured Libraries and publishes complete V. Existing menus and in-progress activities remain stable until the declared input or explicit discovery boundary. Fixed activation and resource identities remain separate from metadata freshness.

Skill activation inherits the paired SDK's one-hour content default unless an explicit activation or shared Profile rule selects another policy. Existing `activation.maxAge: 5m` configuration remains a five-minute override; change it to `1h` to adopt the new duration. Local Library routing does not start a separate remote verification. A new process can reuse a complete, unexpired root and Requires graph in the same credential scope and Library without HTTP, retaining the original `validated_at`. Explicit refresh, expiry, missing bytes and unknown credential scopes still use online admission; known exact denials still block consumption. Discovery retains its separate policy and may refresh metadata while content remains cached.

When a new Pi session has no expected Notion candidates, inspect its enabled Source, the installed paired package, and `ntn-skills service status`. Default entries require complete installation; an empty or pending V does not establish that the remote Skill is absent. Use explicit discovery for non-Default records. A refresh does not migrate legacy schemas or execute new extension code.

`SOURCE_RESPONSE_INVALID` means the observed response failed the current strict protocol. Remote records require a `shared_skill` locator, canonical logical ID/ref, explicit `enabled`, and matching database/data-source coverage. `notion_page`, `notion_subscription` and attached `upstream` metadata are rejected. Compare the response with the installed paired package; checking a source checkout does not upgrade Pi. Install matching CLI/SDK and Broker packages, then start a new Pi process. A catalog refresh only reloads data. Real terminal candidate selection and complete-body delivery remain a separate daily-use check.

`STATE_CUTOVER_REQUIRED` preserves its code through catalog, body and resource operations. Start the current CLI with a fresh `NTN_SKILLS_HOME`, which owns `state.sqlite`, and retain the previous home for any needed byte recovery. Old sync/upstream configuration also requires a fresh `NTN_SKILLS_CONFIG_HOME`. Changing `NTN_SKILLS_CACHE_HOME` does not migrate state. Unique authored content, valid selected references, and unresolved management operations require an explicit one-time cutover before retiring the old Store.



Catalog provenance accepts only `role: content`; an omitted role has the same meaning. Every current record belongs to its declared database/data-source pair and a successful `coverage.queried_data_sources` query. The configured Library root must match catalog `library_id` and every returned record. Physical database and data-source bindings remain independently checked. Source ID, namespace and credential scope remain bound through metadata registration and exact-ref activation. The logical `skill://architect?library=44444444-4444-4444-8444-444444444444` identity and its physical page UUID are checked separately. A direct read does not prove directory completeness; a partial catalog retains exact available records and an explicit coverage failure.

Record identity is `JSON.stringify([sourceId, sourceScope, kind, locator.type, id])`; source is independently local/notion. Filesystem identities use the real file path. Automatic Notion completion normally inserts `$alias@namespace`, adding a page ID for collisions; accepted identities are captured synchronously by the current preparation gate before any asynchronous work. A new draft accepted while that submission runs cannot replace its identity or be cleared when the earlier turn ends.

Detached/manual completion always inserts the existing full identity syntax: `$alias@<normalized-page-id>@namespace` for Notion and `$name@<encoded-local-id>@namespace` for filesystem content, with `local` for legacy roots. A renamed alias still resolves the same exact identity. Official bundled Skills retain `$name@builtin`. Candidate labels remain short and readable. `skillRoots` retain first-name precedence within local roots; independent source and content-kind identities remain separate. Shared selectors still reject ambiguity.

Autocomplete and manual search use the record's authored name and the configured source namespace. Use `$alias@namespace` to disambiguate sources; detached/manual acceptance also carries the exact page ID. A repository label or subscription name does not create an implicit namespace or establish an identity. Unicode and percent-encoded aliases remain opaque, and every accepted choice resolves back to its source, scope and full current locator.

Exact returned selection tokens take precedence over source-alias shorthand. A local `$name@local` reference also selects the retained local record when completion displays its unqualified name. Thus a source namespace named `local` cannot make an accepted local token ambiguous with a source record whose returned token includes its page ID; genuinely shared local tokens remain ambiguous.

Dots inside source ids and namespaces remain part of the selector, for example `$ui-alpha@team.prod`. A trailing sentence period is excluded from the invocation.

When names conflict, automatic completion displays source-qualified choices. An accepted selection whose exact read reports target not-found produces both a user warning and model-visible `context-broker-unavailable` detail with `state: not-loaded`. A full identity token absent from the current catalog reports `catalog-unavailable`; it does not invent a Notion lookup result or metadata. The unavailable entry is never a loaded receipt. Repeated context assembly in the same submission neither repeats its read nor appends the same missing explanation; a later user submission may retry.

Unknown bare `$name`, simple `$name@namespace`, amounts, paths such as `$bunfs/root/chunks/cli-nxfh2cp0.js`, escaped text and Markdown examples remain ordinary text. Original material and images still proceed once beside an unavailable selection. In Pi, ambiguity and selected-record permission, network, source, catalog or integrity failures withhold the unconfirmed instructions and produce a warning while the user request continues. No alternative source is chosen silently.

### Pi session short references

Pi publishes opaque references from the current session branch for Notion records. They are locators, not credentials or filesystem paths.

Git and mixed Skills expose one complete current file directory. The CLI/SDK owns each file's explicit native, resource or source descriptor; editing a Notion reading projection does not silently change Git/resource authority. The main document is authoritative in Notion. Broker consumes exact bytes and File bindings without adoption or a second ownership model. Notion page history and Git history remain external to this consumption protocol.

| Prefix | Binding | Available through |
| --- | --- | --- |
| `sr:C` | An authorized catalog candidate; no selected snapshot | `notion_list` and View metadata |
| `sr:S` | A selected main with exact scope, record, snapshot, version, File and body hash | `notion_use` and a complete native main read |
| `sr:R` | One resource bound to an `sr:S` owner, path, File, bytes and hash | The prepared directory or native read's `skill-directory` footer |

### Exact Skill references

The shared protocol is `skill://<stable-skill-id>[/<path>][?library=<library-root-uuid>][&snapshot=<snapshot-id>]`.
The CLI, SDK and Broker use the same `ntn-skills/ref` implementation and require `SKILL_REF_VERSION = 2`.
Copy returned references for consumption. `sr:C`, `sr:S` and `sr:R` are branch-local handles;
canonical `skill://` references carry the portable identity.

| Reference | Meaning |
| --- | --- |
| `skill://architect` | The stable Skill ID `architect` in an explicitly bound Library context. Reading chooses its selected entrypoint. |
| `skill://architect/references/review.md` | One exact path within that Skill, using the containing selected file's Library or the Library bound at the entry boundary. |
| `skill://architect?library=44444444-4444-4444-8444-444444444444` | The complete current identity `{ libraryId: "44444444-4444-4444-8444-444444444444", skillId: "architect" }`. |
| `skill://architect/references/review.md?library=55555555-5555-4555-8555-555555555555` | An explicit target in another configured Library, with that target's own authorization and selected snapshot. |
| `skill://architect?library=44444444-4444-4444-8444-444444444444&snapshot=s_<64-hex-digits>` | That Skill's entrypoint from the specified immutable manifest. |

`library` is the canonical UUID of the Library root page. Its Skills, Files, Records and Sources databases are direct children. Source aliases, display names and table IDs do not select a Library.
Omitting it requires authority: the actual containing selected file, or one Library explicitly bound by the command/source entry.
An unscoped reference fails; finding only one similarly named Skill does not supply a scope.
Each current record's `id` is its full root URI; `ref` includes its explicit main path.
The `shared_skill` locator tag remains a Notion adapter type, separate from URI identity.

The URI selector is the stable Skill ID, never a name, alias or physical page fallback.
New IDs use lowercase ASCII letters, digits, `.`, `_` and `-`; renaming a Skill does not change its ID.
Authors preserve path case and use percent encoding for spaces and Unicode path segments.
The parser rejects duplicate or unknown query parameters, encoded separators, escaping paths and fragments.
A pathless URI selects a Skill; it does not hardcode `SKILL.md` when the selected manifest declares another entrypoint.

Fixed references resolve only within the target's selected manifest. A missing path or missing historical bytes
never falls back to the current version. Native File IDs remain internal binding evidence; frozen Source files
can have no projected Notion File row. Public `file_id` parameters and the old `shared_skill:…` prefix are rejected.
Migrating an old File-ID reference requires checking its exact old manifest before emitting the corresponding path URI;
removing the parameter without that check can silently select a different file.

Use relative paths for documents inside one Skill. For cross-Skill links, prefer a stable URI unless the containing
file retains a verified original Source path and revision. Cache layout never authorizes a sibling relationship.
`read({ path: "skill://architect/references/review.md", from: FIXED_CONTAINING_FILE_REF })` binds an omitted Library
from the containing file. The same owner retains that file's pin; another owner retains its own session pin.
Explicit cross-Library references require a separately authorized configured source.
Members and Requires remain same-Library relationships: Requires is explicit; import may infer omitted Members
only from exact, active, unambiguous links. Uncertain links are skipped, an explicit empty list is kept, and later
manual relationship edits are not replaced. A reference neither activates Requires nor edits either relationship.

`notion_use({ref:REF})` accepts a returned `sr:C`, `sr:S` or canonical main-entry `skill://` reference; `ref` may also be an array of roots needed together. It loads the roots and complete Requires closure to apply their instructions. To introduce, summarize or inspect a Skill, use native `read({path:REF})`; inspection does not activate Requires. Resources use their supplied exact refs. The deferred `notion_ctl({refs:[REF]})` exports canonical proofs for fixed `sr:S`/`sr:R` bindings; an unfixed `sr:C` cannot provide that proof.

For a relative link, `read({path:RELATIVE_PATH, from:FIXED_CONTAINING_FILE_REF})`
accepts a selected `sr:S`, `sr:R` or fixed canonical File ref. Use the actual file
containing the link. Cross-Skill resolution requires its current Source contribution
map, preserves the target's own session pin, and remains inspection. An unfixed
candidate, a resource batch or `refresh:true` cannot supply this base. See
[relative file reads](fixed-resource-batches.md#relative-paths-from-a-selected-file).

Pi's normal use result contains selected root references, complete bodies and compact resource/relation directories. Full hashes, graph locks, canonical identities and materialization proofs stay in tool details and explicit proof export. The deterministic compiler preserves author text byte for byte; its versioned receipt binds source and rendered hashes to actual content spans. Repeated reads and explicit replacement derive fresh provider-only receipts without editing session history. OMP retains its existing result shape. The [presentation and proof contract](skill-consumption-runtime.md#presentation-and-proof) defines the current receipt and complete-content boundaries; public consumption uses list/read/use.

`notion_list` keeps complete candidate names, descriptions, source, availability and pagination while moving repeated `id/scope` fields to host details. Copy `next_cursor` to continue the same query; partial coverage or a failed source is not an empty directory. Current Notion selections inject one fixed reference, a usable resource directory and the full body; common instructions appear once in host guidance. Restored selections use a fixed canonical reference without claiming that a local directory is registered after restart. A complete native main read keeps its exact body prefix and shares the compact directory schema; its full directory remains in `contextBrokerRead.directory`. Source content and Notion management data remain complete. See the [presentation and proof contract](skill-consumption-runtime.md#presentation-and-proof).

`notion_ctl` is registered as deferred and inactive by default. Pi's optional `tool_search` can discover it when management or proof export is needed; a host with discovery disabled must explicitly enable the tool. `notion_ctl({cli_source:"SOURCE_ID"})` requests one enabled Notion source's host-local CLI invocation metadata, requires active `bash`, and cannot be combined with `refs`. Its response is `{kind:"host_cli_scope", sourceId, command, database?, executed:false}`. It resolves the paired bundled executable without assuming a global CLI installation, accessing the network or running a command. A source-level command override is rejected. Unknown and disabled sources fail. The response grants no execution permission and proves no connectivity. Graph and `refs` exports remain portable and contain no machine paths.

OMP retains `skill_search`, `skill_prepare({roots,purpose})` and `skill_graph` for its existing host protocol. These are separate host callers. Pi does not register them as a second tool set. Historical tool names and author bodies remain in stored transcripts; retired machine receipts require verified one-time cutover, not a compatibility reader.

Bindings persist in branch entries before they are advertised and replay on resume. A reference absent from the current branch fails explicitly. Each use still checks the current authorized source, full owner identity and fixed snapshot. Unknown, malformed, wrong-scope or mismatched-owner references cannot fall back to filesystem reads or current content. Allocating a reference does not read or activate its body; `sr:S` and `sr:R` also do not prove delivery.

### Pi read titles

Collapsed Notion main reads use Pi's native Skill title style:
`[skill@notion] repo-docs-governance (ctrl+o to expand)`. Supporting files show
`[file@notion] repo-docs-governance / references/guide.md`; a batch shows its
first path and the number of additional files. The expand hint follows Pi's
configured keybinding. Expanding shows the original read references and native
result. Local Skills keep Pi's `[skill]` title, and native errors, image notices,
line ranges and tool backgrounds retain their usual behavior.

`@notion` identifies the Notion catalog that supplied the Skill, including files
whose bytes come from Git or another resource. Known duplicate names include a
source qualifier. Titles use metadata from the existing preparation or resource
read and add no lookup or content request. Display metadata is saved in the tool
result so replay keeps the name and resolved paths from that read. An older or
unrecognized result without valid display metadata uses the native title.
Names do not change the tool arguments, exact references, authorization,
selection or delivery receipts.

### Pi list and use results

Pi renders `notion_list` as `[list@notion]` with the query, result count and a compact candidate preview. Pagination distinguishes the current page from the total matching directory. Partial coverage, source failures, stale or offline observations remain visible when collapsed. An empty result is described as no matches only when the saved response proves fresh online, exhaustive metadata coverage without source failures. Remote content search remains non-exhaustive and retains its match snippets and notices when expanded.

`notion_use` shows `[skill@notion]`, the selected root name, additional roots and the number of distinct loaded Requires. `loaded` means this call prepared the instructions; it does not mean the workflow ran or the provider accepted a later request. An explicitly refreshed successful call is labeled `reloaded`, without claiming that its version changed. Expanding shows the decoded Markdown bodies and the resource and relation directories. Directory entries do not claim that supporting files have been read.

Both tools use Pi's theme, native tool shell and configured expand key. Loading, cancellation and error summaries remain visible; expanded errors retain the original diagnostics. Renderers derive their display from the recorded result, perform no lookup and do not modify tool content, references, selection or delivery receipts. Session replay therefore retains the recorded names and contents. Unknown result formats fall back to their original text. The existing native `read` rendering remains unchanged.

### Host discovery and selected activation

Broker owns Notion usage guidance at runtime. Do not duplicate it in global `AGENTS.md` or `CLAUDE.md`; those files should contain cross-agent preferences and policies. The normal Pi guidance is a short routing and authority contract. Tool schemas own pagination, refresh parameters and detailed arguments; selected content owns its workflow. Missing native capabilities add only the corresponding scoped CLI fallback. No enabled Notion source means no Notion guidance, catalog or tools.

Pi builds `<ntn-skills-guidance>` from its public active-tool list before provider dispatch. Daily consumption uses `notion_list`, native `read` and `notion_use`; local Skills retain native discovery and reading. Native reads accept exact advertised `sr:C`, `sr:S`, `sr:R` and canonical `skill://` references. Complete native discovery and reading do not receive redundant CLI argv or shell templates. Missing operations use the selected source's CLI fallback only when `bash` is active; guidance enables no tools. Management uses the deferred `notion_ctl` route described above. Ordinary follow-up questions reuse complete content; explicitly requested read/use operations still execute through an available, authorized route. Introduction or inspection treats instructions as source content without adopting their workflow or prerequisites. `notion_use` stays a direct model tool: an inner Code mode result cannot prove complete delivery to the model.

OMP and hosts without a public active-tool API retain the existing CLI guidance. Its argv comes from the same resolver as host commands, retaining each enabled source's ID and optional database. The scoped `list-args`, `read-args`, `files-args` and `resource-read-args` arrays provide fallback syntax. Keep JSON output to check CLI `ok`/`error` and snapshot identity, and use subcommand help for syntax failures. Neither guidance path itself discovers content, executes commands or activates a Skill.

Session `sr:` handles belong to Broker and are not accepted by the standalone CLI. CLI fallback uses a returned canonical reference or selected snapshot/path. When only a session handle is available, the source's CLI `list` can recover the canonical candidate by exact record identity; do not guess its identity from a name or append a path to an `sr:` handle. Prefer copying the canonical resource ref returned by the system.

The host observes literal `ctl library skill`, `ctl library import` and current `ctl library source` calls to the paired bundled CLI. Native Skill actions are `create`, `update`, `register` and `remove`; their accepted completion statuses are respectively `created`, `applied`, `registered` and `removed`. Each matches the command action, exact stable Skill or physical page, current library/database/data-source binding, automatic operation and input fingerprint. Register also proves its unique file paths; remove proves complete cleanup coordinates and `cleanup_verified:true`. Native commands own their operation continuation and do not accept import's `--operation`, `--resume` or `--supersede` flags. Dry runs and native `unchanged`, `not_found` or `already_trashed` outcomes do not prove a new write.

Source actions are `apply`, `refresh`, `enable`, `disable`, `remove`, `takeover` and `restore-follow`. Results must match the observed command, operation and exact library/database/data-source binding. Import matches the stable Skill and a valid physical page within the exact library. Rebuilding a deleted Skill can change that page ID; the result only schedules fresh discovery and never supplies replacement content. Source declarations require complete child results: each child is ready, or explicitly removed with zero files after upstream deletion. This includes deleting every member. File transfers still require ready children and also match the Source path, stable File and target Skill. Enable/disable results must match the requested Boolean and exact metadata target bindings. Remove requires `action: remove`, `state: removed` and `status: removed`; a ready child acknowledgement cannot prove Source retirement. The Source page is never treated as a Skill page.

A successful `applied` or `removed` result marks only the corresponding configured sources for fresh discovery. Ordinary `unchanged` does not. An explicit same-operation `--resume`, or `--supersede OLD --operation NEW`, may refresh visibility even when the new result is unchanged. Supersede requires distinct old/new identities and is incompatible with resume or a true dry run. Current database IDs, HTTP(S) Notion URLs and exact configured aliases select the same scope. Equivalent flag syntax, distinct repeated import `--native PATH` values and exact file-transfer arguments are accepted. Takeover defaults to resource; `--as native` explicitly selects an editable body. Duplicate singleton flags, repeated native paths, invalid action-specific flags, true dry runs and compound shell commands are rejected.

A failed write with a verified matching current operation can also invalidate discovery because some work may already be applied. Import requires its Skill context; Source requires the finite parent Source intent and input fingerprint, so a child operation cannot stand in for the parent. Before a supersede handoff, an error may still identify the explicitly named predecessor. That permits only a conservative reread; successful completion must identify the new operation. Errors remain errors. A recognized host truncation footer causes one conservative refresh only when the exact entry identifies the source; it does not prove success or trigger an artifact or declaration-file read. Local preflight failures without operation context, unknown output, multiple JSON results and JSON text containing a truncation marker do not become completed writes.

Automatic refresh preserves source offline policy, accepted drafts and already selected conversation content. A verified write during acquisition fences the older catalog and paired View before host publication. Writes outside the observed literal call use normal TTL or explicit `notion_list` metadata refresh when discovery must be verified. The observer never guesses shell expansions, follows arbitrary wrappers or injects returned content. Retired create/apply/sync receipt shapes, separate operation routes and OMP artifact-following remain unsupported.

Successful CLI reads return top-level `content` (body), pinned `ref` (the relative `read --from` base) and `snapshot_id` (a `files` target); `record` contains metadata. Use file refs/paths returned by the inventory. An inspection or summary describes the workflow without running its setup, repository checks or execution steps.

Pi replaces owned historical guidance only in the provider projection when the available tools change; it does not rewrite the original JSONL. Repeat, fork, persisted continuation, compaction and rewind receive one current owned guidance block. Its public `context_with_system` handler rechecks the active-tool list after conversation context handlers have run, preserving the leading system message. User/assistant/tool examples and marker-only summaries remain ordinary content and cannot suppress owned guidance. OMP retains the existing effective-context deduplication and restoration path.

A complete Skill body supplied by the host/Broker or returned by a successful read can be used directly. Introductions and summaries do not require another entry read, a cache-directory listing, package-manifest inspection or agent interface metadata. Read a supporting resource when the current task needs its contents. For local Skills, resolve a relative file from the actual containing document's directory. For Pi Notion reads, pass that document's fixed ref as `from`; CLI reads use the same ref with `--from`. Cross-Skill Source links use identity mapping, not sibling cache paths. Pi and OMP retain their available tools; a catalog description does not count as a loaded body.

Pi and OMP selected Skill payloads include an escaped `skill-directory` and task-scoped resource guidance beside the complete body. Notion records also include the selected pinned `skill-ref` and `snapshot-id`. In Pi, native reference reads remain usable when `hash` or `basename` hides the local directory; use the advertised fixed reference and the available preparation directory for resources. Hosts using CLI fallback keep the selected Library with `files EXACT_REF --library ROOT_UUID`; read a returned canonical file ref with `read EXACT_FILE_REF --library ROOT_UUID`. The loaded-body statement explicitly preserves the user's task boundaries: loading a Skill does not authorize its workflow, environment probes or prerequisite actions. Inspection describes those instructions as content.

Ordinary local Skills keep their original paths and Pi’s native reading. Filesystem Sources rescan identity and read the selected original file; Broker creates no process snapshot or metadata stub. Notion Default entries come only from complete V. Non-Default records remain explicit candidates, and Prompts remain explicit task inputs.

Pi uses one native registry for Default Skill and Router entries. `/skill:` expansion reads the real core Store main; Broker verifies the expanded body against the fixed graph, recognizes that root as already delivered, and supplies the remaining Requires once. Arguments and images remain part of the original input. Repeated selection can reuse complete owned delivery evidence in the effective context. Markers or user-authored XML do not establish delivery.

SDK 4 returns Consume 2 graphs and Resource Read 2 results. Broker checks scope, owner, snapshot, file binding, and complete bytes before using the returned `local.directory` and `local.entry_path`. Scalar and batch resource reads refer to that same immutable tree. Binary resources remain bytes. Unknown paths, interrupted preparation, or mismatched hashes cannot become ready. Complete installed fixed files remain readable without service IPC. Missing bytes require an authorized acquisition; remote historical snapshots are not promised.

`manifest_complete`, `local_files_ready`, and `materialized_paths` describe preparation, separately from `loaded`. A complete native resource result has a `contextBrokerResource` identity and hash; it is not a main-instruction activation receipt. Native commands, `$`, and `notion_use` still require the full selected Requires closure. Members remain candidates until independently selected.

Pi’s preparation widget and transcript row report loading, ready, loaded, read, or unavailable. Ready means acquired bytes. Loaded requires actual provider acceptance and complete delivery proof. Display rows contain no model content and do not enter compaction. Stop removes a pending display without converting cancellation to failure. The native composer and follow-up queue remain available while context work waits.

A new session instance reserves and commits valid historical root and Requires artifacts even when their complete body proof survives in the transcript. Valid proof avoids duplicate instructions; it is not a permanent file pin. Missing fixed artifacts withhold the affected closure and report a bounded warning without replacing its versions. Session switch, branch changes, cancellation, and late completion retain their ownership guards.

`/context-broker refresh` explicitly synchronizes the selected service Library and refreshes local discovery. It does not re-execute extension code or change already accepted snapshots. A controlled `/reload` adopts updated extension code at an idle boundary and preserves the in-memory session. A disk transcript conversion requires reopening that session.

Verification uses [broker verification](https://github.com/yoyooyooo/pi-context-broker/blob/next/.agents/skills/verify-context-broker/SKILL.md), [Notion integration](https://github.com/yoyooyooo/pi-context-broker/blob/next/.agents/skills/verify-notion-skills-integration/SKILL.md), and the paired CLI domain Skills. `bun run check:broker` checks source. The integration routes separately check installed SDK/service, actual Pi/provider, native PTY, and live daily use. AH-1370 owns current acceptance; historical Issue results do not establish a current pass. OMP/Tern acceptance remains deferred.

### Environment variables

| Variable | Effect |
| --- | --- |
| `CONTEXT_BROKER_CONFIG` | Use one explicit config file |
| `CONTEXT_BROKER_ROOTS` | Replace `skillRoots` with a path-list |
| `CONTEXT_BROKER_EXTRA_ROOTS` | Append skill roots |
| `CONTEXT_BROKER_DISCOVERY_CATALOGS` | Replace `discoveryCatalogs` with a path-list |
| `CONTEXT_BROKER_EXTRA_DISCOVERY_CATALOGS` | Append discovery catalogs |
| `CONTEXT_BROKER_REQUIRE_ENABLED=0` | Allow all discovered skills for rule matching |
| `CONTEXT_BROKER_REQUIRE_ENABLED=1` | Require `autoload.enabled: true` |
| `CONTEXT_BROKER_LOG_FILE` | Write JSONL decisions and injections |
| `CONTEXT_BROKER_HOST=pi\|omp` | Select fallback default paths for configuration and detached completion; keep the running host's adapter |

Path-list separators follow the platform delimiter: `:` on macOS/Linux, `;` on Windows.

## Rule files

Rule files live under `context-broker/rules/*.yml` by default. Each file describes one trigger profile.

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

A generated file can declare multiple profiles through a top-level `rules` array. This is useful when one scene configuration projects keyword rules for several Router indexes:

```yaml
version: 1
rules:
  - id: scene-coding
    inject:
      - router:scene-coding
    match:
      - contains:
          - coding context
  - id: scene-research
    inject:
      - router:scene-research
    match:
      - contains:
          - deep research
```

The legacy single-profile file remains supported. When a non-empty top-level `rules` array is present, its valid entries are used.

Set `ruleRoots` if you want a different rule directory.

## Discovery catalogs

Catalogs are standalone YAML or JSON files. YAML is easier to review and is the recommended format.

A member can reference a discovered skill by name:

```yaml
members:
  include:
    - docs
    - chat
```

A member can also point to a file relative to the catalog:

```yaml
members:
  - type: local
    path: ./members/docs/SKILL.md
```

When the file is a `SKILL.md`, Context Broker can read `name` and `description` from frontmatter. Set them manually only when you want to override that metadata.

Remote members use one explicit identity shape, without a filesystem path:

```yaml
members:
  - type: remote
    source: { namespace: production }
    id: skill://review?library=44444444-4444-4444-8444-444444444444
    locator:
      type: shared_skill
      library_id: 44444444-4444-4444-8444-444444444444
      skill_id: review
      page_id: 11111111-1111-4111-8111-111111111111
      database_id: 22222222-2222-4222-8222-222222222222
      data_source_id: 33333333-3333-4333-8333-333333333333
    ref: skill://review/SKILL.md?library=44444444-4444-4444-8444-444444444444
```

`source.namespace` selects the enabled configured source's `namespace` (or its `id` when no namespace is configured). It never selects by label or credential scope. Resolution uses the current credential-scoped source directory and verifies the full locator, kind and canonical ref; optional `&snapshot=s_<sha256>` pins the member read. Catalog scope and cached path fields are rejected. Missing, offline or ambiguous members remain in the index with an explicit unavailable code and doctor diagnostic; local members remain usable. Index generation reads metadata only, and agents read the selected member's ref on demand.

Remote declarations require a complete root URI identity and the current `shared_skill` locator. `notion_page` and `notion_subscription` declarations fail explicitly, even if their page UUID matches a current record. Update the authored catalog from the current source's returned ID, locator and canonical ref. Names, physical-page coincidence and old pins cannot authorize an implicit identity conversion. Disabled records, source failures, ambiguous owners and physical-location mismatches remain explicit failures; validation reads metadata only.

Local Router declarations also remain discoverable when their entry is absent (`ENOENT`/`ENOTDIR`) or exceeds the discovery scan limit (`LOCAL_ENTRY_TOO_LARGE`). Retain their declared name, path, ref and id, an explicit unavailable reason and, for oversized entries, byte count and maximum bytes. These declarations still count as Routers; discovery does not read their unavailable entry bodies.

To reference an existing remote Router directly, use the same remote identity fields as a catalog record with `kind: router` and its `ROUTER.md` ref. No `members`, local name override or duplicate Router page is needed; normal source activation retrieves that Router's own entry. A scene already handed off to a remote Router should suppress its generated local Router and duplicate rule.

See [`discovery-catalog.example.yaml`](../examples/discovery-catalog.example.yaml) for a fuller example.

## Injected payloads

Skill injection:

```xml
<context-broker-record kind="skill" name="design-review" path="~/context/skills/design-review/SKILL.md">
<body>
Review the design for ownership, boundaries, failure modes, and migration cost.
</body>
</context-broker-record>
```

Router injection:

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

## Commands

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

Use subcommands, not colon-style command names. Pi uses colon suffixes for command conflict disambiguation.

`/context-broker find <query>` lists every matching record with its selector, kind, source and full path, including records that share one selector. It does not inject a record.

`/context-broker sources` reports current source state, fixed identities, freshness, and safe error codes. Service preparation is inspected with the paired CLI’s `service status`. Neither prepared files nor a ready status proves that instructions reached the conversation.

`connect` previews one explicitly selected config file and returns the exact apply command. Saving a source requires that unchanged preview digest; repeat configuration is a no-op and conflicting sources fail. Restart Pi with that config to observe connection readiness. No credentials or global config are selected implicitly. The deferred `notion_ctl` tool supports `working_set:show|budget|release`; see [Session controls and first connection](skill-consumption-runtime.md#当前工作集预算与显式释放).

## Security and privacy

This package runs inside the host agent process and has the same local permissions. Install it only from sources you trust.

Context Broker sends selected context to the model by design:

- A matched `skill` sends the full `SKILL.md` body to the model and stores it in local session history.
- A matched `router` sends member names, descriptions, policies, and member paths, but not member bodies.
- Session JSONL files store injected content.
- `CONTEXT_BROKER_LOG_FILE` records matched queries and record names. It omits paths unless `logPaths: true` is set.
- `pathMode: home-relative` avoids full home-directory paths when possible.
- `pathMode: hash` gives stronger path redaction.

Use trusted roots, catalogs and Notion databases. A Skill is prompt content and can instruct the model. Notion authentication stays in the CLI's existing credential store/environment; metadata and selected bodies/resources are cached locally, and selected content is sent to the configured provider.

## Session deduplication

The broker checks the active branch's effective context before injecting a record. Submitting the same record again produces an `already loaded` notice and does not append another copy. The existing body still travels with the conversation context.

A fork retaining the body still skips it. A rewind or compaction removing the body permits reinjection. XML examples in ordinary user, assistant or tool messages are not loading evidence.

## Completion CLI

The npm package exposes `context-broker-complete`. It reads one version 1 JSON request on stdin and writes one JSON response on stdout. It reads packaged Skills, configured sources, legacy roots and catalogs using `cwd`; it does not inherit Skills from the host system prompt. Notion completion queries metadata with the configured discovery policy and the CLI's existing authentication. Skill bodies are never returned. Source failures preserve available candidates and appear in an optional `failures` array; Tern displays these warnings before opening the available candidates. Invalid requests/configuration still fail with a nonzero exit and diagnostics on stderr.

```json
{"version":1,"text":"Use$des","cursor":7,"cwd":"/workspace/example"}
```

`config` is an optional explicit broker config path. All offsets are UTF-16 code units, including the original text length carried by `edit.len`:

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

This response assumes the Skill exists at the example path in a configured root. The response carries the complete exact identity token while retaining the readable label. `edit: null` means no `$` prefix ends at the cursor. A cursor inside an emoji surrogate pair is rejected. Candidate aliases, fuzzy ordering and Router precedence are shared with the broker; consumers must check the draft is unchanged before applying an edit.


