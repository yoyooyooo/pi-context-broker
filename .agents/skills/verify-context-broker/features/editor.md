# 当前候选与编辑器边界

目录候选使用当前来源 namespace 和明确身份。接受候选后必须绑定同一 Source、scope、logical ID、物理 locator 与精确引用；不能按相同名称替换，也不能把旧 repo/upstream namespace 隐式映射成当前来源。

源码回归复用 pi-dollar-editor、naming-contract、accepted-selections、session-short-ref、pi-local-catalog 和 host-prepare。核对 Unicode/百分号名称、来源消歧、未知字面文本透传、false-enabled 隐藏、取消后的新 epoch 和资源 handle 的精确 owner。完整 check 仍是 `bun run check:broker`。

## 实际 Pi 与原生终端

实际 Pi 的 SDK/工具/serializer 验证使用 `scripts/notion-sdk-pi.mjs`；日用安装见 [日用地图](../../verify-notion-skills-integration/features/daily-installation-ui.md)。原生终端复用 `scripts/pi-dollar-pty.mjs`，观察实际 Editor、native `/skill:` 补全、完整 provider 正文、Esc、高亮身份及 queued input。服务安装完成后发送下一次独立输入，再明确打开菜单验证接纳。该结果不声称空闲菜单自动刷新，也不推断未执行的焦点、删除或撤销行为。

## 当前验证边界

OMP/Tern 新适配延期；旧 adapter、独立 completion CLI、Tern surface probes 及其专属测试已退役。当前菜单与编辑器证据来自实际 Pi，不存在另一条可执行的宿主验证路线。

权限或 acquisition 失败不得变成已接受正文。界面可见、候选接受、正文发送和模型完成是不同结论，分别记录。
