# Security policy

## Supported versions

Only the latest version receives security fixes.

## Report a vulnerability

Please do not open a public issue.

1. Open the **Security** tab of this repository.
2. Choose **Report a vulnerability**.
3. Describe what an attacker can do, what access they need first, and how to reproduce it.

Do not include real tokens or private keys. 中文报告同样欢迎。

One person maintains this project in their spare time, so replies are on a best-effort basis. You will be told whether the report is accepted, and credited in the advisory if you wish. Please allow time for a fix before publishing details.

## In scope

- Getting a signature without a valid grant, or outside its repository, branch or lifetime
- Approving a request without the owner's passkey
- Reading the signing key, the GitHub App key or access tokens
- Making the service accept forged database records
- An approval page that shows something different from what is granted

## Not in scope

The following are [known limits](docs/security.md#known-limits):

- Attacks that require control of the owner's Cloudflare or GitHub account
- Signing on ordinary branches from a paired computer that is already compromised
- Flaws in the code that an agent commits

If you are unsure, report it privately anyway.
