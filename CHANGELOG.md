# Changelog

This file follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Releases use [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Changed

- The skill lets an agent pair a computer when you ask it to. Nothing is paired until you approve with your passkey, and an environment that will be thrown away still gets a grant for one task
- What you tell an agent counts more than the skill, so it can take over what it otherwise leaves to you. Approvals still need your passkey

## [0.2.0] - 2027-01-01

### Added

- The overview of a new service leads from the first passkey through GitHub and the first computer to the first signed commit, and shows the next step when you come back from another tab or a terminal
- A page with the keys of the service: what each one signs, whether it is on GitHub, and when it was last used
- The keys page adds, replaces and removes the keys of any number of Android apps, each for its own repository. The browser opens the keystore file, so its password never reaches the service. Every change needs a passkey, and the page asks before a different key takes the place of the one in use

### Changed

- The keys of Android apps are now stored in the database, encrypted with a secret that only the Worker has. Unlike the Git key, whoever can replace the code of the Worker can read them. A key that is already in the service keeps working where it is, until you add it on the keys page
- `agentkeystay android` no longer adds a key. With `--remove`, it takes the old key out of the variables at Cloudflare
- `setup`, `upgrade`, `android`, `pair` and `request` say that they need Node.js 24 instead of starting on an older version

## [0.1.2] - 2027-01-01

### Added

- npm shows the commit and the workflow that each version was built from. GitHub Actions now builds and publishes the package after the owner has approved the version tag

### Changed

- A shorter README with a picture of an approval

### Fixed

- The skill and the usage guide named `git keystay --help`, which Git answers itself. `git keystay` alone shows every command

## [0.1.1] - 2026-12-31

### Added

- `git keystay wait`, which ends as soon as the owner has answered a request. Agents run it in the background and go on by themselves after an approval

### Changed

- Waiting for an approval or a pairing goes on when the network is gone for a moment

## [0.1.0] - 2026-12-31

### Added

- Approval with passkeys, for single requests and for paired computers
- Another phone or computer is added with a QR code: it makes its own passkey, and a device that is signed in confirms it
- Passkeys have names: typed next to the QR code or taken from the device, numbered if two are alike, and changed in the settings at any time
- Pages that close themselves after a decision and offer to take it back
- Rules for all repositories or for any selection of them, grants that expire, and a switch that pauses all signing
- Management pages and command line in English and Chinese, pages for phones and computers with a light and a dark theme
- Connection to GitHub through a private app that you create and own
- Signing of commits, including merges, rebases, and the first commit of an empty repository
- Push tokens for a single repository, and signed tags that never replace an existing one
- `agentkeystay setup`, which creates the service in your Cloudflare account after you approve access in the browser, continues after an interruption, and recovers from lost passkeys
- `agentkeystay upgrade`, which replaces the code of a service and keeps its keys, settings and records
- `agentkeystay pair`, which sets up plain `git commit` on a computer, for all repositories or for the folders you name, and `agentkeystay unpair`, which puts the earlier Git settings back
- `git keystay`, which runs every command in a repository without `npx`
- `agentkeystay request` and `agentkeystay end` for temporary environments that should not be paired. With `--push`, `git push` works there as well, and one approval can cover several repositories
- `agentkeystay tag`, which publishes a signed tag on GitHub and adds it to the local repository
- `agentkeystay android`, which puts the key of an Android app into the service, and `agentkeystay apk`, which has a package signed in GitHub Actions for a signed tag
- `agentkeystay handoff`, with which an agent leaves its progress in a repository for the next one. A task can have a handoff of its own. The text is encrypted, earlier versions are kept, and nobody overwrites a version they have not read
- A skill that teaches agents to read and save handoffs, to handle approvals and to publish tags
- Commits by other people stay as they are on a paired computer, so that one global pairing fits repositories with another identity
- Browser notifications for requests from paired computers and, if you want them, from other environments
- Limits on how often someone who is not signed in can try
- Approval links only from the service that was asked, and a warning when other Git settings prevent signing
- Documentation in English and Chinese
