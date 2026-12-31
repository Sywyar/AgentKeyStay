<p align="center"><img src="src/web/assets/mark.svg" width="88" alt=""></p>

<h1 align="center">AgentKeyStay</h1>

<p align="center"><b>Let coding agents use your signing key without ever holding it.</b></p>

<p align="center">English · <a href="README.zh-CN.md">简体中文</a></p>

AgentKeyStay signs Git commits and tags for your coding agents. The private key stays in your own Cloudflare account, and agents only get short-lived access to it. Routine work goes through without interrupting you, risky actions wait for your fingerprint, and every commit appears on GitHub as **Verified** under your name.

- **The key cannot leave.** Agents send a commit and get a signature back. Nobody can export the key, not even you.
- **You decide what is automatic.** Set rules for all repositories or for some of them, and approve the rest with Windows Hello, Touch ID, Face ID, your phone or a security key.
- **It works wherever the agent runs,** on your computer or in a cloud sandbox.
- **Git stays Git.** Agents run `git commit` as usual.
- **Work can change hands.** An agent leaves its progress for the next one, even in another tool or on another computer.
- **You host it.** One small service in your own account. The authors of this project never see your data.

## Why not just give the agent a key?

An agent that can read your signing key can also copy it, and you would not notice. The usual ways around this each leave a gap:

| Approach | What is missing |
| --- | --- |
| Key file on disk | Every program running as you can read and copy it |
| Hardware key or password manager | Protects the key, but does not reach an agent in a cloud sandbox. The signing request does not say which repository or branch it is for |
| Not signing agent commits | No Verified badge, and branches that require signed commits reject them |

## How it works

```mermaid
sequenceDiagram
    participant A as Agent
    participant S as Your AgentKeyStay
    participant Y as You
    participant G as GitHub
    A->>S: Request a repository, branch and permissions
    S->>G: Check the repository and branch
    opt Your rules ask for approval
        S-->>A: Approval link and pairing code
        A-->>Y: Shows the link and code
        Y->>S: Approve with a passkey
    end
    A->>S: Commit to sign
    S-->>A: Signature
    A->>G: Push
```

Approval is a web page, so there is no app to install. It shows what the agent wants, checked with GitHub, and a code to compare with the one in your conversation.

## When you are asked

| Situation | Default |
| --- | --- |
| A computer you have paired, working on an ordinary branch or using a handoff | Automatic, recorded in the log |
| The default branch, or a temporary cloud environment | Once per task, then any number of commits |
| Version tags, Android packages, workflow changes, the first commit of an empty repository | Every time |

You can set each of these to automatic, ask or never, for all repositories at once or for the ones you select. A short label shows what you give up when you make a sensitive one automatic. Pairing a computer and changing a rule always need your passkey.

If you are away from the computer, your browser can notify you that a request is waiting. Notifications work in Chrome, Edge, Firefox and Safari, and on iPhone and iPad after you add the page to your Home Screen.

## Get started

You need a Cloudflare account, a GitHub account and a device that supports passkeys.

```bash
npx agentkeystay setup                                              # once: deploy your own service
npx agentkeystay pair --global --server https://keys.example.com    # once per computer
npx skills add Sywyar/AgentKeyStay -g                               # optional: teach your agents handoffs and tags
```

Then work with your agents as usual. None of this changes your `AGENTS.md`, your `CLAUDE.md` or other files in your repositories. [Getting started](docs/getting-started.md) walks through the setup.

## What it protects, and what it does not

**Protected**

- An agent never receives the signing key.
- Access is limited to the repositories you approved, lasts one hour by default and can be revoked at any time.
- An agent that can open the approval page still needs your fingerprint, face or PIN to approve anything.
- Records written straight into the database are not accepted as access.

**Not covered**

- It does not review code. A signature shows that you allowed the task, not that the change is good.
- It does not lock a branch. GitHub controls what can be pushed, so protect important branches there as well.
- It cannot protect you from someone who controls your Cloudflare account. Do not give agents permission to deploy to it.

The [security model](docs/security.md) explains each of these.

## What it supports

| | |
| --- | --- |
| Signatures | SSH signatures with an Ed25519 key, for commits and annotated tags |
| Android | Packages of one app, built by GitHub Actions and signed with your RSA key, for Android 9 and later |
| Handoffs | A main one for each repository and one for each task that needs it, encrypted, with their earlier versions |
| Repositories | GitHub repositories owned by your personal account |
| Owners | One person per deployment |
| Browsers | Current Chrome, Edge, Firefox and Safari |

## Documentation

| Document | Contents |
| --- | --- |
| [Getting started](docs/getting-started.md) | Requirements, setup, updating and removal |
| [Usage](docs/usage.md) | Pairing, daily work, approvals, handoffs, Android packages, notifications, all commands, instructions for your agents, upkeep and troubleshooting |
| [Security model](docs/security.md) | What is protected, what is not, and what to do when something goes wrong |
| [Architecture](docs/architecture.md) | Components, request flow, stored data and open questions |
| [Design guide](docs/design.md) | Positioning, colours, wording and page rules |

## Contributing

Issues and pull requests are welcome in English or Chinese. Please read [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md). Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

## License

[Apache License 2.0](LICENSE). Copyright 2026 Sywyar.

AgentKeyStay is an independent project. It is not affiliated with or endorsed by GitHub or Cloudflare.
