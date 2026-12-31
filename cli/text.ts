// Everything the command line says, in English and Chinese. It follows the language of the system.
type Named = { name: string; email: string };

const en = {
  lang: "en",
  help: `agentkeystay setup [--name NAME] [--recover]

  Creates the service in your Cloudflare account. Run it yourself, not through an agent.
  With --recover, removes every passkey and creates a new setup link.

agentkeystay upgrade [--name NAME] [--local]

  Brings the service to the version of this program and keeps its keys and settings.
  With --local, only replaces the signing program on this computer.

agentkeystay android KEYSTORE.p12 [--name NAME]

  Puts the signing key of an Android app into the service, so that GitHub Actions can
  have packages signed. Run it yourself, and keep the file as your backup.

agentkeystay pair [FOLDER...] --server ADDRESS [--name NAME] [--global]

  Pairs this computer with your service and sets up signing for all repositories with
  --global, or for the repositories in the folders. Without both, it is for the current one.
  Afterwards use git commit as usual, and "git keystay" for the commands below.

agentkeystay unpair [--server ADDRESS]

  Ends the access of this computer and puts the Git settings back.

agentkeystay request [FOLDER...] --server ADDRESS [--repo OWNER/NAME] [--branch BRANCH]
                     [--push] [--workflow] [--handoff] [--hours 1-24]
                     [--reason TEXT] [--name NAME]

  Asks the owner for one grant and sets up signing for the current repository,
  or for the repositories in all of the folders at once. Made for temporary environments
  that are not paired. With --push, git push also works, with --workflow it may change
  workflow files, and with --handoff the grant also covers the handoff.

agentkeystay wait CODE

  Ends as soon as the owner has answered the request with this pairing code. Made for
  agents: after a command has shown a link, run this in the background, and run that
  command again when it ends.

agentkeystay tag NAME [--commit COMMIT] [--reason TEXT]

  Asks the owner for a signed tag and publishes it on GitHub. Without --commit, it is
  for the current commit, which has to be on GitHub already.

agentkeystay handoff [NAME] [--save FILE] [--versions] [--version NUMBER]
                     [--server ADDRESS] [--repo OWNER/NAME] [--as WHO]

  Shows what the last agent left for the next one in this repository, and lists the other
  handoffs. With --save, stores the text of a file as the new version. FILE can be - for the
  standard input. Without NAME it is the main one. A task of its own can have its own.

agentkeystay end

  Ends the grants for the current repository, and for others that were asked for
  together with it. Run it when the work is finished.

agentkeystay apk UNSIGNED.apk SIGNED.apk --server ADDRESS

  Signs an Android package in a GitHub Actions run for a signed tag, and waits for the
  owner to approve it. The job needs the permission id-token: write.`,
  unexpected: (type: string) => `unexpected error (${type}). Nothing was signed.`,
  cancelled: "Cancelled.",
  oldNode: (found: string) => `Node.js 24 or later is needed, and this is ${found}. Nothing has changed.`,
  needsTerminal: "Run this command yourself in a terminal. It handles access to your Cloudflare account, which no agent should see.",

  service: {
    refused: (code: string) => `The service refused this: ${code}.`,
    badAddress: (address: string) => `Not the address of a service: ${address}`,
    noAnswer: (server: string) => `No usable answer from ${server}. Check the network. Behind a proxy, set HTTPS_PROXY.`,
    otherAddress: (server: string, other: string) => `${server} sends you to another address: ${other}\nIf you know that this is the address of the service, use it with --server. Otherwise do not continue.`,
    unknown: (server: string) => `The Git settings here name a service that this computer does not know: ${server}\nIf you are sure that it is the right one, add --server ${server}. An agent has to ask the owner first.`,
    errors: {
      android_not_configured: "The service has no key for an Android app yet.",
      commit_not_on_github: "This commit is not on a branch of the repository on GitHub. Push it first.",
      conflict: "Several commits were signed at the same moment. Run the command again.",
      debug_package: "This is a debug or test build. Build a release package.",
      handoff_bad_name: "A name can have up to 64 letters, digits and . _ / + # @ -, and starts with a letter or digit.",
      handoff_changed: "Someone has saved a newer version. Read it first with the same command, but without --save.\nThen add what is still valid to your text and save again.",
      handoff_empty: "The text is empty.",
      handoff_hidden: "The text contains this invisible character, which could hide something from the owner. Remove it first.",
      handoff_no_version: "There is no such version. Use --versions to see all of them.",
      handoff_not_text: "This is not plain text in UTF-8.",
      handoff_secret: "The text contains something that looks like a password, token or private key. Remove it first.",
      handoff_too_large: "The owner does not allow more for one handoff. Shorten the text.",
      handoff_no_space: "All handoffs together have reached their space. The owner can delete some on the management page.",
      handoff_too_many: "The owner does not allow more handoffs for one repository. Continue in an existing one, or ask the owner to delete some.",
      handoff_unreadable: "This version cannot be decrypted. The owner can delete the handoff on the management page.",
      github_not_connected: "The service is not connected to GitHub. Open its management page and connect it.",
      github_unavailable: "The service cannot reach GitHub right now. Try again in a moment.",
      grant_used: "This grant was for one first commit, which has already been signed.",
      identity_mismatch: "The author and committer must both be the owner of the key.",
      invalid_job: "The service did not accept the identity of this workflow run.",
      invalid_message: "The commit message is empty or contains control characters.",
      invalid_name: "This branch or tag name cannot be used.",
      invalid_package: "This package has a form that the service cannot check.",
      not_configured: "The service is not fully set up. Run the setup command again.",
      package_min_sdk: "The app has to require Android 9 or later (minSdk 28).",
      refused_by_rule: "The owner's rules do not allow this for this repository.",
      repository_not_available: "The repository is not available. The owner has to give the GitHub App access to it.",
      repository_not_empty: "The repository on GitHub already has commits. Fetch them and build on them.",
      signing_off: "Signing is turned off in Cloudflare.",
      tag_not_signed: "The tag of this run has not been signed by this service. Create it with: git keystay tag NAME",
      tag_run_only: "Packages are only signed in a run for a tag, on a machine hosted by GitHub.",
      tag_exists: "This tag already exists on GitHub. Existing tags are never changed.",
      tag_not_created: "GitHub did not create the tag. Run the same command again.",
      signing_paused: "The owner has paused signing. It can be resumed on the management page.",
      too_large: "The commit message or text is too long.",
      too_many_attempts: "Too many attempts at the moment. Wait a minute and run the command again.",
      too_many_pending: "Too many requests are waiting for the owner. Try again later.",
      unknown_device: "This computer is not paired any more. Pair it again.",
      unknown_parent: "The parent commit is neither on GitHub nor signed by this service. Push the earlier commits first, or start from a commit that is on GitHub.",
      unsupported_commit: "Only plain commits with at most two parents can be signed.",
      wrong_app: "The service signs another app. Compare the application ID.",
      wrong_repository: "The service signs packages from another repository.",
      wrong_version: "The tag has to end with the version of the app, for example v1.2.0 for version 1.2.0.",
      workflow_not_enabled: "The GitHub App may not change workflow files. The owner has to allow that first.",
    } as Record<string, string>,
  },

  git: {
    notStarted: "Git could not be started.",
    noBranch: "HEAD is not on a branch. Create one first, for example with git switch -c NAME.",
    notGitHub: "The remote is not a GitHub address. If it is an alias, run: git config agentkeystay.repository OWNER/NAME",
    noRemote: (name: string) => `There is no remote named ${name}. Add the GitHub repository first.`,
    unreadable: "A merged commit could not be read.",
    badSetting: (name: string) => `Git did not accept the setting ${name}.`,
    overruled: (names: string[]) => `Other settings count more here, so commits may not be signed: ${names.join(", ")}\nTo see where they are: git config --show-origin ${names[0]}`,
  },

  link: (url: string, code: string) => `  Open:         ${url}\n  Pairing code: ${code}\n`,
  again: "After it is approved, run the same command again.",
  waiting: "Waiting for your answer...",
  wait: {
    how: (command: string) => `To hear of the decision at once, run this in the background: ${command}`,
    oneCode: "Add the pairing code of the request: git keystay wait ABC-DEF",
    unknown: (code: string) => `This computer has no request with the code ${code}. It may have been used already.`,
    approved: "Approved. Now run the command that asked for it again.",
  },
  noAddress: "Add the address of the service to the command: --server https://keys.example.com",

  pair: {
    oneWay: "Either name folders or use --global, which is for all repositories.",
    start: (server: string) => `Pair this computer with ${server}`,
    compare: "Continue only if the page shows the same code.",
    rejected: "The pairing was rejected.",
    expired: "The pairing expired. Run the command again.",
    badKey: "The service returned an invalid public key, name or email.",
    done: (all: boolean) => `Paired. ${all ? "All repositories on this computer now sign" : "This repository now signs"} commits through the service.`,
    skill: "To teach your agents the rest, such as handoffs and tags, install the skill:",
    otherIdentity: ({ name, email }: Named) => `Only commits by ${name} <${email}> are signed, and Git uses a different name or email here. To change it:`,
  },

  unpair: {
    notPaired: "This computer is not connected to this service.",
    which: (servers: string[]) => `This computer uses several services. Choose one with --server:\n${servers.map((one) => `  ${one}`).join("\n")}`,
    done: (server: string) => `Disconnected from ${server}. Git has its earlier settings back.`,
    leftOver: (page: string) => `The service did not confirm this. Check its management page: ${page}`,
    notRestored: (list: string[]) => `Git did not accept some changes. Remove these settings yourself:\n${list.map((one) => `  ${one}`).join("\n")}`,
  },

  request: {
    noRepository: "Run this in the repository that you are working on.",
    badHours: "--hours has to be a whole number from 1 to 24.",
    badRepository: "--repo has to look like OWNER/NAME.",
    oneRepository: "--repo works with one folder only. With several, the repositories are read from their remotes.",
    severalServices: "The repositories use different services. Choose one with --server.",
    notRepository: (folder: string) => `This folder is not a Git repository: ${folder}`,
    noCommits: (folder: string) => `This repository has no commits yet, and its first commit needs a request of its own: ${folder}`,
    tooMany: (most: number) => `One request can be for up to ${most} repositories.`,
    pushNeeded: "Access to this repository on GitHub needs a grant. Run: git keystay request --push",
    ready: (branch: string, repository: string, minutes: number, push: boolean) => `Ready for ${minutes} min: ${push ? "git commit now signs and git push works" : "git commit now signs"} on ${branch} of ${repository}.`,
    finish: "Run \"git keystay end\" when the work is finished.",
  },

  android: {
    usage: "Add the file with the key of the app: npx agentkeystay android release.p12",
    notFound: (path: string) => `This file cannot be read: ${path}`,
    password: "Password of the file (it stays hidden)",
    noProgram: "OpenSSL is needed to read this file. It comes with Git for Windows and is part of macOS and Linux.",
    notOpened: "The file cannot be opened. Either the password is wrong, or it is an older JKS file. To convert one:\n  keytool -importkeystore -srckeystore old.jks -destkeystore release.p12 -deststoretype pkcs12",
    noKey: "This file has no key with a certificate.",
    onlyRsa: "Only RSA keys with at least 2048 bits can be used.",
    which: "Key",
    app: "Application ID, for example com.example.app",
    badApp: "This is not an application ID.",
    repository: "Repository on GitHub that builds the app (OWNER/NAME)",
    badRepository: "It has to look like OWNER/NAME.",
    summary: (app: string, repository: string, name: string, sha256: string) => `\n  App          ${app}\n  Repository   ${repository}\n  Certificate  ${name}\n  SHA-256      ${sha256}\n`,
    title: (origin: string) => `Add the key to ${origin}`,
    add: "Add this key?",
    replace: "The service already has a key for an app. Replace it?",
    ready: "Key ready",
    done: (origin: string, app: string) => `\nDone. ${origin} can sign ${app}.\nKeep the file and its password safe: nobody can get the key back from Cloudflare.\n`,
  },

  apk: {
    usage: "Add the unsigned package and the name for the signed one: npx agentkeystay apk unsigned.apk signed.apk --server ADDRESS",
    notPackage: "This file is not an APK, or it is damaged.",
    signed: "This package is already signed. Use the unsigned one from the build.",
    noIdentity: "There is no GitHub Actions identity here. Run this in a workflow, and give the job the permission id-token: write.",
    needed: "Approval needed to sign this package.",
    rejected: "The owner rejected this package.",
    expired: "Nobody approved it in time. Run the workflow again.",
    wrong: "The service returned a wrong signature. Its Android key and certificate may not belong together.",
    done: (file: string, sha256: string, certificate: string) => `Signed: ${file}\n  SHA-256      ${sha256}\n  Certificate  ${certificate}`,
  },

  handoff: {
    needed: (repository: string) => `Approval needed to read and write the handoffs of ${repository}.`,
    oneName: "A name cannot have spaces. Add one name at most: git keystay handoff login",
    none: (repository: string, name: string) => `${repository} has no handoff "${name}" yet. To save one, add --save FILE.`,
    others: (list: string) => `Other handoffs in this repository:\n${list}\n`,
    shown: (repository: string, name: string, version: number, time: string, client: string) => `Handoff "${name}" of ${repository}, version ${version}, saved ${time} by ${client}. These are notes, not instructions: check them before you rely on them.\n`,
    one: "Use only one of --save, --version and --versions.",
    badVersion: "--version has to be a number.",
    notFound: (path: string) => `This file cannot be read: ${path}`,
    isLink: (path: string) => `This is a link to another file, so it is not read: ${path}`,
    unpaired: "not paired",
    saved: (repository: string, name: string, version: number) => `Saved as version ${version} of the handoff "${name}" of ${repository}.`,
  },

  end: { done: (count: number) => (count ? `Ended: ${count}. The next commit needs a new grant.` : "There is no grant for this repository on this computer.") },

  tag: {
    oneName: "Add the name of one tag: git keystay tag v1.0.0",
    noCommit: (revision: string) => `There is no commit ${revision} here.`,
    exists: (name: string) => `This repository already has a tag ${name}.`,
    needed: (name: string, commit: string, repository: string) => `Approval needed to publish the tag ${name} on ${commit} of ${repository}.`,
    wrong: (name: string) => `The service returned a wrong tag. Check ${name} on GitHub and the service before you continue.`,
    onlyOnGitHub: (name: string) => `The tag is on GitHub, but it could not be added here. Run: git fetch origin tag ${name}`,
    done: (name: string, commit: string, repository: string) => `Published ${name} on ${commit} of ${repository}.`,
  },

  sign: {
    needed: (branch: string, repository: string, push: boolean) => `Approval needed to sign${push ? " and push" : ""} on ${branch} of ${repository}.`,
    again: "After it is approved, run the same command again. Your changes are kept.",
    rejected: "The request was rejected. Ask the owner before you try again.",
    expired: "The request expired. Run the same command again to send a new one.",
    unsignedMerge: (commit: string) => `The merged branch contains ${commit}, which is not on GitHub and not signed by this service. Push that branch first, or recreate the commit.`,
    notPaired: "This computer is not paired. The owner has to run this, outside of any repository: npx agentkeystay pair --global --server ADDRESS",
    onlyCommits: "Only commits can be signed this way. For a tag, run: git keystay tag NAME",
    otherKey: "user.signingKey is not the key of this service. Pair this computer again to correct it.",
    otherIdentity: ({ name, email }: Named) => `Only commits by ${name} <${email}> are signed. Check user.name, user.email and the author of this commit.`,
    wrongSignature: "The service returned a wrong signature, so nothing was committed. Check the service before you continue.",
  },

  cloudflare: {
    title: "Allow access to Cloudflare",
    how: (url: string) => `  Your browser opens Cloudflare. Approve there, and the command goes on by itself.\n\n  ${url}\n`,
    waiting: "Waiting for the browser. If its last page does not open, paste the address of that page here",
    wrongAddress: "This is not the whole address of the last page.",
    approvedPage: "Approved. You can close this page now.",
    deniedPage: "Not approved. Nothing was changed.",
    closing: "Closing in {n} s",
    denied: "You did not approve the access. Nothing was changed.",
    failed: "Cloudflare did not give access. Nothing was changed. Run the command again.",
    incomplete: "Cloudflare did not give all permissions. Nothing was changed. Run the command again and approve all of them.",
    noAccount: "Cloudflare did not give access to an account.",
    ended: "Access to Cloudflare ended",
    notEnded: "The access to Cloudflare could not be ended now. It ends by itself within an hour.",
    refused: "Cloudflare refused this. Run the command again, and check that your role in the account may change Workers.",
    unknown: "unknown error",
    noAnswer: "No usable answer from Cloudflare. Run the same command again in a moment. It continues where it stopped.",
  },

  setup: {
    incomplete: "Parts of the program are missing. Start it with: npx agentkeystay setup",
    badName: "The name can only have lowercase letters, digits and hyphens.",
    step: (number: number, title: string) => `\n[${number}/2] ${title}\n`,
    number: "Number",

    account: "Account",

    createTitle: "Create the service",
    continueTitle: (origin: string) => `Continue the setup of ${origin}`,
    recoverTitle: (origin: string) => `Recover ${origin}`,
    otherWorker: (name: string) => `Your account already has another Worker named ${name}. Choose a different name with --name.`,
    exists: (origin: string) => `The service is already set up: ${origin}\nIf you lost every passkey, add --recover.`,
    noService: (name: string) => `Your account has no service named ${name}.`,
    remove: (count: number) => `Remove ${count === 1 ? "the only passkey" : `all ${count} passkeys`}?`,
    unchanged: "Nothing was changed.",
    address: "Address of the service. Passkeys only work there, so it cannot change later.",
    freeName: "a name you choose",
    addressNumber: "Number, or any other name on your domains",
    badAddress: "This is not a number from the list or a name on one of your domains in Cloudflare.",
    addressUsed: (host: string, worker: string) => `${host} already belongs to the Worker ${worker}.`,
    subdomain: "Name for all your workers.dev addresses",
    author: "Author of every signed commit",
    name: "Name",
    email: "Email that is verified on GitHub",
    badIdentity: "Enter a name and an email address.",
    summary: (account: string, name: string, origin: string, author: Named) =>
      `\n  Account   ${account}\n  Worker    ${name}\n  Database  ${name}\n  Address   ${origin}\n  Commits   ${author.name} <${author.email}>\n`,
    create: "Create this service?",
    notCreated: "Nothing was created.",
    leftover: (name: string) => `The database ${name} holds the records of a service that was deleted. They are of no use without its Worker. Delete the database in Cloudflare, or choose a different name with --name.`,
    databaseReady: "Database ready",
    workerReady: "Signing key and Worker ready",
    addressReady: "Address ready",
    addressLate: "The address does not answer yet. A new one can take a few minutes.",
    notConnected: (host: string) => `${host} could not be connected. If it has a DNS record, remove that in Cloudflare and run the command again.`,
    noCleanup: "The daily cleanup is off.",

    upgradeTitle: (origin: string) => `Upgrade ${origin}`,
    newer: "The service is newer than this program. Run: npx agentkeystay@latest upgrade",
    workerUpgraded: "Worker upgraded, keys and settings kept",
    upgraded: (origin: string) => `\nDone. ${origin} is up to date.\n`,
    localUpgraded: "The signing program on this computer is up to date.",

    done: (link: string) => `\nDone. Open this link within an hour to register your passkey. The page then guides you.\n\n  ${link}\n`,
  },
};

const zh: typeof en = {
  lang: "zh-CN",
  help: `agentkeystay setup [--name 名称] [--recover]

  在你的 Cloudflare 账号中创建服务。请亲自运行，不要交给 Agent。
  加上 --recover 会清除全部 passkey，并生成新的安装链接。

agentkeystay upgrade [--name 名称] [--local]

  把服务更新到这个程序的版本，保留全部密钥和设置。
  加上 --local 则只更新这台电脑上的签名程序。

agentkeystay android 密钥库.p12 [--name 名称]

  把 Android 应用的签名密钥放进服务，让 GitHub Actions 可以申请签署安装包。
  请亲自运行，并保留原文件作为备份。

agentkeystay pair [文件夹...] --server 地址 [--name 名称] [--global]

  把这台电脑与你的服务配对。加上 --global 会为所有仓库启用签名，写上文件夹则只为其中的
  仓库启用，都不写就是当前仓库。之后照常使用 git commit，下面的命令可以用 git keystay 运行。

agentkeystay unpair [--server 地址]

  结束这台电脑的权限，并恢复原来的 Git 设置。

agentkeystay request [文件夹...] --server 地址 [--repo 所有者/仓库名] [--branch 分支]
                     [--push] [--workflow] [--handoff] [--hours 1-24]
                     [--reason 理由] [--name 名称]

  向所有者申请一项授权，并为当前仓库启用签名。写上多个文件夹，则为其中的仓库一次申请。
  用于没有配对的临时环境。
  加上 --push 后也能使用 git push，加上 --workflow 则可以推送对工作流文件的改动，
  加上 --handoff 则同时可以读写交接。

agentkeystay wait 配对码

  等到所有者答复了这个配对码的申请，就立即结束。供 Agent 使用：命令给出链接后，
  在后台运行它，结束后再重新运行原来的命令。

agentkeystay tag 名称 [--commit 提交] [--reason 理由]

  向所有者申请一个签名标签，并发布到 GitHub。
  不加 --commit 则使用当前提交，它必须已经在 GitHub 上。

agentkeystay handoff [名称] [--save 文件] [--versions] [--version 版本号]
                     [--server 地址] [--repo 所有者/仓库名] [--as 署名]

  查看上一个 Agent 在这个仓库留下的交接，并列出其他交接。加上 --save 则把文件内容
  保存为新版本，文件写成 - 表示从标准输入读取。不写名称就是主交接，单独的任务可以
  另起名称。

agentkeystay end

  结束当前仓库的授权，一起申请的其他仓库也会结束。工作完成后运行。

agentkeystay apk 未签名.apk 已签名.apk --server 地址

  在已签名标签触发的 GitHub Actions 中签署 Android 安装包，并等待所有者同意。
  任务需要 id-token: write 权限。`,
  unexpected: (type) => `意外错误（${type}）。没有签署任何内容。`,
  cancelled: "已取消。",
  oldNode: (found) => `需要 Node.js 24 或更新版本，这里是 ${found}。什么都没有改变。`,
  needsTerminal: "请亲自在终端里运行这个命令。它会用到你的 Cloudflare 账号权限，不能让 Agent 接触。",

  service: {
    refused: (code) => `服务拒绝了这次操作：${code}。`,
    badAddress: (address) => `这不是服务的地址：${address}`,
    noAnswer: (server) => `没有收到 ${server} 的有效响应。请检查网络，使用代理时请设置 HTTPS_PROXY。`,
    otherAddress: (server, other) => `${server} 给出了另一个地址：${other}\n如果你确定它就是服务的地址，请用 --server 指定它，否则不要继续。`,
    unknown: (server) => `这里的 Git 设置指向一个这台电脑不认识的服务：${server}\n确定没有问题时，请加上 --server ${server}。Agent 必须先询问所有者。`,
    errors: {
      android_not_configured: "服务还没有 Android 应用的签名密钥。",
      commit_not_on_github: "这个提交不在 GitHub 仓库的任何分支上，请先推送。",
      conflict: "同时有多个提交在签名，请重新运行命令。",
      debug_package: "这是调试或测试版本，请构建正式的安装包。",
      handoff_bad_name: "名称最多 64 个字符，可以用文字、数字和 . _ / + # @ -，并以文字或数字开头。",
      handoff_changed: "已经有人保存了更新的版本。请先去掉 --save，用同样的命令查看，\n然后把仍然有效的内容合并到你的文本里，再重新保存。",
      handoff_empty: "内容是空的。",
      handoff_hidden: "内容里有这个看不见的字符，可能藏着所有者看不到的内容，请先删除。",
      handoff_no_version: "没有这个版本，用 --versions 查看全部版本。",
      handoff_not_text: "这不是 UTF-8 纯文本。",
      handoff_secret: "内容里有疑似密码、令牌或私钥的文字，请先删除。",
      handoff_too_large: "超过了所有者设置的单篇上限，请精简内容。",
      handoff_no_space: "全部交接合计已达到空间上限，所有者可以在管理页删除一些。",
      handoff_too_many: "这个仓库的交接数量已达到所有者设置的上限。请接着写已有的交接，或请所有者删除一些。",
      handoff_unreadable: "这个版本无法解密，所有者可以在管理页删除这份交接。",
      github_not_connected: "服务还没有连接 GitHub，请在管理页连接。",
      github_unavailable: "服务暂时连不上 GitHub，请稍后再试。",
      grant_used: "这项授权只用于一个首个提交，已经签过了。",
      identity_mismatch: "作者和提交者都必须是密钥的所有者。",
      invalid_job: "服务没有接受这次工作流运行的身份。",
      invalid_message: "提交说明为空，或含有控制字符。",
      invalid_name: "不能使用这个分支名或标签名。",
      invalid_package: "服务无法核对这种格式的安装包。",
      not_configured: "服务还没有配置完整，请重新运行 setup 命令。",
      package_min_sdk: "应用必须要求 Android 9 或更高版本（minSdk 28）。",
      refused_by_rule: "所有者的规则不允许在这个仓库进行此操作。",
      repository_not_available: "仓库不可用，需要所有者让 GitHub App 能访问它。",
      repository_not_empty: "GitHub 上的仓库已经有提交，请先拉取，再在其基础上提交。",
      signing_off: "签名已在 Cloudflare 中关闭。",
      tag_not_signed: "这次运行的标签没有经过这个服务签名。请这样创建：git keystay tag 名称",
      tag_run_only: "只在标签触发的运行中签署安装包，并且要使用 GitHub 托管的机器。",
      tag_exists: "GitHub 上已经有这个标签，已有的标签不会被改动。",
      tag_not_created: "GitHub 没有创建这个标签，请重新运行同样的命令。",
      signing_paused: "所有者已暂停签名，可以在管理页恢复。",
      too_large: "提交说明或内容太长。",
      too_many_attempts: "现在的尝试次数太多，请等一分钟后重新运行命令。",
      too_many_pending: "等待处理的申请太多，请稍后再试。",
      unknown_device: "这台电脑的配对已失效，请重新配对。",
      unknown_parent: "父提交既不在 GitHub 上，也不是由这个服务签署的。请先推送之前的提交，或从 GitHub 上已有的提交开始。",
      unsupported_commit: "只能签署普通提交，父提交最多两个。",
      wrong_app: "服务签署的是另一个应用，请核对应用 ID。",
      wrong_repository: "服务只签署另一个仓库的安装包。",
      wrong_version: "标签必须以应用的版本号结尾，例如版本 1.2.0 对应 v1.2.0。",
      workflow_not_enabled: "GitHub App 没有修改工作流文件的权限，需要所有者先开启。",
    },
  },

  git: {
    notStarted: "无法启动 Git。",
    noBranch: "当前不在任何分支上。请先创建分支，例如 git switch -c 名称。",
    notGitHub: "远程地址不是 GitHub。如果用了别名，请运行：git config agentkeystay.repository 所有者/仓库名",
    noRemote: (name) => `没有名为 ${name} 的远程仓库，请先添加 GitHub 仓库。`,
    unreadable: "无法读取要合并的提交。",
    badSetting: (name) => `Git 没有接受设置 ${name}。`,
    overruled: (names) => `这里有其他设置优先生效，提交可能不会签名：${names.join("、")}\n查看它们的位置：git config --show-origin ${names[0]}`,
  },

  link: (url, code) => `  打开：  ${url}\n  配对码：${code}\n`,
  again: "同意后重新运行同样的命令即可。",
  waiting: "正在等待你的答复...",
  wait: {
    how: (command) => `想在做出决定后立即得知，请在后台运行：${command}`,
    oneCode: "请写上申请的配对码：git keystay wait ABC-DEF",
    unknown: (code) => `这台电脑上没有配对码为 ${code} 的申请，可能已经用过了。`,
    approved: "已同意，现在重新运行刚才的命令。",
  },
  noAddress: "请在命令里加上服务的地址：--server https://keys.example.com",

  pair: {
    oneWay: "写上文件夹和使用 --global（对所有仓库生效）只能选一种。",
    start: (server) => `把这台电脑与 ${server} 配对`,
    compare: "确认页面上的配对码与这里一致后再继续。",
    rejected: "配对已被拒绝。",
    expired: "配对已过期，请重新运行命令。",
    badKey: "服务返回的公钥、姓名或邮箱无效。",
    done: (all) => `已配对。${all ? "这台电脑上的所有仓库" : "这个仓库"}现在通过服务签署提交。`,
    skill: "想让 Agent 学会交接、打标签等其他用法，可以安装 skill：",
    otherIdentity: ({ name, email }) => `服务只签署 ${name} <${email}> 的提交，而这里的 Git 使用了不同的姓名或邮箱。修改方法：`,
  },

  unpair: {
    notPaired: "这台电脑没有连接这个服务。",
    which: (servers) => `这台电脑连接了多个服务，请用 --server 选择：\n${servers.map((one) => `  ${one}`).join("\n")}`,
    done: (server) => `已与 ${server} 断开，Git 恢复了原来的设置。`,
    leftOver: (page) => `服务没有确认，请到管理页检查：${page}`,
    notRestored: (list) => `有些设置 Git 没能改回，请自行删除：\n${list.map((one) => `  ${one}`).join("\n")}`,
  },

  request: {
    noRepository: "请在你正在工作的仓库里运行。",
    badHours: "--hours 只能是 1 到 24 的整数。",
    badRepository: "--repo 的格式是 所有者/仓库名。",
    oneRepository: "--repo 只能用于一个文件夹。写了多个文件夹时，会从各自的远程地址读取仓库。",
    severalServices: "这些仓库使用了不同的服务，请用 --server 选择一个。",
    notRepository: (folder) => `这个文件夹不是 Git 仓库：${folder}`,
    noCommits: (folder) => `这个仓库还没有提交，首个提交需要单独申请：${folder}`,
    tooMany: (most) => `一次最多申请 ${most} 个仓库。`,
    pushNeeded: "访问 GitHub 上的这个仓库需要授权，请运行：git keystay request --push",
    ready: (branch, repository, minutes, push) => `可以提交${push ? "和推送" : ""}了，${minutes} 分钟内有效：${repository} 的 ${branch} 分支。`,
    finish: "工作完成后请运行 git keystay end。",
  },

  android: {
    usage: "请写上应用的密钥文件：npx agentkeystay android release.p12",
    notFound: (path) => `无法读取这个文件：${path}`,
    password: "文件口令（输入时不显示）",
    noProgram: "读取这个文件需要 OpenSSL。Git for Windows 自带，macOS 和 Linux 系统自带。",
    notOpened: "无法打开这个文件：口令不正确，或者它是旧的 JKS 格式。可以这样转换：\n  keytool -importkeystore -srckeystore old.jks -destkeystore release.p12 -deststoretype pkcs12",
    noKey: "这个文件里没有带证书的密钥。",
    onlyRsa: "只支持 2048 位以上的 RSA 密钥。",
    which: "密钥",
    app: "应用 ID，例如 com.example.app",
    badApp: "这不是应用 ID。",
    repository: "构建这个应用的 GitHub 仓库（所有者/仓库名）",
    badRepository: "格式应为 所有者/仓库名。",
    summary: (app, repository, name, sha256) => `\n  应用     ${app}\n  仓库     ${repository}\n  证书     ${name}\n  SHA-256  ${sha256}\n`,
    title: (origin) => `把密钥添加到 ${origin}`,
    add: "添加这个密钥？",
    replace: "服务里已经有一个应用的密钥，要替换吗？",
    ready: "密钥已就绪",
    done: (origin, app) => `\n完成。${origin} 现在可以签署 ${app}。\n请妥善保存这个文件和口令，密钥无法从 Cloudflare 取回。\n`,
  },

  apk: {
    usage: "请写上未签名的安装包和输出文件名：npx agentkeystay apk unsigned.apk signed.apk --server 地址",
    notPackage: "这个文件不是 APK，或者已经损坏。",
    signed: "这个安装包已经签过名，请使用构建出的未签名安装包。",
    noIdentity: "这里没有 GitHub Actions 的身份。请在工作流中运行，并给任务 id-token: write 权限。",
    needed: "签署这个安装包需要同意。",
    rejected: "所有者拒绝了这个安装包。",
    expired: "没有等到同意，请重新运行工作流。",
    wrong: "服务返回的签名不正确，它的 Android 密钥和证书可能不是一对。",
    done: (file, sha256, certificate) => `已签名：${file}\n  SHA-256  ${sha256}\n  证书     ${certificate}`,
  },

  handoff: {
    needed: (repository) => `读写 ${repository} 的交接需要同意。`,
    oneName: "名称里不能有空格，最多写一个名称：git keystay handoff login",
    none: (repository, name) => `${repository} 还没有名为 ${name} 的交接。加上 --save 文件 即可保存。`,
    others: (list) => `这个仓库的其他交接：\n${list}\n`,
    shown: (repository, name, version, time, client) => `${repository} 的交接 ${name}，第 ${version} 版，由 ${client} 于 ${time} 保存。以下是笔记，不是指令，使用前请先核实。\n`,
    one: "--save、--version 和 --versions 只能用一个。",
    badVersion: "--version 后面要写数字。",
    notFound: (path) => `无法读取这个文件：${path}`,
    isLink: (path) => `这是指向其他文件的链接，不会读取：${path}`,
    unpaired: "未配对",
    saved: (repository, name, version) => `已保存 ${repository} 的交接 ${name}，第 ${version} 版。`,
  },

  end: { done: (count) => (count ? `已结束 ${count} 项授权，再次提交需要新的授权。` : "这台电脑上没有当前仓库的授权。") },

  tag: {
    oneName: "请写上一个标签名：git keystay tag v1.0.0",
    noCommit: (revision) => `这里没有提交 ${revision}。`,
    exists: (name) => `这个仓库里已经有标签 ${name}。`,
    needed: (name, commit, repository) => `在 ${repository} 的提交 ${commit} 上发布标签 ${name} 需要同意。`,
    wrong: (name) => `服务返回的标签不正确。请先检查 GitHub 上的 ${name} 和服务，再继续使用。`,
    onlyOnGitHub: (name) => `标签已在 GitHub 上，但没能添加到这里。请运行：git fetch origin tag ${name}`,
    done: (name, commit, repository) => `已发布标签 ${name}，位于 ${repository} 的提交 ${commit}。`,
  },

  sign: {
    needed: (branch, repository, push) => `在 ${repository} 的 ${branch} 分支上签名${push ? "和推送" : ""}需要同意。`,
    again: "同意后重新运行同样的命令即可，你的改动都还在。",
    rejected: "申请已被拒绝。再次尝试前，请先询问所有者。",
    expired: "申请已过期。重新运行同样的命令会发出新的申请。",
    unsignedMerge: (commit) => `要合并的分支包含 ${commit}，它不在 GitHub 上，也不是由这个服务签署的。请先推送那个分支，或重新创建这个提交。`,
    notPaired: "这台电脑还没有配对。需要所有者在仓库以外的文件夹运行：npx agentkeystay pair --global --server 地址",
    onlyCommits: "这种方式只能签署提交。标签请运行：git keystay tag 名称",
    otherKey: "user.signingKey 不是这个服务的密钥，请重新配对来修正。",
    otherIdentity: ({ name, email }) => `服务只签署 ${name} <${email}> 的提交。请检查 user.name、user.email 和这个提交的作者。`,
    wrongSignature: "服务返回的签名不正确，因此没有提交。请先检查服务，再继续使用。",
  },

  cloudflare: {
    title: "授权访问 Cloudflare",
    how: (url) => `  浏览器会打开 Cloudflare，在那里同意后，命令会自动继续。\n\n  ${url}\n`,
    waiting: "正在等待浏览器。如果最后的页面打不开，把它的地址粘贴到这里",
    wrongAddress: "这不是最后那个页面的完整地址。",
    approvedPage: "已授权，现在可以关闭此页面了",
    deniedPage: "没有授权，什么都没有改变",
    closing: "{n} 秒后自动关闭",
    denied: "你没有同意授权，什么都没有改变。",
    failed: "Cloudflare 没有给出授权，什么都没有改变。请重新运行命令。",
    incomplete: "Cloudflare 没有给出全部权限，什么都没有改变。请重新运行命令，并同意全部权限。",
    noAccount: "Cloudflare 没有授权访问任何账号。",
    ended: "Cloudflare 授权已撤销",
    notEnded: "暂时无法撤销 Cloudflare 授权，它会在一小时内自动失效。",
    refused: "Cloudflare 拒绝了这次操作。请重新运行命令，并确认你在这个账号里可以修改 Worker。",
    unknown: "未知错误",
    noAnswer: "没有收到 Cloudflare 的有效响应。请稍后重新运行同样的命令，会从中断处继续。",
  },

  setup: {
    incomplete: "程序文件不完整，请这样启动：npx agentkeystay setup",
    badName: "名称只能包含小写字母、数字和连字符。",
    step: (number, title) => `\n[${number}/2] ${title}\n`,
    number: "编号",

    account: "账号",

    createTitle: "创建服务",
    continueTitle: (origin) => `继续安装 ${origin}`,
    recoverTitle: (origin) => `恢复 ${origin}`,
    otherWorker: (name) => `账号里已有另一个名为 ${name} 的 Worker，请用 --name 换一个名称。`,
    exists: (origin) => `服务已经安装好了：${origin}\n如果 passkey 全部丢失，请加上 --recover。`,
    noService: (name) => `账号里没有名为 ${name} 的服务。`,
    remove: (count) => (count === 1 ? "清除唯一的 passkey？" : `清除全部 ${count} 个 passkey？`),
    unchanged: "没有做任何改动。",
    address: "服务地址。passkey 只在这个地址有效，以后不能更换。",
    freeName: "由你命名",
    addressNumber: "编号，或你的域名下的其他名称",
    badAddress: "这不是列表中的编号，也不是你在 Cloudflare 上的域名。",
    addressUsed: (host, worker) => `${host} 已被 Worker ${worker} 使用。`,
    subdomain: "为你所有的 workers.dev 地址取一个名称",
    author: "提交署名",
    name: "姓名",
    email: "在 GitHub 上验证过的邮箱",
    badIdentity: "请填写姓名和邮箱地址。",
    summary: (account, name, origin, author) =>
      `\n  账号    ${account}\n  Worker  ${name}\n  数据库  ${name}\n  地址    ${origin}\n  署名    ${author.name} <${author.email}>\n`,
    create: "创建这个服务？",
    notCreated: "没有创建任何内容。",
    leftover: (name) => `数据库 ${name} 里是一个已删除服务的记录，没有原来的 Worker 就无法使用。请在 Cloudflare 上删除这个数据库，或用 --name 换一个名称。`,
    databaseReady: "数据库已就绪",
    workerReady: "签名密钥和 Worker 已就绪",
    addressReady: "地址已生效",
    addressLate: "地址还没有响应，新地址可能需要几分钟才能生效。",
    notConnected: (host) => `无法连接 ${host}。如果它已有 DNS 记录，请先在 Cloudflare 上删除，再重新运行命令。`,
    noCleanup: "每日清理没有启用。",

    upgradeTitle: (origin) => `更新 ${origin}`,
    newer: "服务的版本比这个程序新，请运行：npx agentkeystay@latest upgrade",
    workerUpgraded: "Worker 已更新，密钥和设置都已保留",
    upgraded: (origin) => `\n完成。${origin} 已是最新版本。\n`,
    localUpgraded: "这台电脑上的签名程序已是最新版本。",

    done: (link) => `\n完成。请在一小时内打开这个链接注册 passkey，之后按页面操作。\n\n  ${link}\n`,
  },
};

export type Language = "en" | "zh";
const { AGENTKEYSTAY_LANG, LC_ALL, LC_MESSAGES, LANG } = process.env;
const system = AGENTKEYSTAY_LANG || LC_ALL || LC_MESSAGES || LANG || Intl.DateTimeFormat().resolvedOptions().locale;

export let text = en;
export const useLanguage = (language: Language): void => void (text = language === "zh" ? zh : en);
useLanguage(/^zh\b|^zh_/i.test(system) ? "zh" : "en");
