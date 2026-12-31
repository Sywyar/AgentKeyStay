# Architecture

English · [简体中文](zh-CN/architecture.md)

## Components

```mermaid
flowchart LR
    subgraph Computer or sandbox
        A[Agent] --> Git --> H[Git helper]
    end
    subgraph Your Cloudflare account
        W[Worker] --> K[Signing key]
        W --> D[(D1 database)]
    end
    B[Your browser] -->|passkey| W
    H -->|request, sign| W
    W -->|check, get token| GH[GitHub]
    Git -->|push| GH
```

| Component | Role |
| --- | --- |
| Worker | Checks requests, applies rules, signs, and serves the approval and management pages |
| Signing key | An Ed25519 key for Git, bound to the Worker as a non-extractable `CryptoKey` |
| D1 database | Requests, grants, rules, paired computers, passkeys, push subscriptions, the log, and encrypted: handoffs, the keys of Android apps and the key of the GitHub App |
| Git helper | Part of the command line, connected through Git's `gpg.ssh.program` setting. Sends a commit to be signed and verifies the signature it gets back |
| GitHub App | Lets the Worker read repositories and issue short-lived push tokens |

## Life of a request

1. **Request.** The client generates a random token and sends only its digest, along with the repository, branch, permissions and duration. A paired computer also proves its identity.
2. **Check.** The Worker reads the repository and branch from GitHub instead of trusting what the client says about them.
3. **Decide.** The rules answer *automatic*, *ask* or *refuse*. If the answer is *ask*, the client gets a link and a pairing code.
4. **Approve.** The passkey challenge combines a random value with a digest of the request. The Worker verifies the address, user verification, signature and request before it accepts.
5. **Grant.** The Worker stores the grant with an authentication code. From here the client's token is valid.
6. **Use.** For each commit, the Worker checks the grant, the parent commit and the identity, then signs. It records the signature before returning it.
7. **End.** The grant ends when the client ends it, you revoke it or it expires.

If a reply is lost, the client can send the same request or commit again and receives the same answer.

## Request types

Every request has a type, and new ones can be added without changing the flow above. A type defines five things:

| Part | Example: sign on a branch |
| --- | --- |
| Validation | The repository belongs to the owner and the GitHub App can access it |
| Display | Repository, branch, its latest commit, permissions and duration |
| Default rule | Automatic on ordinary branches of a paired computer |
| Execution | Sign a commit that follows a known parent |
| Ending | Refuse further signatures and push tokens |

Types:

| Type | Allows |
| --- | --- |
| `git.branch` | Signing on one branch, with optional access to push, workflows and handoffs. One request can name a branch in each of up to 10 repositories |
| `git.initial` | One commit without a parent in an empty repository |
| `git.tag` | One signed tag on one commit that is already on GitHub |
| `android.package` | One signature for one Android package |
| `handoff` | Reading and saving all handoffs of one repository |

## Integrity of stored records

Everything that affects a decision is stored as a sealed record: requests, grants, rules, paired computers, passkeys, links for new devices, sessions, settings, the GitHub connection, the keys of Android apps and the list of signed commits. Each record carries an HMAC made with a Worker secret that is not in the database. It covers the record type, ID, version, lookup value, expiry and content, so a record cannot be edited or reused as another kind. A record that fails the check is treated as missing and logged.

Updates succeed only if the stored version is still the one that was read. This does not detect a complete older copy being restored, which is listed under [known limits](security.md#database-write-access-can-still-cause-harm).

Deleting every passkey from the database does not open setup again. That needs the one-time setup code, whose digest is a Worker secret.

## Confirming a change

Approving a request, pairing a computer, changing a rule, adding or removing a passkey, changing the key of an Android app, connecting GitHub and resuming after a pause all use the same steps:

1. The page asks the Worker to prepare the change. The Worker stores it for five minutes and returns a challenge derived from a random value and the exact content.
2. The browser asks for the passkey and signs the challenge.
3. The Worker reads the content again. If anything has changed since step 1, it refuses. Otherwise it verifies the passkey and applies the change once.

Changes that only reduce access, such as revoking, removing a computer or pausing, need a signed-in session but no new passkey check. Removing the key of an app is the exception, because only the owner's keystore file can bring it back. The same goes for renaming a passkey. Rejecting a request needs neither.

## Adding a device

A new device has no passkey that could confirm anything, so two devices take part:

1. The signed-in page asks for a link. Its code is behind the `#`, so it does not reach any log, and the database holds only a digest. A new link ends the one before.
2. The new device sends the code and gets a challenge to make a passkey with. The name that the owner has typed next to the link comes along, for the password manager. The Worker verifies the answer and keeps the public key aside, together with a pairing code. It gives the new device a token.
3. The signed-in page shows the pairing code. The owner confirms as described above, and the challenge covers the public key and the code. Only the session that asked for the link can do this.
4. The passkey becomes valid. With its token, the new device gets a session, once.

Every passkey gets a user ID of its own. Password managers keep one passkey for each user ID and sync it, so with a shared one, the new passkey would replace the one that has to confirm it.

An answer to such a link has a type of its own, so it cannot be turned in where a signed-in owner registers a passkey.

## Notifications

The Worker sends browser notifications directly to the push service that each browser names, using the Web Push standard. There is no service of our own in between. Messages are encrypted for the browser and expire with the request. Only the addresses of known push services are accepted, so a subscription cannot make the Worker call another server.

One message format serves all browsers: Safari can show it by itself, and a small service worker shows it elsewhere. The service worker does not cache pages, so an approval page always comes from the Worker.

## Connecting GitHub

The owner creates a private GitHub App from a form on the management page. GitHub sends the browser back with a one-time code. The Worker accepts the code only together with a value that it showed to the signed-in owner before, and only after a passkey check. It then trades the code for the app's private key and stores the key encrypted.

For every check, the Worker requests a GitHub token for exactly one repository, with read access only, and gives it back afterwards. A push token is requested only for a grant that allows pushing. If the grant ends in the meantime, the token is revoked instead of being handed out. Tags are created by the Worker itself, so a tag grant never comes with a token.

## Signing rules

A commit is signed only if:

- It is a plain, unsigned commit object with one or two parents, or none for `git.initial`
- Its first parent is known: already on a branch of the repository on GitHub, or signed for the same repository by the service within the last 30 days
- The second parent of a merge is known in the same way, or is at least a commit that GitHub returns for the repository, such as the head of a pull request from a fork
- For `git.initial`, the repository is still empty on GitHub
- Author and committer match the owner's name and email
- The message is valid UTF-8 without control characters
- The grant is valid when signing starts and again when the signature is recorded

The parent rule allows new local branches, rebasing and work that continues after a grant expires. The Worker must confirm that the parent is reachable from a branch, not only that GitHub returns it, because GitHub also returns commits that exist only in a fork.

The Worker sees only the commit itself. When a merge brings in local commits that are not on GitHub yet, the client checks that each of them is signed, and refuses if Git cannot list them. It also checks that the signature it receives belongs to the expected key and to exactly this commit.

## Android packages

A workflow run asks with a statement that GitHub has signed for it (OpenID Connect). It counts like a paired computer, but only for this type, and only for apps that you have assigned to its repository. The Worker accepts it if:

- The statement is addressed to this service and has not expired
- The run belongs to a tag, the code, the workflow file and a reusable workflow, if the job is in one, all come from the tagged commit, and the machine is hosted by GitHub
- The tag object carries a signature by the service's own Git key, for exactly this tag and commit, and the service has a record of signing it for this repository
- The commit is still on a branch of the repository

Android signs a digest that is made from the digests of every megabyte of the file. The client therefore sends these digests, the file's directory and only the part that contains the manifest. The Worker calculates the digest of the whole file itself, so the manifest it reads belongs to the package that is signed. It finds the key by the application ID, and checks the version, the minimum Android version and that this is not a debug build. A manifest that could be read in two ways, for example with a different text and typed value, is refused.

After the approval, the Worker builds the data to sign from the stored digest and its own certificate, and returns only the signature. The client checks it and puts it into the file as APK Signature Scheme v3. The entries of the file do not change.

A Worker cannot change its own variables, so the keys of apps are records in the database. The owner chooses a PKCS #12 keystore on the keys page, and the browser opens it with Web Crypto. Only the chosen key and its certificate are sent. What waits for a passkey is stored in the meantime, so the Worker first encrypts the key with AES-256-GCM and its secret `VAULT_KEY`, tied to the application ID and the certificate, and the change that the owner then confirms contains only the encrypted key. The app is tied to the number of its repository, which stays the same when the repository is renamed.

To sign, the runtime decrypts and imports the key in one step (`unwrapKey`), so the code of the Worker only gets an object that can sign but cannot be exported. This object is used again while the instance of the Worker lives. Every request still reads the record first, so a replaced or removed key has no effect any more. The key is also opened before the owner is asked: a key that cannot be used is reported at once, and not after the approval.

Until version 0.1.2, one app could have its key in the variables of the Worker. Such a key still works. A record for the same application ID takes its place, and `android --remove` deletes it.

## Handoffs

Each version is a row of its own, with the ID of the repository on GitHub, a name and a version number as its key. A renamed repository therefore keeps its handoffs. The main one has the name `main`. The text is encrypted with AES-GCM and the Worker secret that also protects the key of the GitHub App. Repository, name, version, author, whether the author was paired, and time are part of the encryption, so a row that was changed or moved does not open.

The client sends the number of the version that it has read last. The Worker refuses to save if there is a newer one. If two agents save at the same time, both get the same number, and the database accepts only one of them. Saving the same text again changes nothing, so a call can be repeated when its answer was lost.

The client keeps the number of the last version it has read of each handoff inside the `.git` folder, separately for each worktree. Old versions are removed when a new one is saved and once a day.

## Versions

The Worker has a variable `VERSION` with the version of the program that deployed it. An older program refuses to replace a newer service. The variable `NAME` is the name of the service in Cloudflare and is only used in commands that the pages show. The tables are changed before the code is replaced, so every change has to work with the previous version of the code as well. Files in `migrations/` are never edited once they are released.

## Layout

| Path | Contents |
| --- | --- |
| `src/core/` | Requests, rules, grants, record integrity and the log |
| `src/webauthn/` | Passkey checks |
| `src/api/` | HTTP interface for agents and pages |
| `src/push/` | Browser notifications |
| `src/web/` | Approval, management and setup pages |
| `src/git/` | Git request types, commit and tag formats, GitHub App |
| `src/android/` | Android packages: format, manifest, keys and keystores, and the identity of a workflow run |
| `src/handoff/` | Handoffs: versions, encryption and limits |
| `cli/` | The program that Git starts to sign and to push, and the commands `setup`, `upgrade`, `android`, `pair`, `unpair`, `request`, `tag`, `handoff`, `apk` and `end` |
| `skills/` | What agents need to know, in the open Agent Skills format |
| `migrations/` | Database changes |

`src/core/` must not depend on `src/git/`, `src/android/` or `src/handoff/`. A test enforces this.

## Open questions

- **Free plan.** The plan allows 10 ms of CPU time per request. In trials on that plan, most requests took 1 to 5 ms, but some that check a passkey, sign or ask GitHub took more than 10 ms, at most 40 ms. None was stopped. Since then, the token that identifies the app to GitHub is kept in memory for a few minutes, because signing it was the most expensive step. The first request after a pause still has to sign it. For an Android package, the signature itself takes the most time: on a desktop computer about 1 ms with an RSA key of 2048 bits, and 4 to 6 ms with 4096 bits. Opening the key adds 0.1 to 0.2 ms. This has not been measured at Cloudflare yet. If Cloudflare stops a request, the client repeats it, and the result is the same.
- **Organization repositories.** The data model separates the signer from the repository owner, but the rules for shared repositories are undecided.
- **Independent log.** Copying the log to a place outside the Cloudflare account would help after an account is compromised.
