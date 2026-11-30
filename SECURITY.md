# Security Policy

## Supported versions

Security fixes target the latest patch in the current 0.x minor series. Earlier
patches and previous minor series are not maintained security branches. Runtime
support is Node.js 24.22.3+ in 24.x and 26.13.1+ in 26.x.
Keep a maintained patch within one of these lines. Current real-host verification
uses the declared Pi 1.6.0 baseline; a package peer declaration does not prove other host versions.

## Trust boundary

`pi-context-broker` is a local Pi extension. It runs with the same filesystem permissions as the Pi process.

The paired CLI/core owns the real-file Store and the independent user consumption service. That service owns remote discovery, acquisition and authorization. Broker admits local files, manages session references and delivers selected content through Pi. Treat the installed paired package and configured content as trusted inputs. OMP/Tern runtime entries and their alternate configuration and completion paths are retired.

Configured `skillRoots`, `ruleRoots`, discovery catalogs, filesystem source roots and Notion databases are trusted inputs. Do not include untrusted repositories or user-writable shared directories unless you are comfortable sending their selected prompt content to the model. Notion metadata discovery does not preload every remote body.

## Data exposure model

- Matched skill bodies are sent to the configured model provider and persisted in the local session history.
- Router selection loads its own body and member index. Member bodies are read separately when needed.
- Paths are home-relative by default where possible. Use `pathMode: hash` for stronger path redaction.
- JSONL decision logs omit paths unless `logPaths: true` is configured.
- Notion credentials remain in the existing CLI credential store/environment; Broker configuration has no token field. Do not put secrets in command arguments.
- CLI/core stores acquired consumer files in one immutable package tree, isolated by credential scope and Library. Broker reads those real paths and keeps no second content copy. Fixed references bind the owner, snapshot, file and hash; an equal body hash does not grant another owner's identity or access.
- The user service observes Notion's Enabled, Default Context and kind fields. It installs every file in each eligible Skill or Router and its complete Requires closure before publishing the local view and managed symlinks. Notion Views are explicit query filters, not the Default authority. Non-Default selections prepare complete main bodies and acquire supporting resources when requested. Preparation alone sends no body to a model and creates no active session receipt.
- Pi admits the local view at declared session/input boundaries. Native `read` inspects a selected file; `notion_use`, native Skill commands and explicit `$` selection apply a root and its complete Requires closure. Fixed local files remain readable with the service stopped. Missing files, scope mismatches, current denials and failed integrity checks are not hidden by another reader or by substituting current content. Accepted references protect files from collection until their owning lifecycle releases them.
- Source diagnostics preserve safe error codes and exit status without raw subprocess stderr, external error messages, signed URLs or credentials. Include only sanitized diagnostics in bug reports.
- Metadata refresh may make a later selection use a new snapshot; it does not remove already injected content from session history or the provider's context.
- Builtin instructions and resources are offline files shipped with the paired package. They have no independent installation Store, central receipt or update service. Default symlink projection belongs to CLI/core; foreign targets and modified files are preserved and reported as conflicts.

See the [source configuration and activation contract](./packages/context-broker/docs/reference.md#built-in-sources) ([中文](./packages/context-broker/docs/reference.zh-CN.md#内置-sources)) for scope, freshness, coverage and restart semantics.

## Reporting vulnerabilities

Report vulnerabilities through [GitHub private vulnerability reporting](https://github.com/yoyooyooo/pi-context-broker/security/advisories/new). Include affected versions, a sanitized reproduction and the impact. Do not include private keys, API tokens, or private Skill contents in public issues.

Reports are handled on a best-effort basis, with no guaranteed response or fix
time. Impact, reproducibility and maintainer availability determine the next step.
Use [GitHub issues](https://github.com/yoyooyooo/pi-context-broker/issues) for ordinary
bugs and usage questions.
