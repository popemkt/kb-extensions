# kb's extensions

kb's own extension marketplace, named `kb`. kb ships it: every store can
browse it under Settings → Extensions → Add extension, or with
`kb ext marketplace list`, before anything is installed.

| Extension | What it adds |
| --- | --- |
| [`binary-orbits`](extensions/binary-orbits) | Page-head backdrops: a spiral galaxy that answers the pointer and bursts on a click, and the classic binary orbit |
| [`link-to`](extensions/link-to) | "Link to a topic…" in the node menu: a command and a picker step written as data |
| [`rating`](extensions/rating) | A field type, stars: drawn as five stars, stored as a number, checked on every new value |
| [`outline-keys`](extensions/outline-keys) | Keys for the outline: Alt-↑/↓ move a row, and ⌘⇧S stars it |
| [`callout`](extensions/callout) | Rows tagged #callout drawn as a callout: a tinted box with a mark, around the row's own text |
| [`kitty`](extensions/kitty) | Shared group expenses with rules-first AI capture, receipt scan, audit trail, and minimal settle-up |
| [`agentation`](extensions/agentation) | Comment on anything on kb's screen, and copy the comments for an agent: hosts Agentation, which has [its own licence](extensions/agentation#agentation) |

## Samples

`samples/` holds a second marketplace, `kb-samples`. Its extensions
prove a kb contract rather than add something a person wants, and kb's
checks and recorded e2e runs use them:

| Sample | What it proves |
| --- | --- |
| [`plain-fields`](samples/plain-fields) | A replacement role: a field-row provider that replaces ui.field-editor through an approved manifest claim |
| [`quotes`](samples/quotes) | A declared point: it lists the quote sources contributed to it |
| [`quote-source`](samples/quote-source) | An independent contributor to the quotes point, which waits while its owner is absent |
| [`inbox-router`](samples/inbox-router) | A commit reaction: newly inbox-tagged nodes routed into an Inbox after their committing call |

```sh
kb ext marketplace add github:popemkt/kb-extensions/samples
```

## Install one

```sh
kb ext install binary-orbits
kb ext trust binary-orbits      # at a terminal: review, then answer y
```

kb ships this index pinned to one commit, which moves with each kb release;
`kb ext marketplace update kb` pins a newer one in a scope. A kb from
before it shipped the index adds it first with
`kb ext marketplace add github:popemkt/kb-extensions`. Installing an
extension never trusts it, and an untrusted extension runs no code. Backdrop
Studio lists it under **From plugins** as needing approval. Read its source,
then trust it with `kb ext trust` at a terminal. After that it appears in Backdrop
Studio under **From plugins**, and **Use as my page backdrop** puts it on a
page's head. `kb ext remove binary-orbits` takes it away. A page that chose it
falls back to the next choice.

Each entry in `kb-marketplace.json` is pinned to the full commit that last
changed its directory, so the marketplace serves exactly the bytes that
commit holds.

### Added as `popemkt`

This index was named `popemkt` until it became kb's own. A store that added
it under that name keeps running what it installed, but
`kb ext update <name>@popemkt` now refuses, because the index changed its
name. Move it over once:

```sh
kb ext marketplace remove popemkt
kb ext install <name>@kb         # for each extension installed from it
```

The bytes are the same, so trust holds, and the extension's nodes stay.

## Layout

```
kb-marketplace.json          the index: version 1, name "kb", one entry per extension
extensions/<name>/
  <name>.ts                  the server half (its declaration)
  <name>.page.tsx            the page half (its UI contributions), when it has one
  <name>/                    helpers both halves import
  README.md, LICENSE         kept with the install
samples/kb-marketplace.json  the samples index: version 1, name "kb-samples"
samples/<name>/              a sample, laid out as an extension is
fixtures/                    sources kb's recorded e2e runs install, in no index
scripts/check                the checks CI runs
```

## Checks

`scripts/check` runs kb's own gates over every extension:

1. Each index lists each directory of its own once (`extensions/`, `samples/`). On release, each extension must match its pinned commit exactly. In a pull request with an unchanged index, CI checks those pins against the base commit and tests the candidate from the pull request. Both paths reject uncommitted and untracked files inside extension directories.
2. `kb ext validate` admits all of them together in a scratch store. Each server
   half must import and its declaration must fold. Each page half must bundle.
   No two may clash.
3. Every extension typechecks against the SDK types that the same kb emits
   (`kb ext sdk --write`).

CI ([`.github/workflows/check.yml`](.github/workflows/check.yml)) runs it with
kb at a pinned commit. Locally, you need `bun`, `jq` and a kb checkout:

```sh
bun install
KB=/path/to/kb/bin/kb scripts/check
# To test a committed candidate before changing the index
KB=/path/to/kb/bin/kb PR_BASE=$(git merge-base HEAD origin/main) scripts/check
```

## Adding an extension

1. Add `extensions/<name>/`, laid out as above. Its declaration's `name` is
   `<name>`, and every id it declares is `<name>.<local id>`.
2. In its README, say what it adds, who wrote it, its license, and what it
   reaches: network, storage, kb data, and the page power it has once trusted.
3. Commit it. Then add its entry to `kb-marketplace.json`, pinned to that
   commit's full id, and commit the index.

MIT licensed, except a library an extension carries, which has its own licence beside it.
