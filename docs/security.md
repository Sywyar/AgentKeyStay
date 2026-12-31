# Security model

English · [简体中文](zh-CN/security.md)

AgentKeyStay has not had an independent security audit. Please [report weaknesses](../SECURITY.md).

## The goal

An agent should be able to produce signed commits for a task you allowed, and nothing more. The design assumes that an agent may be wrong, or may follow hostile instructions hidden in a web page, an issue or a dependency.

## What you trust

| Part | Why it matters |
| --- | --- |
| Your Cloudflare account | It runs the service and holds the keys. Anyone who can deploy code to the Worker can sign anything, and can read the keys of Android apps |
| Your GitHub account | Anyone who can add a signing key to it can sign as you without AgentKeyStay |
| Your passkeys and the devices or accounts that hold them | They approve requests and change rules |
| Your paired computers | They can sign on ordinary branches and use handoffs without asking |
| The `agentkeystay` package on npm | It runs on your computers and deploys the service. Each release is only as trustworthy as its source, so update when you choose to, and name a version in workflows. Since 0.1.2, npm shows the commit and the workflow that each version was built from |

Agents, temporary environments, repository contents and the network are not trusted.

## Protections

| Threat | Protection |
| --- | --- |
| An agent tries to copy the key | No key is ever sent to a client. For Git, Cloudflare gives the Worker a key object that can sign but cannot be exported |
| A grant is stolen | It works only for the repositories and branches you approved, until it expires or is revoked. Each commit must follow commits that GitHub knows for that repository or that the service signed for it |
| An agent opens the approval page | Every approval needs a new passkey check with a fingerprint, face or device PIN. There is no password or remembered approval |
| A request changes after you read it | The passkey signs a challenge tied to the exact content on the page. A changed request needs a new approval |
| Someone else's request appears during your task | The pairing code differs from the one in your conversation |
| A repository names a service of its own, to pass on requests or to read handoffs | An address from Git settings counts only if this computer has used that service before. The program shows approval links only for the service that it asked |
| A repository brings a program that is called like ours or like Git | `git keystay` starts the installed program by its full path, and on Windows programs are not taken from the current folder |
| A tag that was signed for one repository is used in another | The service remembers for which repository it signed a tag, and signs Android packages only for tags of the same one |
| A workflow asks to sign an Android package | GitHub has to confirm the run. It must belong to the repository you chose for the app and to a tag that the service has signed, and the service reads the app and its version from the package itself |
| A fake approval page | The browser only offers a passkey on the address where it was registered |
| Records are written straight into the database | Grants, computers, passkeys, rules and the keys of Android apps carry an authentication code made with a secret that only the Worker has. Invalid records are rejected and reported |
| Someone reads the database | Handoffs and the keys of Android apps are encrypted with AES-256-GCM and a secret that only the Worker has. Each text is tied to its repository, name, version, author and time, and each key to its app and certificate, so they cannot be changed or moved |
| Someone uses your open management page to change the key of an Android app | Adding, replacing and removing a key, or choosing another repository for it, needs a new passkey check |
| Someone else gets hold of the link for adding a device | A passkey made with it does nothing until you confirm it on the device that shows the link, with your own passkey and the same code on both. The link takes one answer and ends after 10 minutes |
| `setup` or `upgrade` gets access to your Cloudflare account | You approve a short list of permissions in the browser. Cloudflare sends its answer straight to your computer, where it only works together with a value that the program keeps to itself. The project never gets it. The access ends with the command, or at the latest after an hour |
| A stranger claims a new deployment | Registering the first passkey needs the one-time setup link |

## Known limits

### A signature is not a code review

The service receives the commit object: file tree ID, parents, author and message. It does not receive the files, so it cannot judge the change. A Verified badge on an agent's commit means that the commit was made under a grant you allowed. Review the code as you would any other.

### A package is not checked against its source

For an Android package, the service knows which commit the workflow ran on, and which app and version the package contains. It cannot know whether the build changed anything else. A compromised build tool or action could put other code into the package before it is signed. Pin the actions and tools you use, and do not make this rule automatic if you want to look at a run first.

### The keys of Android apps are protected less than the Git key

You bring the key of an app yourself, and add it in the browser. A Worker cannot create a key object that nobody can export, so this key is stored encrypted, and the Worker decrypts it to sign. The secret for this is in the variables of the Worker, and not in the database. Someone who only gets the database cannot use the keys. Someone who can deploy code to the Worker can read them, and could also change the page that opens your keystore file. Nobody can read the Git key, even then.

If that is too much for an app, do not add its key, and keep signing its packages yourself.

### Pushing is controlled by GitHub

GitHub App tokens can be limited to a repository but not to a branch. An agent that extracts a push token could write to another branch in that repository until the token is revoked or expires, which takes at most one hour. It could also create tags and releases there, without a signature from the service. On a paired computer, a request for an ordinary branch is approved automatically even when it includes pushing. Set **Ordinary branches** to ask if you do not want that. An agent that can use your own GitHub login on a computer can push without AgentKeyStay at all.

A Git signature also does not contain a repository or branch name. The service relies on the client to say which branch it is working on, and a commit signed for a feature branch stays valid if it is later pushed to the default branch.

For this reason, **the approval rule for the default branch is a safeguard for signing, not a lock on the branch.** Use GitHub rulesets to require pull requests or restrict who can push. If a tag starts a release in your project, add a ruleset for tags as well. For private repositories, they need a paid GitHub plan.

Workflow files are stricter. GitHub refuses to let an app change them without the Workflows permission, and the service only requests that permission after you or your rule for workflow changes approved it.

### A push token outlives its grant

Revoking a grant, removing a computer, pausing, or setting a rule to never stops new signatures and new push tokens. A push token that was handed out before stays valid until it expires, at most one hour after it was issued. To end it at once, suspend the GitHub App in your GitHub settings under **Applications**. A rule also changes nothing about grants that are already running, so revoke those separately.

### A paired computer is trusted for ordinary branches

Malware on a paired computer can sign on ordinary branches of the repositories you allowed, and get push tokens for them, until you remove the computer. It still needs your passkey to change rules, and for the default branch, workflow files and tags unless you made those automatic.

### A handoff can carry instructions

A handoff is text that one agent writes and another one reads. An agent that was misled can leave something harmful in it, and it then reaches every agent that works in the same repository, also on your own computer. The command says that the text is information and not an instruction, but this does not stop every agent from following it. Tell your agents to check a handoff against the repository. You can read every version with its author on the management page. The author is the name that the computer or the environment has given itself. **Not paired** marks versions from environments that you did not pair. Invisible characters are refused, so what you see is what an agent reads. If you do not want temporary environments to write handoffs, do not approve it for them, or set the rule for handoffs to never.

A paired computer can read the handoffs of all repositories that the GitHub App can access.

### Automatic rules remove your check

A rule set to automatic approves without you, and the log is where you find out. The rule for temporary environments matters most. A request without pairing proves nothing about its sender, so when that rule is automatic, **anyone who knows the address of your service can sign, and push, in every repository it covers**, wherever the rule for the branch is automatic as well. The same goes for reading and changing handoffs. An address is not a secret: the certificate of your own domain is listed in public logs. Pair the computer instead, or make this automatic only for a repository where it does no harm.

### Passkeys differ in how often they ask

The service requires the passkey to confirm that it verified you, but it cannot see how. Some password managers may confirm this while they are unlocked, without asking again. An agent that controls your browser could then approve a request. If agents can use your browser, register a passkey from your device or a security key that asks every time.

A program on your computer can also start a passkey check itself, without a browser and with a text of its own choice. Confirm only checks that you have just started yourself. If one appears out of nowhere, cancel it. The same goes for Cloudflare's page that asks whether AgentKeyStay may access your account: any program on your computer can open it under that name.

### A misled agent can show you the wrong page

The program shows approval links only for your own service. But an agent writes the text that you read, and one that was misled can show you any link and any code. Before you approve, check the address, the code, and above all that the page describes the task you have in mind.

### Database write access can still cause harm

Someone who can write to the database cannot make up a grant or change what one covers. They could delete records, block signing, or restore an earlier copy of a record, such as a grant that was revoked but has not expired, an older handoff, or the key of an app that you removed. The names of handoffs, their repositories, who saved them and when are visible in the database. Deleting the rules returns every repository to the defaults, which may be looser than what you chose. The pause switch on the management page is also stored there. If you suspect the database, open the Worker's settings in Cloudflare and change the variable `SIGNING` to `off` instead.

### Anyone who knows the address can send a request

An environment that is not paired needs no sign-in to ask. Whoever finds your service's address can therefore leave requests waiting, up to 20 at a time and 40 in 15 minutes, and can tell from the answer whether a repository they name is connected. They cannot see commits: the request page shows those only after you sign in. These requests do not send notifications unless you turn that on, and then at most one a minute.

In one minute, one address can make 20 attempts, and all strangers together can ask for 20 repositories. Someone who uses this up makes other environments that are not paired wait. Paired computers and browsers where you are signed in are not counted.

These limits do not protect the daily quota of the Workers Free plan. Whoever sends 100,000 requests in a day stops the service until midnight UTC. No key or grant is at risk, but nothing can be signed until then.

### No independent record

The log is stored in the same Cloudflare account as the service. Someone who controls that account can change it.

## Recommendations

- Turn on two-factor authentication for Cloudflare and GitHub.
- Do not give agents Cloudflare credentials or connectors that can deploy Workers or edit the database. The access that you approve for `setup` ends with the command.
- Protect default and release branches with GitHub rulesets, and tags if they start a release.
- Run `npx agentkeystay` outside of repositories, and `git keystay` inside.
- Let the GitHub App access only the repositories you need.
- Register two passkeys on different devices.
- Do not pair shared or temporary machines.

## When something goes wrong

### An agent did something unexpected

Pause signing on the management page, then revoke the grant. If it could push, also suspend the GitHub App for an hour, because [a push token outlives its grant](#a-push-token-outlives-its-grant). Check the log for commits made under it. Revoking does not undo commits that were already signed or pushed, so revert those in Git.

### A paired computer was lost or infected

Remove it on the management page. Its active grants end at the same time. Also revoke any GitHub login stored on it.

### One passkey was lost

Sign in with another passkey and remove the lost one.

### You lost every passkey

Run `npx agentkeystay setup --recover` on a trusted computer. After you approve access to Cloudflare, it removes all passkeys, ends all sessions and creates a new one-time setup link. Paired computers, rules and the signing key stay. This is why the Cloudflare account must be well protected.

### Replacing the signing key

The key cannot be exported, so the usual reasons to replace it are a deleted Worker or a compromised Cloudflare account. Deploy a new key, add its public key to GitHub, then remove the old public key. GitHub keeps commits it has [already verified](https://docs.github.com/en/authentication/managing-commit-signature-verification/about-commit-signature-verification#persistent-commit-signature-verification) as Verified, including any that an attacker pushed. Look for commits you do not recognize.

The key of an Android app is different: phones accept updates only from the same key. Keep its keystore file, and add it to the new service on the management page, under **Keys**. If someone else could deploy code to the Worker, treat the keys of your apps as copied. With Play App Signing, Google can [reset your upload key](https://support.google.com/googleplay/android-developer/answer/9842756).

## What is stored

| Stored | Not stored |
| --- | --- |
| Repository and branch names, commit and tag IDs, times. For each request, the title of the latest commit and the reason, which by default is the title of the new commit | Source code, file names and diffs |
| For Android packages: application ID, version, digest and the number of the workflow run | The packages themselves |
| Computer names and passkey public keys | Fingerprints or face data, which never leave your device |
| Digests of access tokens | The access tokens themselves |
| The GitHub App's private key, encrypted with a separate secret | GitHub installation tokens |
| The keys and certificates of Android apps, the keys encrypted with the same separate secret, until you remove them | The keystore files and their passwords |
| Handoffs, encrypted with the same separate secret, until you delete them or they reach your limits | Passwords and keys in handoffs, as far as the service recognizes them |
| Rules, and the push address of each device with notifications | Other commit messages, which are processed for signing and then discarded |

Other records are kept for 30 days by default. Cloudflare keeps backups of a database for up to 30 days, so deleted content can still be restored from them for that long. AgentKeyStay sends no usage data to its developers.
