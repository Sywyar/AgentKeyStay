<p align="center"><img src="src/web/assets/mark.svg" width="88" alt=""></p>

<h1 align="center">AgentKeyStay</h1>

<p align="center"><b>Agent 提交代码，密钥留在原处。</b></p>

<p align="center">编程 Agent 的提交和标签都能显示 Verified，签名密钥始终留在你自己的 Cloudflare 账号里。</p>

<p align="center"><a href="README.md">English</a> · 简体中文</p>

<p align="center"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/approval-zh-dark.webp">
  <img src="docs/images/approval-zh-light.webp" alt="Agent 运行 git commit，终端显示配对码。审批页上有同样的配对码，以及电脑、仓库和分支，你用 passkey 同意。提交显示 Verified。">
</picture></p>

Agent 照常运行 `git commit`。日常工作自动放行，不打断你；有风险的操作等你按指纹；每个提交都以你的名义在 GitHub 上显示 **Verified**。

- **Agent 拿不到密钥。** 它送来提交，拿走签名。任何人都无法导出 Git 密钥，包括你自己。
- **哪些自动，由你决定。** 其余的在网页上同意，用 Windows Hello、Touch ID、Face ID、手机或安全密钥都可以。
- **Agent 在哪里都能用。** 本机可以，云端沙箱也可以。
- **工作可以交接。** 一个 Agent 留下进度，下一个接着做，换了工具或电脑也可以。
- **由你自己部署。** 只是你账号里的一个小服务，按 Cloudflare 免费版的限额设计。项目作者接触不到你的数据。

## 开始使用

需要一个 Cloudflare 账号、一个 GitHub 账号、一台支持 passkey 的设备，以及 Node.js 24 或更新版本。

```bash
npx agentkeystay setup                                              # 只做一次：部署你自己的服务
npx agentkeystay pair --global --server https://keys.example.com    # 每台电脑一次
npx skills add Sywyar/AgentKeyStay -g                               # 可选：给 Agent 的 skill
```

之后照常和 Agent 一起工作就行。你的 `AGENTS.md`、`CLAUDE.md` 和仓库里的其他文件都不会被改动。完整步骤见[部署指南](docs/zh-CN/getting-started.md)。

## 什么时候需要你同意

| 场景 | 默认规则 |
| --- | --- |
| 已配对的电脑，在普通分支上工作或读写交接 | 自动放行，留下记录 |
| 默认分支，或临时云端环境 | 每个任务同意一次，之后提交次数不限 |
| 版本标签、Android 安装包、工作流变更、空仓库的首个提交 | 每次都要同意 |

每一项都可以设为自动、询问或禁止，对全部或部分仓库生效。使用权只限你同意过的仓库，默认 1 小时，可以随时撤销。人不在电脑前时，浏览器可以通知你有申请在等待。

## 为什么不直接把密钥给 Agent？

Agent 只要能读到签名密钥，就能复制一份，而你不会察觉。

| 做法 | 缺口 |
| --- | --- |
| 密钥文件放在硬盘上 | 以你的身份运行的任何程序都能读取和复制 |
| 硬件密钥或密码管理器 | 云端沙箱里的 Agent 用不到，签名请求里也看不出是哪个仓库、哪条分支 |
| Agent 的提交不签名 | 没有 Verified 标记，要求签名的分支会拒绝这些提交 |

## 它不负责什么

- **不审查代码。** 签名只说明任务经过你允许，不代表改动没有问题。
- **不能锁住分支。** 能否推送由 GitHub 决定，重要分支请同时在 GitHub 上开启保护。
- **防不住控制了你 Cloudflare 账号的人。** 不要给 Agent 部署权限。

能保护什么、怎么保护，见[安全模型](docs/zh-CN/security.md)。

## 支持范围

| 项目 | 支持 |
| --- | --- |
| 仓库 | 个人 GitHub 账号名下的仓库，每份部署服务一个人 |
| 签名 | Ed25519 密钥的 SSH 签名，用于提交和附注标签 |
| 交接 | 按仓库和任务分开，加密保存，并保留旧版本 |
| Android | 你的应用的安装包，由 GitHub Actions 构建，用你为每个应用提供的 RSA 密钥签名，支持 Android 9 及以上 |
| 浏览器 | 新版 Chrome、Edge、Firefox 和 Safari |

## 了解更多

[部署指南](docs/zh-CN/getting-started.md) · [使用说明](docs/zh-CN/usage.md) · [安全模型](docs/zh-CN/security.md) · [架构设计](docs/zh-CN/architecture.md) · [更新日志](CHANGELOG.md)

欢迎用中文或英文提交 Issue 和 PR，请先阅读[贡献指南](CONTRIBUTING.md)（英文）。发现安全漏洞时，请按 [SECURITY.md](SECURITY.md) 私下报告。

[Apache License 2.0](LICENSE)，Copyright 2026 Sywyar。AgentKeyStay 是独立项目，与 GitHub、Cloudflare 没有隶属关系，也未获其背书。
