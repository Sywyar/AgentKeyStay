<p align="center"><img src="src/web/assets/mark.svg" width="88" alt=""></p>

<h1 align="center">AgentKeyStay</h1>

<p align="center"><b>让编程 Agent 能用你的签名密钥，但永远拿不到它。</b></p>

<p align="center"><a href="README.md">English</a> · 简体中文</p>

AgentKeyStay 替编程 Agent 签署 Git 提交和标签。私钥始终留在你自己的 Cloudflare 账号里，Agent 只能得到短期使用权。日常工作自动放行，不打断你；有风险的操作等你按指纹；每个提交都以你的名义在 GitHub 上显示 **Verified**。

- **密钥出不去。** Agent 送来提交，拿走签名。任何人都无法导出密钥，包括你自己。
- **哪些自动，由你决定。** 规则可以对全部或部分仓库设置，其余的用 Windows Hello、Touch ID、Face ID、手机或安全密钥同意。
- **Agent 在哪里都能用。** 本机可以，云端沙箱也可以。
- **Git 还是原来的 Git。** Agent 照常运行 `git commit`。
- **工作可以交接。** 一个 Agent 留下进度，下一个接着做，换了工具或电脑也可以。
- **由你自己部署。** 只是你账号里的一个小服务，项目作者接触不到你的数据。

## 为什么不直接把密钥给 Agent？

Agent 只要能读到签名密钥，就能复制一份，而你不会察觉。常见的几种做法各有缺口：

| 做法 | 缺口 |
| --- | --- |
| 密钥文件放在硬盘上 | 以你的身份运行的任何程序都能读取和复制 |
| 硬件密钥或密码管理器 | 能保护密钥，但云端沙箱里的 Agent 用不到。签名请求里也看不出是哪个仓库、哪条分支 |
| Agent 的提交不签名 | 没有 Verified 标记，要求签名的分支会拒绝这些提交 |

## 工作方式

```mermaid
sequenceDiagram
    participant A as Agent
    participant S as 你的 AgentKeyStay
    participant Y as 你
    participant G as GitHub
    A->>S: 申请仓库、分支和权限
    S->>G: 核对仓库和分支
    opt 规则要求审批
        S-->>A: 审批链接和配对码
        A-->>Y: 展示链接和配对码
        Y->>S: 用 passkey 同意
    end
    A->>S: 待签名的提交
    S-->>A: 签名
    A->>G: 推送
```

审批是一个网页，不用安装 App。页面会显示 Agent 想做什么，内容已向 GitHub 核实，还有一个配对码，供你和对话里的核对。

## 什么时候需要你同意

| 场景 | 默认规则 |
| --- | --- |
| 已配对的电脑，在普通分支上工作或读写交接 | 自动放行，留下记录 |
| 默认分支，或临时云端环境 | 每个任务同意一次，之后提交次数不限 |
| 版本标签、Android 安装包、工作流变更、空仓库的首个提交 | 每次都要同意 |

每一项都可以设为自动、询问或禁止，对全部仓库或选中的仓库一次生效。把敏感操作设为自动时，旁边会用一个短标签写明后果。配对电脑和修改规则始终需要你的 passkey。

人不在电脑前时，浏览器可以通知你有申请在等待。Chrome、Edge、Firefox 和 Safari 都支持；iPhone 和 iPad 需要先把页面添加到主屏幕。

## 开始使用

需要一个 Cloudflare 账号、一个 GitHub 账号和一台支持 passkey 的设备。

```bash
npx agentkeystay setup                                              # 只做一次：部署你自己的服务
npx agentkeystay pair --global --server https://keys.example.com    # 每台电脑一次
npx skills add Sywyar/AgentKeyStay -g                               # 可选：教 Agent 使用交接和标签
```

之后照常和 Agent 一起工作就行。这些命令都不会改动你的 `AGENTS.md`、`CLAUDE.md` 和仓库里的其他文件。完整步骤见[部署指南](docs/zh-CN/getting-started.md)。

## 能保护什么，不能保护什么

**能保护**

- Agent 始终拿不到签名密钥。
- 使用权只限你同意过的仓库，默认 1 小时，可以随时撤销。
- Agent 即使能打开审批页，没有你的指纹、人脸或 PIN 也无法批准任何申请。
- 直接写进数据库的记录不会被当作有效授权。

**不负责**

- 不审查代码。签名只说明任务经过你允许，不代表改动没有问题。
- 不能锁住分支。能否推送由 GitHub 决定，重要分支请同时在 GitHub 上开启保护。
- 防不住控制了你 Cloudflare 账号的人。不要给 Agent 部署权限。

逐条说明见[安全模型](docs/zh-CN/security.md)。

## 支持范围

| | |
| --- | --- |
| 签名 | Ed25519 密钥的 SSH 签名，用于提交和附注标签 |
| Android | 一个应用的安装包，由 GitHub Actions 构建，用你的 RSA 密钥签名，支持 Android 9 及以上 |
| 交接 | 每个仓库有一份主交接，各个任务可以另起一份，都加密保存，并保留旧版本 |
| 仓库 | 个人 GitHub 账号名下的仓库 |
| 使用者 | 每份部署服务一个人 |
| 浏览器 | 新版 Chrome、Edge、Firefox 和 Safari |

## 文档

| 文档 | 内容 |
| --- | --- |
| [部署指南](docs/zh-CN/getting-started.md) | 准备条件、部署、更新和卸载 |
| [使用说明](docs/zh-CN/usage.md) | 配对、日常使用、审批、交接、Android 安装包、通知、全部命令、给 Agent 的说明、日常维护和问题排查 |
| [安全模型](docs/zh-CN/security.md) | 能保护什么、不能保护什么，出问题时怎么办 |
| [架构设计](docs/zh-CN/architecture.md) | 组成部分、申请流程、保存的数据和待定问题 |
| [设计指南](docs/zh-CN/design.md) | 定位、配色、文案和页面规则 |

## 参与贡献

欢迎用中文或英文提交 Issue 和 PR。请先阅读[贡献指南](CONTRIBUTING.md)和[行为准则](CODE_OF_CONDUCT.md)（英文）。发现安全漏洞时，请按 [SECURITY.md](SECURITY.md) 私下报告。

## 许可证

[Apache License 2.0](LICENSE)，Copyright 2026 Sywyar。

AgentKeyStay 是独立项目，与 GitHub、Cloudflare 没有隶属关系，也未获其背书。
