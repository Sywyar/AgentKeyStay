# 部署指南

[English](../getting-started.md) · 简体中文

AgentKeyStay 只需部署一次，装在你自己的 Cloudflare 账号里。之后[为每台电脑配对](usage.md#配对电脑)。

## 准备条件

| 项目 | 说明 |
| --- | --- |
| Cloudflare 账号 | 按 Workers 免费套餐的限额设计 |
| GitHub 账号 | 用于个人账号名下的仓库 |
| 两台支持 passkey 的设备 | 例如电脑加手机。只有一台也能用，但丢失后要[通过 Cloudflare 恢复](security.md#所有-passkey-都丢了) |
| Node.js 24+ | 用于运行命令和 Git 辅助程序 |
| Git 2.34+ 和 OpenSSH | Git 从 2.34 开始支持 SSH 签名 |

请先为这两个账号开启两步验证。谁控制了你的 Cloudflare 账号，谁就控制了签名服务。

## 1. 选好地址

passkey 只在注册时的地址上有效。以后更换地址，所有 passkey 都要重新注册。

- **免费地址**：`<名称>.<账号>.workers.dev`，不用准备。
- **自己的域名**：例如 `keys.example.com` 这样的子域名，需要已由 Cloudflare 管理。以后可能迁移服务时，建议选这种。

## 2. 部署

```bash
npx agentkeystay setup
```

请在可信的终端里亲自运行，不要交给 Agent，也不要在仓库文件夹里运行。命令会依次：

1. 在浏览器里打开 Cloudflare，申请访问你的账号，只包含必需的权限。你同意后，命令会自动继续。授权只留在内存里，不会显示或保存。
2. 询问服务地址，以及提交使用的姓名和邮箱，创建前列出全部内容请你确认。
3. 创建 D1 数据库和 Worker。
4. 在内存中生成 Ed25519 签名密钥，以不可导出的形式存入 Worker。私钥不会写入硬盘。
5. 撤销对 Cloudflare 的授权。即使撤销失败，授权也会在一小时内自动失效。
6. 显示一次性的安装链接。

命令中断后重新运行即可，它会从中断处继续，不会覆盖已有的服务。需要另外部署一套时（例如用于测试），加上 `--name`。

如果电脑上没有浏览器，例如通过 SSH 连接的电脑，可以在别处打开命令给出的链接。最后的页面在那里打不开，把它的地址粘贴到终端即可。

命令行会按系统语言显示中文或英文。需要指定时，把环境变量 `AGENTKEYSTAY_LANG` 设为 `zh` 或 `en`。

私钥没有备份。删除 Worker 后密钥随之消失，需要[换一把新的](security.md#更换签名密钥)。

## 3. 注册 passkey

打开安装链接，注册第一台设备。链接只能使用一次，一小时后过期，所以别人即使发现了地址，也无法抢先占用你的服务。

之后，概览页会列出剩下的步骤，直到签署第一个提交。在其他标签页或终端里完成一步后，回到页面就能看到下一步。

建议再[添加第二台设备](usage.md#使用多台设备)，例如手机。丢了其中一台，还能用另一台登录。

如果页面提示浏览器不支持，请换用新版 Chrome、Edge 或 Safari。聊天软件的内置浏览器大多不支持 passkey。这里不提供密码作为后备，因为 Agent 也能输入密码。

请尽量选用 Windows Hello、Touch ID、Face ID、手机或安全密钥。一直处于解锁状态的密码管理器[可能不会每次都询问](security.md#不同-passkey-的确认方式不同)。

## 4. 连接 GitHub

在概览页点**连接 GitHub**，页面会引导你完成三步：

1. **创建私有的 GitHub App**。应用归你所有，申请仓库内容的读写权限。工作流文件的权限可选。从 GitHub 跳转回来后，用 passkey 完成连接。
2. **选择仓库**。可以选一部分，也可以选全部，后者包括以后新建的仓库。之后随时可以在 GitHub 上修改，建议先用测试仓库试一试。
3. **添加公钥**。打开 [GitHub 的 SSH 密钥设置](https://github.com/settings/ssh/new)，类型选 **Signing Key**，粘贴页面上的公钥。提交所用的邮箱必须在你的 GitHub 账号中验证过。

## 5. 配对电脑并检查结果

从概览页复制命令，在终端里[配对电脑](usage.md#配对电脑)，然后在测试仓库里提交并推送一次。GitHub 上该提交旁边应显示 **Verified**。

## 6. 保护重要分支

为每个已连接仓库的默认分支，在 GitHub 上添加分支规则集（ruleset）。AgentKeyStay 决定签什么，GitHub 决定什么能推送，[两者缺一不可](security.md#推送由-github-控制)。私有仓库需要 GitHub 付费套餐才能使用这类规则。

## 更新

```bash
npx agentkeystay@latest upgrade
```

和 `setup` 一样，请亲自运行。你在浏览器里同意后，它会更新数据库、替换代码，然后撤销授权。签名密钥、passkey、已配对的电脑、规则和设置都会保留。如果 Cloudflare 无法全部保留，就会拒绝更新，旧版本继续运行。

部署时用了其他名称的，加上 `--name`。命令中断后重新运行即可。

这台电脑上的签名程序会一并更新。其他已配对的电脑请分别运行：

```bash
npx agentkeystay@latest upgrade --local
```

## 卸载

1. 在每台电脑上运行 `git keystay unpair`，恢复原来的 Git 设置。
2. 删除 GitHub App。
3. 在 Cloudflare 中删除 Worker 和 D1 数据库。**签名密钥会被永久销毁。**

GitHub 上的公钥可以保留。签名提交推送后，GitHub 会[保存验证记录](https://docs.github.com/en/authentication/managing-commit-signature-verification/about-commit-signature-verification#persistent-commit-signature-verification)，已经验证过的提交会一直显示 Verified。
