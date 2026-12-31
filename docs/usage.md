# Usage

English · [简体中文](zh-CN/usage.md)

## Pair a computer

```bash
npx agentkeystay pair --server https://keys.example.com
```

The command prints a link and a pairing code. Open the link, check that the page shows the same code, and approve with your passkey. This sets up signing for the current repository. To use it in another repository, run the same command there. The computer is already paired, so nothing has to be approved. Add `--global` to use it for all repositories on this computer. Commits by other people [stay as they are](#daily-work). Your name and email in Git are not changed. If they differ from the ones chosen during setup, the command tells you how to set them.

A paired computer can sign on ordinary branches without asking you. Pair only computers you control, and remove one as soon as you stop using it. On the computer itself, run:

```bash
npx agentkeystay unpair
```

This ends its access and restores the Git settings that were there before, in every repository where you ran `pair`. If you no longer have the computer, remove it on the management page.

## Daily work

You and your agents use Git as usual:

```bash
git commit -m "Fix the login redirect"
git push
```

- **Ordinary branch**: the first commit gets a one-hour grant automatically. Later commits reuse it, and a new one is issued when it expires.
- **Default branch**: the first commit needs your approval. At a terminal, Git waits for your answer. When an agent runs Git, the commit stops at once and shows the link. After you approve, the agent runs the same command again, and later commits on that branch continue without asking until the grant ends.
- **Merge, rebase, amend and cherry-pick**: each new commit is signed. Merges may have two parents.
- **New branch**: create it locally as usual. It does not have to exist on GitHub first.

A new commit must follow a commit that is already on a branch of the repository on GitHub, or one that AgentKeyStay signed for the same repository in the last 30 days. If you have local commits made another way, push them first. The same applies to local commits that a merge brings in.

The author and committer must both be you, with the name and email chosen during setup. To record that an agent helped, add a `Co-authored-by` line to the message.

Commits in which neither of them is you are left alone. Git creates them without this signature, nobody is asked, and the service does not hear about them. This way, repositories where you use another name and email keep working. If the name or the email of either one is yours, the commit is signed or not created.

If signing fails, Git does not create the commit. Your staged changes stay where they are, and you can run the same command again.

## Temporary cloud environments

An environment that will be thrown away should not be paired. The agent runs this in the repository to ask for a grant for one task instead:

```bash
npx agentkeystay request \
  --server https://keys.example.com \
  --repo your-name/project \
  --branch fix/login
```

The command stops with a link and a pairing code for you. After you approve, the agent runs the same command again and then uses Git as usual. At a terminal, the command waits for your answer instead.

- `--repo` and `--branch` can be left out when the current branch and its GitHub remote are the right ones.
- The grant lasts one hour. For longer tasks, add `--hours` with up to 24.
- `--reason` and `--name` say on the approval page what the grant is for and who asks.
- If Git has no name and email yet, the ones chosen during setup are used.

If the environment has no access to push to the repository, add `--push`. After you approve, `git push` works as well. Git gets a new GitHub token for this one repository each time, and the token is never saved. For changes to workflow files, use `--workflow` instead, which includes `--push` and needs your approval every time.

If the task covers several repositories, name their folders. All of them are approved with one link:

```bash
npx agentkeystay request app website --server https://keys.example.com
```

- The repository and branch of each folder are read from Git. `--branch` sets the same branch for all of them, and `--repo` cannot be used here.
- One request can be for up to 10 repositories. If one of them cannot be used, the command says which, and nothing is requested.
- Folders that already have a suitable grant are left out of the request.
- The first commit of an empty repository needs a request of its own.

When there is no grant, Git falls back to whatever sign-in the environment has of its own.

When the work is finished, the agent should end the grant:

```bash
npx agentkeystay end
```

This also ends the grant for the other repositories that were requested together with this one. Otherwise it ends when it expires. In both cases, the next commit stops and asks for a new grant. It is never made without a signature.

## Approve a request

The approval page shows:

- The repository and the branch, with its latest commit on GitHub. A request for several repositories lists every one of them
- What the agent may do: sign, push, publish a tag or change workflows
- For an Android package, the app, its version and the workflow run that built it
- How long the grant lasts
- The paired computer, or a notice that the environment is not paired
- The reason given by the agent, marked as unverified

**Compare the pairing code with the one in your conversation before approving.** If they differ, or you did not start the task, reject the request.

After your decision the page closes itself in 30 seconds. Any click on it, such as **Keep open**, stops the countdown. A browser closes only tabs that have not shown another page before. Any other tab stays open, and you can close it yourself.

Changed your mind? Choose **Undo approval** on the same page. The grant ends at once, but commits that were already signed stay signed. The page of a newly paired computer has **Undo pairing** in the same place.

A request expires after 15 minutes. The agent keeps its changes and can ask again.

| Action | Default |
| --- | --- |
| Ordinary branch from a paired computer | Automatic |
| Default branch | Once per task |
| Any branch from a temporary environment | Once per task |
| First commit of an empty repository | Every time |
| Version tag | Every time |
| Android package | Every time |
| Push that changes workflow files | Every time |

Under **Rules** on the management page, you can set every action to automatic, ask or never. If several rules cover a request, the strictest one applies.

Five actions show a red label when you make them automatic, because nobody checks them any more:

| Action | Label | What it means |
| --- | --- | --- |
| Temporary environments | Open to anyone | Requests without pairing are not tied to a computer. Anyone who knows the address of your service gets a grant for the branches that are automatic, also with push access |
| Workflow changes | Can reach secrets | A changed workflow runs with the secrets of the repository |
| First commit | No history to check | The service signs a commit that follows nothing it knows |
| Version tags | Can start releases | A tag may publish a release in your project |
| Android packages | Updates people's apps | Phones accept a package with this signature as an update of your app. Its tag still has to be signed by the service |

The rules for workflows, first commits and tags count for paired computers. A temporary environment also needs its own rule to be automatic.

- **All repositories** covers every repository, including those you add later. To be asked less often, set the default branch to automatic here.
- **Choose** lists the repositories that the GitHub App can access. Select any number of them and set their rules together. What you set here counts more than the rules for all repositories, until you choose **Follow all repositories**.

You can change several rules and save them with one passkey check.

## Tags

Tags get their own grant, for one tag name on one commit that is already on GitHub. The service creates a signed, annotated tag and never moves an existing one. If a tag starts a release in your project, approving the tag also approves that release.

```bash
npx agentkeystay tag v1.4.0
```

As with commits, an agent gets a link for you and runs the same command again after you approve. The tag is then on GitHub and in the local repository. It is for the current commit unless you add another one with `--commit`. `--reason` adds a note for the approval page. `git tag -s` cannot be used, because Git would sign a tag that the service has not checked.

## Android packages

GitHub Actions can have the packages of one Android app signed, without the key in your repository secrets. Put the key into the service once. Run this yourself in a trusted terminal:

```bash
npx agentkeystay android release.p12
```

The command asks for the password of the file, the application ID and the repository that builds the app. The key goes to the service and cannot be read back, so **keep the file and its password as your backup**. Without them, you could never update the app if the service were lost. The key has to be an RSA key.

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
      - run: npx --yes agentkeystay apk app-release-unsigned.apk app.apk --server https://keys.example.com
```

- Create the tag with `npx agentkeystay tag`. The service signs only packages from a run for a tag that it has signed itself.
- The tag has to end with the version of the app: `v1.4.0` or `android-v1.4.0` for version 1.4.0.
- The job waits up to 15 minutes for you. The approval page shows the app, its version and the commit, and links to the run. There is no pairing code, because GitHub confirms which run is asking.
- Set **Android packages** to automatic under **Rules** if approving the tag is enough for you.
- Keep building and signing apart, as shown here. Then the build tools cannot ask for a signature.
- The app has to require Android 9 or later (`minSdk 28`), and the run needs a machine hosted by GitHub.

The package itself stays in the run. The service receives digests of it, and the parts that say what it is.

## The first commit of a new repository

A normal commit must follow one that is already known, and an empty repository has none. For this case Git asks for an initial-commit grant. The service checks that the repository is empty and signs one commit without a parent. Further commits can follow before the first push. Until then, every branch counts as the default branch. If the branch exists by the time the agent pushes, the push is refused.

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

## Management page

Sign in with your passkey to:

- See recent grants, signed commits, tags and packages
- Revoke a grant or remove a computer
- Change rules, passkeys and notifications
- Pause all signing at once

## Tell your agents

Agents need little instruction, because Git does the work. This is a starting point for `AGENTS.md` or `CLAUDE.md`:

```markdown
## Signed commits

- Commits in this repository are signed through AgentKeyStay. Use `git commit` as usual.
- If a commit stops with an approval link, show me the link and the pairing code, then wait.
  After I approve, run the same command again.
- Create tags with `npx agentkeystay tag NAME`, not with `git tag`.
- If signing fails, stop and tell me. Keep the changes. Never use `--no-gpg-sign`
  or change the Git identity or signing settings.
- Do not open the approval page yourself.
```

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
| A package is refused | The message in the log of the job says why. The tag must come from `agentkeystay tag` and end with the version of the app |
| Pushing workflow files is refused | Run `npx agentkeystay request --workflow` and push again after the approval. The GitHub App needs the Workflows permission |
