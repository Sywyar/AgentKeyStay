<p align="center"><img src="src/web/assets/mark.svg" width="88" alt=""></p>

<h1 align="center">AgentKeyStay</h1>

<p align="center"><b>Agents commit. The key stays.</b></p>

<p align="center">Verified Git commits and tags from your coding agents, while the signing key stays in your own Cloudflare account.</p>

<p align="center">English · <a href="README.zh-CN.md">简体中文</a></p>

<p align="center"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/approval-en-dark.webp">
  <img src="docs/images/approval-en-light.webp" alt="An agent runs git commit and shows a pairing code. You see the same code on the approval page, together with the computer, the repository and the branch, and approve with a passkey. The commit is Verified.">
</picture></p>

Agents run `git commit` as usual. Routine work goes through without interrupting you, risky actions wait for your fingerprint, and every commit appears on GitHub as **Verified** under your name.

- **Agents never get a key.** They send a commit and get a signature back. Nobody can export the Git key, not even you.
- **You decide what is automatic.** Approve the rest on a web page, with Windows Hello, Touch ID, Face ID, your phone or a security key.
- **It works wherever the agent runs,** on your computer or in a cloud sandbox.
- **Work can change hands.** An agent leaves its progress for the next one, even in another tool or on another computer.
- **You host it.** One small service in your own account, designed to fit Cloudflare's free plan. The authors of this project never see your data.

## Get started

You need a Cloudflare account, a GitHub account, a device that supports passkeys, and Node.js 24 or later.

```bash
npx agentkeystay setup                                              # once: deploy your own service
npx agentkeystay pair --global --server https://keys.example.com    # once per computer
npx skills add Sywyar/AgentKeyStay -g                               # optional: a skill for agents
```

Then work with your agents as usual. Your `AGENTS.md`, your `CLAUDE.md` and the other files in your repositories stay as they are. [Getting started](docs/getting-started.md) walks through the setup.

## When you are asked

| Situation | Default |
| --- | --- |
| A computer you have paired, working on an ordinary branch or using a handoff | Automatic, recorded in the log |
| The default branch, or a temporary cloud environment | Once per task, then any number of commits |
| Version tags, Android packages, workflow changes, the first commit of an empty repository | Every time |

You can set each of these to automatic, ask or never, for all repositories or for some of them. Access is limited to the repositories you approved, lasts one hour by default and can be revoked at any time. If you are away, your browser can notify you that a request is waiting.

## Why not just give the agent a key?

An agent that can read your signing key can also copy it, and you would not notice.

| Approach | What is missing |
| --- | --- |
| Key file on disk | Every program running as you can read and copy it |
| Hardware key or password manager | Does not reach an agent in a cloud sandbox, and the signing request does not say which repository or branch it is for |
| Not signing agent commits | No Verified badge, and branches that require signed commits reject them |

## What it does not do

- **It does not review code.** A signature shows that you allowed the task, not that the change is good.
- **It does not lock a branch.** GitHub controls what can be pushed, so protect important branches there as well.
- **It cannot protect you from someone who controls your Cloudflare account.** Do not give agents permission to deploy to it.

The [security model](docs/security.md) explains what is protected and how.

## What it supports

| Area | Supported |
| --- | --- |
| Repositories | GitHub repositories owned by your personal account, one person per deployment |
| Signatures | SSH signatures with an Ed25519 key, for commits and annotated tags |
| Handoffs | Encrypted, with their earlier versions, for each repository and each task |
| Android | Packages of your apps, built by GitHub Actions and signed with your own RSA key for each app, for Android 9 and later |
| Browsers | Current Chrome, Edge, Firefox and Safari |

## Learn more

[Getting started](docs/getting-started.md) · [Usage](docs/usage.md) · [Security model](docs/security.md) · [Architecture](docs/architecture.md) · [Changelog](CHANGELOG.md)

Issues and pull requests are welcome in English or Chinese, see [CONTRIBUTING.md](CONTRIBUTING.md). Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

[Apache License 2.0](LICENSE). Copyright 2026 Sywyar. AgentKeyStay is an independent project, not affiliated with or endorsed by GitHub or Cloudflare.
