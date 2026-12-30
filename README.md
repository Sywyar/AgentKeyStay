# AgentKeyStay

**Let coding agents use your signing key without ever holding it.**

English · [简体中文](README.zh-CN.md)

> [!IMPORTANT]
> **In development. There is nothing to install yet.** This page and the docs describe how version 1 is meant to work. Details and command names may change. See the [roadmap](#roadmap).

AgentKeyStay is a small service you host yourself. It signs Git commits and tags for your coding agents while the private key stays in your own Cloudflare account. An agent asks for permission, your rules decide whether that is automatic or needs your fingerprint, and the result appears on GitHub as **Verified** under your name.

## Why

An agent that can read your signing key can also copy it, and you would not notice. The usual ways around this each leave a gap:

| Approach | What is missing |
| --- | --- |
| Key file on disk | Every program running as you can read and copy it |
| Hardware key or password manager | Protects the key, but does not reach an agent in a cloud sandbox. The signing request does not say which repository or branch it is for |
| Not signing agent commits | No Verified badge, and branches that require signed commits reject them |

AgentKeyStay gives the agent a short-lived grant for one task instead of a key. The grant expires on its own, and the key never leaves your account.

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

Approval is a web page, so there is no app to install. Your browser asks for Windows Hello, Touch ID, Face ID, an Android screen lock or a security key.

## When you are asked

| Situation | Default |
| --- | --- |
| A computer you have paired, working on an ordinary branch | Automatic, recorded in the log |
| The default branch, or a temporary cloud environment | Once per task, then any number of commits |
| Version tags, workflow changes, the first commit of an empty repository | Every time |

Rules are set per repository. For example, you can make the default branch of a personal project automatic. Pairing a computer and changing a rule always need your passkey.

## What it protects

**It is designed so that:**

- An agent never receives the signing key, and nobody can export it from Cloudflare.
- A grant is limited to one repository, lasts one hour by default and can be revoked at any time.
- An agent that can open the approval page still needs your fingerprint, face or PIN to approve anything.
- Records written straight into the database are rejected as grants.

**It does not:**

- Review code. A signature shows that a commit was made under a grant you allowed, not that the change is good.
- Lock a branch. Approval for the default branch controls signing, and GitHub controls what is pushed. Protect important branches on GitHub as well.
- Protect you from someone who controls your Cloudflare account. Do not give agents permission to deploy to it.

The [security model](docs/security.md) covers each of these in detail.

## Getting started

You will need a Cloudflare account, a GitHub account and a device that supports passkeys. The plan is one setup command per person and one pairing command per computer:

```bash
npx agentkeystay setup   # once: deploy your own service
npx agentkeystay pair    # once per computer
```

> [!WARNING]
> The npm package has not been published. Do not run these commands yet.

After pairing, agents use `git commit` as usual. [Getting started](docs/getting-started.md) describes the full setup and [Usage](docs/usage.md) covers daily work.

## Scope of version 1

- One owner per deployment. It is not a hosted service and has no teams.
- Repositories owned by your personal GitHub account. Organization repositories come next.
- SSH signatures with an Ed25519 key. No GPG or S/MIME.
- GitHub only.

## Roadmap

- [ ] Signing core, passkey approval, pairing and rules, first commit of an empty repository
- [ ] Setup command, signing through plain `git commit`, amend and rebase
- [ ] First public release

Ideas for later, all following the same request, approve, use and record steps:

- Organization repositories
- Signing release files such as packages, installers and container images
- Short-lived SSH access to servers
- Calling an API without showing the agent its key
- Confirming risky actions such as a production deployment

General password management and passing notes between agents are out of scope.

## Documentation

| Document | Contents |
| --- | --- |
| [Getting started](docs/getting-started.md) | Requirements, setup, updating and removal |
| [Usage](docs/usage.md) | Pairing, daily work, approvals, notifications and troubleshooting |
| [Security model](docs/security.md) | What is protected, what is not, and what to do when something goes wrong |
| [Architecture](docs/architecture.md) | Components, request flow, stored data and open questions |

## Contributing

Feedback on the design is the most useful contribution right now, especially on the [security model](docs/security.md). Please read [CONTRIBUTING.md](CONTRIBUTING.md) first and follow the [Code of Conduct](CODE_OF_CONDUCT.md).

Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md), not in a public issue.

## License

Copyright 2026 Sywyar. Licensed under the [Apache License 2.0](LICENSE).

AgentKeyStay is an independent project. It is not affiliated with or endorsed by GitHub or Cloudflare.
