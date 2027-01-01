# Usage

English · [简体中文](zh-CN/usage.md)

## Pair a computer

```bash
npx agentkeystay pair --global --server https://keys.example.com
```

Run this in a folder that is not a repository, such as your home folder. The command prints a link and a pairing code. Open the link, check that it starts with the address of your service and that the page shows the same code, and approve with your passkey. This sets up signing for all repositories on this computer. Commits by other people [stay as they are](#daily-work). Your name and email in Git are not changed. If they differ from the ones chosen during setup, the command tells you how to set them.

You can also ask your agent to do this, for example with "Pair this computer with AgentKeyStay at https://keys.example.com". It runs the command and shows you the link and the code. Nothing is paired until you approve with your passkey.

To use it for some repositories only, name their folders instead of `--global`. More can follow at any time. The computer is already paired by then, so nothing has to be approved:

```bash
npx agentkeystay pair app website --server https://keys.example.com
```

From now on, every other command is available as `git keystay`.

> [!IMPORTANT]
> Do not use `npx agentkeystay` inside a repository that you do not trust completely. `npx` prefers a program with the same name that the repository brings along. `git keystay` always starts the one that you installed.

A paired computer can sign on ordinary branches without asking you. Pair only computers you control, and remove one as soon as you stop using it. On the computer itself, run:

```bash
git keystay unpair
```

This ends its access and restores the Git settings that were there before, in every repository where you ran `pair`. If you no longer have the computer, remove it on the management page.

### What changes on your computer

The files in your repositories stay as they are, including `AGENTS.md`, `CLAUDE.md` and your other documents. Handoffs are stored in your service, not as files in the repository. Only these things change:

| Where | What |
| --- | --- |
| Git settings, of the repository or with `--global` of your user | `agentkeystay.server`, `gpg.format`, `gpg.ssh.program`, `user.signingKey`, `commit.gpgSign` and `alias.keystay`. Also `gpg.ssh.allowedSignersFile`, unless you already have such a list |
| `~/.config/agentkeystay`, on Windows `%APPDATA%\agentkeystay` | The program that Git starts, the access token of this computer, and the earlier values of the settings |
| The `.git` folder | `agentkeystay-handoff`, with the versions of the handoffs that were read last |

In a temporary environment, `request` changes the settings of the repository only. It also adds your name and email if Git has none, and with `--push` the sign-in for github.com.

`unpair` puts the settings back and deletes the folder. A setting that you have changed yourself in the meantime stays as it is.

## Daily work

You and your agents use Git as usual:

```bash
git commit -m "Fix the login redirect"
git push
```

- **Ordinary branch**: the first commit gets a one-hour grant automatically. Later commits reuse it, and a new one is issued when it expires.
- **Default branch**: the first commit needs your approval. At a terminal, Git waits for your answer. When an agent runs Git, the commit stops at once and shows the link. After you approve, the agent [goes on](#when-an-agent-waits-for-you), and later commits on that branch continue without asking until the grant ends.
- **Merge, rebase, amend and cherry-pick**: each new commit is signed. Merges may have two parents.
- **New branch**: create it locally as usual. It does not have to exist on GitHub first.

A new commit must follow a commit that is already on a branch of the repository on GitHub, or one that AgentKeyStay signed for the same repository in the last 30 days. If you have local commits made another way, push them first. The same applies to local commits that a merge brings in.

The author and committer must both be you, with the name and email chosen during setup. To record that an agent helped, add a `Co-authored-by` line to the message.

Commits in which neither of them is you are left alone. Git creates them without this signature, nobody is asked, and the service does not hear about them. This way, repositories where you use another name and email keep working. If the name or the email of either one is yours, the commit is signed or not created.

If signing fails, Git does not create the commit. Your staged changes stay where they are, and you can run the same command again.

### When an agent waits for you

A command that needs your approval shows the agent a link, a pairing code and one more command:

```bash
git keystay wait 7KM-4QX
```

It ends as soon as you have decided. An agent that can run commands in the background starts it after it has sent you the link. It then hears of your approval, runs the first command again and goes on, without a message from you. If you reject the request, it stops. The [skill](#tell-your-agents) tells agents to do this. If yours cannot, tell it when you have approved.

## Temporary cloud environments

An environment that will be thrown away should not be paired. The agent asks for a grant for one task instead. It runs this in the folder that contains the repository, here called `project`:

```bash
npx agentkeystay request project --server https://keys.example.com
```

The command stops with a link and a pairing code for you. After you approve, the agent [runs the same command again](#when-an-agent-waits-for-you) and then uses Git as usual. At a terminal, the command waits for your answer instead.

- The repository and the branch are read from Git. If they are not the right ones there, add `--repo your-name/project` or `--branch fix/login`.
- The grant lasts one hour. For longer tasks, add `--hours` with up to 24.
- `--reason` and `--name` say on the approval page what the grant is for and who asks.
- If Git has no name and email yet, the ones chosen during setup are used.

If the environment has no access to push to the repository, add `--push`. After you approve, `git push` works as well. Git gets a new GitHub token for this one repository each time, and AgentKeyStay does not save it. If you add another credential helper that stores passwords, Git passes the token on to that one as well. For changes to workflow files, use `--workflow` instead, which includes `--push` and needs your approval every time. With `--handoff`, the same approval also covers the [handoff](#handoffs).

If the task covers several repositories, name their folders. All of them are approved with one link:

```bash
npx agentkeystay request app website --server https://keys.example.com
```

- The repository and branch of each folder are read from Git. `--branch` sets the same branch for all of them, and `--repo` cannot be used here.
- One request can be for up to 10 repositories. If one of them cannot be used, the command says which, and nothing is requested.
- Folders that already have a suitable grant are left out of the request.
- The first commit of an empty repository needs a request of its own.

When there is no grant, Git falls back to whatever sign-in the environment has of its own.

When the work is finished, the agent should end the grant, in the repository:

```bash
git keystay end
```

This also ends the grant for the other repositories that were requested together with this one. Otherwise it ends when it expires. In both cases, the next commit stops and asks for a new grant. It is never made without a signature.

## Approve a request

The approval page shows:

- The repository and the branch, with its latest commit on GitHub. A request for several repositories lists every one of them
- What the agent may do: sign, push, publish a tag, change workflows or use the handoff
- For an Android package, the app, its version and the workflow run that built it
- How long the grant lasts
- The paired computer, or a notice that the environment is not paired
- The reason given by the agent, marked as unverified

**Before you approve, check three things:** the link in your conversation starts with the address of your service, the pairing code is the same, and the page asks for what you want done. If one of them is wrong, or you did not start the task, reject the request. An agent that was misled could show you the link and the code of someone else, so the code alone is not enough.

After your decision the page closes itself in 15 seconds. Any click on it, such as **Keep open**, stops the countdown. A browser closes only tabs that have not shown another page before. Any other tab stays open, and you can close it yourself.

Changed your mind? Choose **Undo approval** on the same page. The grant ends at once, but commits that were already signed stay signed. The page of a newly paired computer has **Undo pairing** in the same place.

A request expires after 15 minutes. The agent keeps its changes and can ask again.

| Action | Default |
| --- | --- |
| Ordinary branch from a paired computer | Automatic |
| Handoff from a paired computer | Automatic |
| Default branch | Once per task |
| Any branch or handoff from a temporary environment | Once per task |
| First commit of an empty repository | Every time |
| Version tag | Every time |
| Android package | Every time |
| Push that changes workflow files | Every time |

Under **Rules** on the management page, you can set every action to automatic, ask or never. If several rules cover a request, the strictest one applies.

Five actions show a red label when you make them automatic, because nobody checks them any more:

| Action | Label | What it means |
| --- | --- | --- |
| Temporary environments | Open to anyone | Requests without pairing are not tied to a computer. Anyone who knows the address of your service gets a grant for the branches that are automatic, also with push access, and can read and change handoffs |
| Workflow changes | Can reach secrets | A changed workflow runs with the secrets of the repository |
| First commit | No history to check | The service signs a commit that follows nothing it knows |
| Version tags | Can start releases | A tag may publish a release in your project |
| Android packages | Updates people's apps | Phones accept a package with this signature as an update of your app. Its tag still has to be signed by the service |

A rule counts for new requests. A grant that you approved or that was given automatically before goes on until it ends, so revoke it on the management page if it should stop at once.

The rules for workflows, first commits, tags and handoffs count for paired computers. A temporary environment also needs its own rule to be automatic.

- **All repositories** covers every repository, including those you add later. To be asked less often, set the default branch to automatic here.
- **Choose** lists the repositories that the GitHub App can access. Select any number of them and set their rules together. What you set here counts more than the rules for all repositories, until you choose **Follow all repositories**.

You can change several rules and save them with one passkey check.

## Tags

Tags get their own grant, for one tag name on one commit that is already on GitHub. The service creates a signed, annotated tag and never moves an existing one. If a tag starts a release in your project, approving the tag also approves that release.

```bash
git keystay tag v1.4.0
```

As with commits, an agent gets a link for you and runs the same command again after you approve. The tag is then on GitHub and in the local repository. It is for the current commit unless you add another one with `--commit`. `--reason` adds a note for the approval page. `git tag -s` cannot be used, because Git would sign a tag that the service has not checked.

## Handoffs

When an agent stops in the middle of something, the next one starts without knowing what was tried. A handoff is a text in which it leaves the goal, what is done and what comes next. Every agent that works in the repository can use it, whatever tool or computer it runs on.

```bash
git keystay handoff                          # show the main one, and list the others
git keystay handoff --save notes.md          # save a new version of it
git keystay handoff login                    # show the one with the name "login"
git keystay handoff login --save notes.md    # save it
```

A repository has a main handoff. A task that runs beside others can have its own, so that agents do not have to share one text. You choose the names. The name of the branch is a good choice. Whoever reads one handoff also sees the names of the others.

- Run the command in the folder of the repository. On a paired computer nobody is asked.
- In a temporary environment, the agent adds `--handoff` when it [asks for its grant](#temporary-cloud-environments). This covers all handoffs of the repository. What it saves is marked as **Not paired**, whatever name it gives.
- The text can have any form. Markdown is a good choice. Write `-` in place of the file to save from a pipe.
- Nobody overwrites what they have not read. If someone else has saved a newer version in the meantime, the command says so. The agent then reads it, adds what is still valid and saves again.
- Earlier versions are kept. `--versions` lists them, and `--version 3` shows one. To go back to it, save it again.
- Do not put passwords, tokens or keys into a handoff. The service refuses the usual forms of them, but it cannot recognize every one. It also refuses invisible characters, which an agent could read and you would not see.

Under **Handoffs** on the management page, you can read and copy them, and delete a whole handoff or one of its earlier versions. Agents cannot delete any, but old versions go when a limit is reached, also when an agent saves very often. **Settings** has the limits:

| Setting | Default | Choices |
| --- | --- | --- |
| Most for one repository | 50 handoffs | 10, 50 or 200 |
| Kept of each | 50 versions | 10, 50 or 200 |
| Deleted when unused | After 1 year | 30 days, 90 days, 1 year or never |
| Largest size | 256 KB | 64, 256 or 512 KB |

A handoff counts as used when an agent reads or saves it. All handoffs together can take up to 200 MB. Beyond that, the oldest versions go first, but never the latest one of a handoff.

## Android packages

GitHub Actions can have the packages of your Android apps signed, without the keys in your repository secrets.

First add the key of each app. On the management page, open **Keys**, choose **Add an app**, and enter the application ID, the repository that builds the app, the keystore file and its password. Your browser opens the file. The password and other keys in the file stay in your browser, and the service stores the key encrypted. The repository has to be one that the GitHub App can access, and the key has to be an RSA key.

**Keep the file and its password as your backup.** The service cannot give the key back. Without the file, you could never update the app if the service were lost. Read [how these keys are protected](security.md#the-keys-of-android-apps-are-protected-less-than-the-git-key) before you add one.

If the file cannot be opened, it probably has an older format. Convert it with `keytool` from a current version of Java, which is also part of Android Studio. `keytool` asks for the passwords:

```bash
keytool -importkeystore -srckeystore old.jks -destkeystore release.p12 -deststoretype pkcs12
```

Each key signs only its own app, and only for the repository that you chose for it. **Edit** shows the fingerprint of the certificate, changes the repository or replaces the key. Phones accept updates only with the same key, so the page asks before it takes a different one. Several apps can come from the same repository: tags such as `weather-v1.4.0` and `radar-v2.1.0` give each its own version.

Up to version 0.1.2, `npx agentkeystay android` put the key of one app into the variables at Cloudflare. That key keeps working. To manage it on the page, choose **Edit** next to the app and add its keystore file once more. Then remove the old key in a terminal:

```bash
npx agentkeystay android --remove
```

Then add a job to the workflow that runs for your version tags:

```yaml
on:
  push:
    tags: ["v*"]

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
      - run: ./gradlew assembleRelease
      - uses: actions/upload-artifact@v7
        with:
          name: unsigned
          path: app/build/outputs/apk/release/app-release-unsigned.apk

  sign:
    needs: build
    runs-on: ubuntu-latest
    timeout-minutes: 20
    permissions:
      id-token: write
    steps:
      - uses: actions/download-artifact@v8
        with:
          name: unsigned
          path: unsigned
      - run: npx --yes agentkeystay@0.2.0 apk unsigned/app-release-unsigned.apk app.apk --server https://keys.example.com
```

- Create the tag with `git keystay tag`. The service signs only packages from a run for a tag that it has signed itself for this repository.
- The tag consists of the version of the app and what you put before it: `v1.4.0` or `android-v1.4.0` for version 1.4.0.
- The job waits up to 15 minutes for you. The approval page shows the app, its version and the commit, and links to the run. There is no pairing code, because GitHub confirms which run is asking.
- Set **Android packages** to automatic under **Rules** if approving the tag is enough for you.
- Keep building and signing apart, as shown here. Then the build tools cannot ask for a signature. The folder in `path` matters as well: without it, a file from the build could take the place of `agentkeystay`.
- The version after `agentkeystay@` stays until you change it, so that a later release does not run in your workflow unseen.
- The app has to require Android 9 or later (`minSdk 28`), and the run needs a machine hosted by GitHub.

The package itself stays in the run. The service receives digests of it, and the parts that say what it is.

## The first commit of a new repository

A normal commit must follow one that is already known, and an empty repository has none. For this case Git asks for an initial-commit grant. The service checks that the repository is empty and signs one commit without a parent. Further commits can follow before the first push. Until then, every branch counts as the default branch. Once the repository has a commit on GitHub, this grant is of no more use, and the usual rules for branches apply.

The GitHub App must have access to the new repository. If it does not, add the repository under **Connect GitHub** on the management page.

## Notifications

When you are at the computer, the link in the conversation is enough. For the times you are not, let your browser notify you: open **Settings** on the management page on each device and choose **Turn on** next to **This device**.

| Device | What you need |
| --- | --- |
| Windows, Mac, Linux | Current Chrome, Edge or Firefox, or Safari on a Mac |
| Android | Chrome, Edge or Firefox |
| iPhone, iPad | iOS or iPadOS 16.4 or later. Add the page to your Home Screen and open it from there first |

- The page does not have to be open, but on a computer Chrome and usually Firefox have to be running. If they are closed, the notification appears when you start them again, as long as the request is still valid. Safari, and Edge on Windows, can also deliver notifications while closed. Turn them on for your phone as well, so that you do not depend on a computer.
- A notification says that a request is waiting and opens it. It does not name the repository, and there is no approve button.
- Each request sends one at most, to every device where you turned them on.
- At first, only paired computers can trigger one. Anyone who knows the address can send a request without pairing, so for those you have to turn on **Also notify for unpaired environments** in **Settings**. You then get at most one a minute. Compare the pairing code before you approve.
- You are also told when a computer or passkey is added, a rule changes, or a stored record fails its check.

Browsers deliver notifications through their own service: Google for Chrome, Microsoft for Edge on Windows, Mozilla for Firefox and Apple for Safari. The content is encrypted, so these services cannot read it. If your network blocks one of them, use another browser.

## Use several devices

You can be signed in on as many phones and computers as you like. Each one uses its own passkey, because many passkeys, such as those from Windows Hello, never leave the device they were made on. To add a device:

1. On a device that is signed in, open **Settings** and choose **Show QR code** next to **Another device**. Type a **name** for the new device below the code, such as ThinkBook, or leave it empty.
2. Scan the code with the new phone. For a computer, choose **Copy link** and open the link there.
3. Choose **Create passkey** on the new device. It then shows a code.
4. The first device shows the same code. Compare them and confirm with your passkey. You can still change the name here. The new device is signed in at once.

Without a name of your own, the device is listed by its browser and system, such as "Chrome on Windows". Android phones usually tell their model as well. Browsers do not reveal the name or model of a computer. A second device of the same kind gets a number. To rename one later, choose the pencil next to its name in **Settings**. Your password manager keeps the name from the start.

The link works for one device and ends after 10 minutes, or when you close the window. Until you confirm, the new passkey cannot do anything.

Some password managers sync passkeys. Another device with the same account can then sign in without these steps, once the passkey has arrived there.

**Add passkey**, in the same place, is for a security key or a password manager on the device in front of you.

## Management page

Sign in with your passkey to:

- See recent grants, signed commits, tags and packages
- Read and delete handoffs
- Revoke a grant or remove a computer
- Change rules, passkeys and notifications
- Pause all signing at once

## Tell your agents

Git signs by itself, and a command that needs you tells the agent what to do. For the rest, there is a [skill](../skills/agentkeystay/SKILL.md). It teaches an agent to read the handoff before it starts, to keep it up to date, to handle approvals, to publish tags, and to pair a computer when you ask for it. The open source tool [`skills`](https://github.com/vercel-labs/skills) installs it for Claude Code, Codex, Cursor, Gemini CLI and many others:

```bash
npx skills add Sywyar/AgentKeyStay -g    # install it for all your projects
npx skills update agentkeystay -g        # update it
npx skills remove agentkeystay -g        # remove it
```

- Agents use the skill when it fits. You can also name it, for example with `/agentkeystay save the progress` in Claude Code or `$agentkeystay` in Codex.
- What you say counts more than the skill. If your agents should do more by themselves, or ask more often, tell them so in the conversation, or in your personal `CLAUDE.md` or `AGENTS.md`. Approving stays with you. To be asked less often, set the [rules](#approve-a-request) to automatic.
- Only the folder of the skill is added. Your `AGENTS.md`, `CLAUDE.md` and other files stay as they are.
- Without `-g`, the skill goes into the current project. Commit it there if cloud environments or other people should have it too.
- The tool sends anonymous usage data to its developers. Set `DISABLE_TELEMETRY=1` to turn that off.

An agent decides by itself when to use a skill, so it can forget to. If that happens, add this line to your `AGENTS.md` or `CLAUDE.md`:

```markdown
Use the agentkeystay skill before you start, and to save the handoff after each finished step.
```

## What needs attention

Grants, old versions and records end by themselves. These things do not:

| What | Who | When |
| --- | --- | --- |
| Handoffs | Agent | After each step and at the end, as the skill describes |
| Handoffs of finished tasks | You | Delete them on the management page. Unused ones go by themselves after a year |
| The service | You | After a new release, run `npx agentkeystay@latest upgrade`, and `upgrade --local` on every other paired computer. The skill has its own update, see above |
| Paired computers | You | Remove a computer before you give it away, and at once if it is lost |
| Passkeys | You | Keep two on different devices. Remove the ones of old devices |
| Repositories of the GitHub App | You | Add a new repository, and remove those that agents no longer need |
| Rules | You | Look at them again when a repository becomes public or starts to publish releases |
| The log | You | Look for grants and commits that you do not recognize. Entries are kept for 30 days |
| The keystore file of an Android app | You | Keep the file and its password in a safe place. The service cannot give the key back |
| Your name and email in Git | You | They have to match the service on every paired computer |

## Commands

`git keystay` without a command shows every option. `setup`, `upgrade`, `android`, `pair` and the first `request` in a new environment start with `npx agentkeystay` instead, outside of any repository.

| Command | Use | Run by |
| --- | --- | --- |
| `setup` | Create the service. `--recover` helps when every passkey is lost | You |
| `upgrade` | Bring the service and this computer to the latest version, with `npx agentkeystay@latest upgrade`. `--local` for this computer only | You |
| `android` | With `--remove`, take the key of an Android app out of the variables at Cloudflare, where version 0.1.2 and earlier put it | You |
| `pair` | Pair this computer and set up signing, with `--global` for all repositories or with the names of folders | You |
| `unpair` | End the access of this computer and restore the Git settings | You |
| `request` | Ask for signing in a temporary environment, with `--push`, `--workflow` and `--handoff` if needed | Agent |
| `wait` | End as soon as you have answered a request, so that the agent goes on by itself | Agent |
| `end` | End the grants of the repository | Agent |
| `tag` | Publish a signed tag | Agent |
| `handoff` | Read and save handoffs | Agent |
| `apk` | Have an Android package signed | GitHub Actions |

## Troubleshooting

| Problem | What to do |
| --- | --- |
| The browser does not support passkeys | Use current Chrome, Edge or Safari, or open the link on your phone |
| Notifications arrive only while the browser is open | Chrome and usually Firefox work this way on computers. In Chrome, **Settings > System** has an option to keep running in the background, which can help. Turning on notifications on a phone is more reliable |
| Turning on notifications fails | The browser may be unable to reach its push service. Chrome relies on Google, which some networks block. Try Edge, Firefox or Safari |
| The passkey prompt never appears | Leave the chat app's built-in browser. Some phones without Google services may not work, so try another device |
| The repository is not available | Give the GitHub App access to it and check that you own the repository |
| A push is rejected because the branch changed | Fetch, then merge or rebase. The new commits are signed automatically or after approval, as usual |
| Signing is refused because the parent commit is unknown | Push the earlier local commits first, or start from a commit that is on GitHub |
| GitHub shows Unverified | Check that the public key was added as a **Signing Key** and that the commit email is verified |
| Saving a handoff is refused because there is a newer version | Read it with the same command, but without `--save`. Then add what is still valid to your text and save again |
| A package is refused | The message in the log of the job says why. The tag must come from `git keystay tag` and contain the whole version of the app |
| `keystay` is not a Git command | The repository is not set up, or an earlier version did it. Run `npx agentkeystay@latest upgrade --local`, or pair the repository |
| "Other settings count more here" | Another setting of this repository or working tree replaces the one for signing. The message shows how to find it |
| Pushing workflow files is refused | Run `git keystay request --workflow` and push again after the approval. The GitHub App needs the Workflows permission |
