# Getting started

English · [简体中文](zh-CN/getting-started.md)

You deploy AgentKeyStay once, into your own Cloudflare account. Afterwards you [pair each computer](usage.md#pair-a-computer).

## Requirements

| Item | Notes |
| --- | --- |
| Cloudflare account | The service is designed to fit the Workers Free plan |
| GitHub account | For repositories owned by your personal account |
| Two devices with passkeys | For example a computer and a phone. One works, but losing it means [recovering through Cloudflare](security.md#you-lost-every-passkey) |
| Node.js 24+ | For the commands and the Git helper |
| Git 2.34+ and OpenSSH | Git added SSH signatures in 2.34 |

Turn on two-factor authentication for both accounts first. Whoever controls your Cloudflare account controls the signing service.

## 1. Choose the address

Passkeys only work on the address where they were registered. If you change the address later, every passkey has to be registered again.

- **Free address**: `<name>.<account>.workers.dev`. No preparation needed.
- **Your own domain**: a subdomain such as `keys.example.com`, already managed by Cloudflare. Choose this if you may move the service later.

## 2. Deploy

```bash
npx agentkeystay setup
```

Run this yourself in a trusted terminal, not through an agent and not inside a repository. The command will:

1. Open Cloudflare in your browser and ask for access to your account, with only the permissions it needs. After you approve, the command goes on by itself. The access stays in memory and is not shown or saved.
2. Ask for the address and for the name and email of your commits, then show everything before it creates anything.
3. Create a D1 database and a Worker.
4. Generate an Ed25519 signing key in memory and store it in the Worker as a non-exportable key. The private key is not written to disk.
5. End its access to Cloudflare. If that fails, the access ends by itself within an hour.
6. Print the one-time setup link.

If something interrupts the command, run it again. It continues where it stopped and never replaces an existing service. To run a second service, for example for testing, add `--name`.

On a computer without a browser, such as one that you reach over SSH, open the printed link anywhere else. The last page does not open there. Paste its address into the terminal.

The command speaks English or Chinese, depending on your system. To choose, set the environment variable `AGENTKEYSTAY_LANG` to `en` or `zh`.

There is no copy of the private key. If the Worker is deleted, the key is gone and you [create a new one](security.md#replacing-the-signing-key).

## 3. Register your passkeys

Open the setup link and register your first device. The link works once and expires after an hour, so a stranger who finds the address cannot claim your service.

From then on, the overview lists the remaining steps, up to your first signed commit. After a step in another tab or in a terminal, come back to the page to see the next one.

It is a good idea to [add a second device](usage.md#use-several-devices), such as your phone. If you lose one, the other still lets you in.

If the page says that the browser is not supported, open it in current Chrome, Edge or Safari. Browsers built into chat apps often do not support passkeys. There is no password fallback, because an agent could type a password.

Choose Windows Hello, Touch ID, Face ID, your phone or a security key if you can. A password manager that stays unlocked [may not ask you each time](security.md#passkeys-differ-in-how-often-they-ask).

## 4. Connect GitHub

On the overview, choose **Connect GitHub**. The page guides you through three steps:

1. **Create a private GitHub App.** It belongs to you and asks for read and write access to repository contents. Access to workflow files is optional. When GitHub sends you back, finish with your passkey.
2. **Choose repositories.** Select some of them, or all, which includes later ones. You can change this in GitHub at any time, so you may want to start with a test repository.
3. **Add the public key.** In [GitHub's SSH key settings](https://github.com/settings/ssh/new), choose **Signing Key** as the key type and paste the public key from the page. The email used for commits must be verified on your GitHub account.

## 5. Pair your computer and check the result

Copy the command from the overview and [pair your computer](usage.md#pair-a-computer) in a terminal. Then make a commit in the test repository and push it. GitHub should show **Verified** next to the commit.

## 6. Protect important branches

Add a branch ruleset in GitHub for the default branch of each repository you connect. AgentKeyStay decides what it will sign, but GitHub decides what can be pushed. [Why both are needed](security.md#pushing-is-controlled-by-github). For private repositories, GitHub offers these rules only on paid plans.

## Update

```bash
npx agentkeystay@latest upgrade
```

Run it yourself, like `setup`. After you approve in the browser, it updates the database, replaces the code and ends its access again. The signing key, passkeys, paired computers, rules and settings are kept. If Cloudflare cannot keep all of them, it refuses the upgrade and the old version stays.

If you deployed under another name, add `--name`. If something interrupts the command, run it again.

The command also replaces the signing program on this computer. On every other paired computer, run:

```bash
npx agentkeystay@latest upgrade --local
```

## Remove

1. Run `git keystay unpair` on each computer. Git gets its earlier settings back.
2. Delete the GitHub App.
3. Delete the Worker and the D1 database in Cloudflare. **This destroys the signing key permanently.**

You can leave the public key on GitHub. GitHub [stores a verification record](https://docs.github.com/en/authentication/managing-commit-signature-verification/about-commit-signature-verification#persistent-commit-signature-verification) when a signed commit is pushed, so commits it has already verified stay Verified.
