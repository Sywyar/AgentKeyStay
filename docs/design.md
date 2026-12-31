# Design guide

English · [简体中文](zh-CN/design.md)

Use this guide when you write interface text, add a page or describe AgentKeyStay elsewhere.

## Positioning

**AgentKeyStay is a signing service you host yourself. Coding agents can use your key, but they can never take it.**

The slogan is "Agents commit. The key stays." It says what the name means.

| Question | Answer |
| --- | --- |
| Who is it for? | Developers who let agents commit under their name, on their own computer or in a cloud sandbox |
| What changes for them? | Agents sign without holding the key. Routine work is not interrupted, and risky actions need a fingerprint |
| Why not a key file or a password manager? | A file can be copied. A password manager does not reach a cloud sandbox and cannot see which repository is being signed |
| What is it not? | A hosted service, a password manager, a code reviewer or a chat tool for agents |

## The idea behind the look

The name says it: the key stays. Think of the key rack at a hotel desk. The key hangs on its hook, and what leaves the desk is a tag that says what it is for and when it is due back.

- A request is a **tag** you are asked to hand out.
- A grant is a tag that is out, and the overview shows them hanging on a rail.
- The logo is a tag whose hole is a keyhole.

Do not add padlocks, shields, circuit patterns, robots or glowing effects.

## Colour

Colour tells you the risk before you read. The title always says it in words too, so nothing depends on colour alone.

| Role | Light | Dark | Use |
| --- | --- | --- | --- |
| Brass | `#E3A92A` with `#1B1A17` | `#D9A02C` with `#1B1A17` | The brand, and ordinary requests that wait for you |
| Wax red | `#A61E14` | `#C0372A` | Sensitive requests: tags, packages, workflows and first commits. Also paused signing |
| Verdigris | `#10756A` | `#1A8074` | Approved and paired. Never on a button |
| Grey | `#5F5C55` | `#57544D` | Expired, rejected or not found |
| Pale red | `#FBE9E6` with `#8A1B11` | `#3A1A16` with `#FFB3AA` | Warnings that must be read before approving |
| Ink | `#1B1A17` | `#F2F0EB` | Text, the rail and the main button |
| Ground | `#FFFFFF` | `#131210` | Page background |

Brass comes from old hotel keys and their tags. It stands apart from the blue that most security tools use, and with any type of colour blindness it stays distinct from the other three states.

- A waiting request is never green or blue, so that it does not look safe already.
- The approve button is ink, so that the brand colour does not invite a click. Sensitive requests have a wax red button.
- Pale red is only for warnings that matter. Labels that appear every time are plain. A rule that becomes risky when it is automatic gets a label of a few words as soon as you choose that, not a dialog.
- The style sheet names colours after their purpose, such as `--waiting` and `--risk`.

The page follows the system's light or dark setting. Text has a contrast of at least 4.5:1, which a test checks.

## Type and layout

- Use the system's own fonts. Pages load nothing from other sites.
- Pairing codes and commit IDs use a monospaced font.
- No text is smaller than 15 px. Grey is for details such as times, never for instructions.
- One screen asks for one decision. The code to compare comes first, then the facts, then the buttons.
- Pages work from 320 px wide. Buttons are at least 44 px high.
- Management pages have one kind of card: a heading, and under it rows with an icon, the content and the action on the right. Do not add other boxes for lists, forms or settings.
- Until a service has signed its first commit, the overview only lists the steps of the installation. Finished ones are ticked, and only the next one has the main button. Requests that wait for you and live grants are still shown.
- An outline means that something can be pressed. A filled shape is a label.
- A brass bar on the left marks what needs the owner. The same row then has the main button. Other rows have plain ones.
- One thing appears once. A device that is open right now has its own row and is not in the list below it.
- Times are short: "today, 3:07 PM", and the year only when it is another one.
- Movement is limited to the tag settling when a page opens, and is off when the system asks for less motion.

## Show, do not explain

A page has no introductions, hints or footnotes. If something needs a sentence to be understood, change how it is shown.

| To say | Show |
| --- | --- |
| Which name and email end up in commits, and whether they are Verified | A commit as GitHub lists it, with its badge |
| What an agent gets and does not get | One label for each ability, with the missing ones struck through |
| What an app may do | A table of permissions with switches |
| What to enter on another site | The same fields, with the names they have there |
| That a choice is not possible | The choice, disabled |
| That something is missing | An empty place for it, or a tile that names the next action |
| What a button will do | A question that names the effect: "Stop every agent from signing?" |

Explanations appear in one case only: something went wrong or needs attention now. They stand next to the action that solves it.

## Voice

Calm, exact and brief. Write for someone who was interrupted and has ten seconds.

| Do | Avoid |
| --- | --- |
| Name the action: "Approve with passkey", "Revoke" | "OK", "Confirm", "Submit" |
| After a failure, say what stays the same: "Nothing changed" | Leaving people to wonder what was lost |
| Mark what is not verified: "The agent says · Not verified" | Repeating an agent's words as fact |
| Say what to do next: "Pairing expired. Run the command again" | Error codes and "Something went wrong" |
| State limits plainly: "Signing is paused" | "100% secure", "military-grade", alarm for its own sake |

Use one word for one thing:

| English | 中文 | Meaning |
| --- | --- | --- |
| Request | 申请 | An agent asks for access |
| Grant | 授权 | Access that was given, until it ends |
| Approve, reject | 同意、拒绝 | Your answer to a request |
| Revoke | 撤销 | End a grant early |
| Pause | 暂停 | Stop all signing |
| Paired computer | 已配对的电脑 | A computer you trust for ordinary branches |
| Temporary environment | 临时环境 | A place that is not paired, such as a cloud sandbox |
| Handoff | 交接 | The text in which one agent leaves its progress for the next |

Write both languages from the meaning. Do not translate word for word.

## Rules for pages

- Loosening access needs a new passkey check. Tightening it, such as revoking or pausing, needs only a signed-in session. What only the owner's own files can bring back, such as the key of an app, needs the passkey for removal as well.
- After a decision, the page offers to take it back and then closes itself. Any click stops that.
- Text from an agent or a repository is always shown as plain text, with a mark that it is not verified.
- Notifications never contain a repository name or an approve button.
- Pages have no third-party scripts, fonts, analytics or inline code.

To see every page with sample content, run `npm run preview`.
