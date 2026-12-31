# Contributing

Thank you for helping. You can write issues and pull requests in English or Chinese.

## Where help matters most

- Weaknesses or unclear parts in the [security model](docs/security.md)
- Opinions on the [open questions](docs/architecture.md#open-questions)
- Trying the pages and notifications on your devices and browsers

Report vulnerabilities privately. See [SECURITY.md](SECURITY.md).

## Before you write code

Open an issue first for anything larger than a small fix. Changes to grants, approval, signing or key handling always need an agreed design, because a small change there can remove a protection.

Password management, a hosted service and messaging between agents are outside the scope of the project.

## Commits

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/) in the form `type(scope): subject`. **The subject and body are in Chinese.** If you do not write Chinese, use English in the same form.

```text
fix(core): 拒绝同意已过期的申请

- 同意前重新核对申请的有效期，过期时返回明确的错误
- 审批页提示重新申请，避免停在无法完成的步骤
```

- **Type:** `feat`, `fix`, `perf`, `refactor`, `test`, `docs`, `build`, `ci` or `chore`.
- **Scope:** the part that changes, such as `core`, `webauthn`, `api`, `push`, `web`, `git`, `cli`, `docs` or `repo`.
- **Subject:** say what changes, without a full stop.
- **Body:** leave one blank line after the subject. Then list the changes and their purpose, one per line, each starting with `- `, with no blank lines between them. A small change that the subject fully explains needs no body.
- Write only facts that can be checked in the repository. Leave out internal task numbers, private discussions, ignored files, abandoned attempts and test counts.
- Do not add signatures, trailers, links or session IDs of tools, agents or models. This also applies to pull requests, code comments and documents.
- Mention an issue and thank its author once, in the commit that does the main work.

Before each commit, and before each amendment:

1. Keep it to one topic. Stage exact paths or hunks, not `git add -A` or `git add .`.
2. Run `git diff --cached --check` and read the whole staged diff. Leave out credentials, build output, local files and unrelated changes.
3. Save the message in a UTF-8 file without a BOM and commit with `git commit -S -F <file>`, or without `-S` if AgentKeyStay signs for you. Several `-m` options or escaped line breaks damage the layout.
4. Check the result with `git verify-commit HEAD` and `git show --stat HEAD`.

Every commit must be signed. If signing or verification fails, stop and find the cause. Do not disable signing or bypass hooks.

## Pull requests

- Name the branch `type/scope/description`, for example `fix/core/expired-request`.
- Give the pull request a title in the same form as a commit. It says what the pull request achieves as a whole.
- Keep each pull request to one topic and explain why the change is needed.
- Add tests. For security checks, include a test showing that the invalid case is refused.
- Update the documents that the change affects, as listed [below](#documents-to-keep-up-to-date).
- Report only checks that you ran. Leave the others open and say why.
- A change to the database is a new file in `migrations/`. The previous release has to keep working with it, because an upgrade changes the database first. Never edit a file that was released.
- Never include real tokens, keys, database IDs or private repository names, even in tests.

Rebase your branch on the latest `master` before review, and do not merge `master` into it. Maintainers merge with a merge commit titled `chore(merge): 合并<主题>分支`.

## Documents to keep up to date

A change is finished when these say the same as the code:

| When you change | Update |
| --- | --- |
| Anything that users will notice | [CHANGELOG.md](CHANGELOG.md) |
| A command or an option | The help in `cli/text.ts`, the list of commands in [Usage](docs/usage.md), and the [skill](skills/agentkeystay/SKILL.md) if agents use it |
| A rule, a default or a limit | [Usage](docs/usage.md), and the table in the [README](README.md) |
| What is protected, trusted or stored | [Security model](docs/security.md) |
| A type of request, a table, a format or a folder | [Architecture](docs/architecture.md) |
| Installation, upgrade or removal | [Getting started](docs/getting-started.md) |
| Colours, layout or words in the interface | [Design guide](docs/design.md), the samples in `scripts/samples.ts`, and the pictures of the README: `npm run pictures` |
| Commits, tests or the way we work | This file |

The README, everything in `docs/` and all interface text exist in English and Chinese, and both change together. If you can write only one, say so and a maintainer will help with the other.

## Build and test

You need Node.js 24 or later.

```bash
npm ci
npm test           # types, build and all tests
npm run preview    # every page with sample content
npm run dev        # the service with an empty database and invented GitHub answers
```

Interface text and pages follow the [design guide](docs/design.md).

## Releases

Only the owner releases. Nobody publishes from a computer.

1. Set the version in `package.json`, `package-lock.json` and the workflow example in both usage documents. Give the section in the [changelog](CHANGELOG.md) its version and the day of the release.
2. Push this commit to `master` and wait for the tests.
3. Run `git keystay tag vX.Y.Z` and approve it.

The tag starts [release.yml](.github/workflows/release.yml). It checks the signature of the tag, tests, builds, publishes to npm and writes the release notes. The package carries a statement about its origin that npm shows next to the version.

## Using AI tools

You may use coding agents. You are responsible for what you submit, so read and test it, and be ready to explain it.

## License

Contributions are accepted under the [Apache License 2.0](LICENSE), the same license as the project.
