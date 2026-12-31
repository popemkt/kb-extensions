# Kitty

Shared group expenses stored as plain kb nodes and settled in the fewest transfers. Say what happened in a sentence or drop a receipt photo; Kitty drafts the expense, and a person confirms it. **Kitty never writes to the ledger without a person's confirm.**

Author: `popemkt` · License: `MIT`

## What it adds

- **Six seeded tags** (and their fields & views):
  - `#kitty-group` — group name, dates, base currency, members (`#kitty-member` refs); opens directly in the Kitty Group page (`tagDefaultViews`).
  - `#kitty-member` — member name, optional `kb person id` (claimed on the group page from `currentPerson().id`), optional payment handle.
  - `#kitty-expense` — description, date, integer minor-unit amount in base currency, original amount & currency, FX rate / date / source, payer, category, capture source (`chat`, `scan`, `voice`, `settle-up`), kind (`expense` or `transfer`), status (`draft` or `confirmed`), voided flag, receipt asset path, created by; renders as a standard kb row in outlines with bookkeeping fields hidden via `sys.f.show`.
  - `#kitty-share` — child of `#kitty-expense` holding member ref, weight or exact amount, and computed integer minor-unit share.
  - `#kitty-item` — child of `#kitty-expense` for receipt lines (seeded data model in MVP; per-item split is Next).
  - `#kitty-edit` — immutable audit child of `#kitty-expense` recording who, when, via (`agent`, `person`, `settle-up`), per-field `old → new` diff, prompt, and kind (`edit`, `revert`, `void`, `restore`).
- **Settings on `sys.extension.kitty`**: default currency, AI toggle (`Use AI for drafts and ledger questions`), and optional Frankfurter ECB FX prefill toggle (`Prefill FX rates from Frankfurter (ECB)`).
- **Server actions**:
  - Open to agents (`mode: read`): `ext.kitty.draft` (also open to paired `capture-device` callers), `ext.kitty.ask`, `ext.kitty.whoami`.
  - Approval required (`mode: write, approval: required`): `ext.kitty.add`, `ext.kitty.edit`, `ext.kitty.revert`, `ext.kitty.void`, `ext.kitty.restore`, `ext.kitty.settle`.
  - Person only (`mode: write, callers: ["person"]`): `ext.kitty.claim`, `ext.kitty.unclaim`.
- **Ledger check** (`kitty.ledger-integrity`) validates amounts and rates when they change. A confirmed expense stays in its group. Changing its details or shares requires a new `#kitty-edit` row in the same write. A new or changed split must add up to the expense. Edit records stay intact. Personal notes under ledger rows remain editable even when an older amount is invalid.
- **Ledger locks** protect the text, tags and placement of expenses, shares and edit records, and the values Kitty audits, even if Kitty cannot load. Use Kitty to change the split, payer, date, amount or category. The locks also cover stored drafts. You can correct a receipt, its items and the capture source by hand, rename a member or group, and add your own fields and notes.
- **Removing someone from a split** records their share in the edit history. Repairing duplicate shares keeps the row that names the expense it sits under. With Trash on, removed rows keep their fields and notes in Trash. Restoring one brings back a plain note. With Trash off, a row with personal text, fields, tags or children stays under the expense as a note. Shares already in Trash from earlier versions stay protected when you empty Trash.
- **Undo** takes back the newest expense edit. In **Edits**, choose **Go back to before this** to preview the total, split and any change of payer. Confirm once to take back that edit and all later expense edits. Kitty records the return as one edit you can undo. If the values already match, Kitty tells you and writes nothing. Voids and restores stay visible in Edits and never count toward a return. Member links stay as they are. Kitty restores the recorded order, weights and amounts even after emptying Trash. For older records without amounts, it divides the total using the weights at that step. Scripts can still call `ext.kitty.revert` with `expenseId` and `editId`. Pass `latestEditId` to prevent a return across unseen edits.
- **Member links** are locked to Kitty. Use **Not me** to undo a claim. To put a link back, claim the member again. Clear a link before deleting its member. Switching off Kitty leaves the lock in place.
- **Page UI**:
  - Sidebar (`SidebarSectionPoint`): a **Kitty** section listing the store's `#kitty-group` nodes by name (live as groups are added, renamed, or deleted), opening each group in the node's default view (Kitty's group view by default, unless overridden), with a short empty state to create a `#kitty-group`.
  - Desktop (Look B): follows kb's design system tokens (`--background`, `--foreground`, `--primary`, `--radius`, hairlines), with the `#kitty-group` page (balances diverging bar, fewest-transfer settle-up with Mark paid + Undo, sentence search with live preview & removable filter chips, day-grouped sortable ledger, inline expense detail & edit timeline) and the right-edge Kitty dock (`DockPoint`).
  - Phone (`<= 720px`, tested down to `360px`, Look A): responsive pocket-ledger layout with monospaced figures, debts in brackets, highlighter on proposals, `Chat / Ledger / Balances` tabs, detail as a slide-in sheet, and 44 px touch targets.

## Install and trust

Update kb to **protocol 21 or newer** before updating Kitty. Check with `kb --version --json`. Kitty needs the server's `validationChecks` support to protect the ledger. Updating and trusting Kitty keeps existing links.

```sh
kb ext install kitty@kb
kb ext trust kitty      # review the source and manifest, then confirm
```

Installing never trusts an extension, and an untrusted extension runs no code and seeds no tags. Any update changes the digest and asks for review again.

## Shared server and identity

In v1, a group shares one kb store hosted behind `tailscale serve` (or another configured kb identity provider, see kb's `docs/identity-providers.md`). Each request carries a verified person via `currentPerson()`. On a group page, Kitty shows **"Which one is you?"** until you claim an unclaimed `#kitty-member` (storing `person.id`) or add yourself via **"Someone new"**; a member with the same name as you is not enough. **"Not me"** removes your own link and brings the question back. On a local `kb ui` without a configured identity provider (`provider: "local"`), Kitty treats the session as having no cross-device identity, hides the prompt, refuses `claim`/`unclaim`, and goes by name, then by the first member.

## AI-off and offline behaviour

- Typed lines parse locally with rules first (amounts, currency signs/codes, payer, `except` / `for` / `with`, ratio splits like `2:1 Ana/Bo`, categories) in well under 100 ms.
- When `ext.agent.complete` is unavailable (CLI, `kb mcp`, or AI switched off in settings), Kitty checks `actionAvailable("ext.agent.complete")` and shows **AI off** rather than failing. MCP agents can draft structured payloads themselves and call `ext.kitty.draft`.
- "Ask the ledger" (`ext.kitty.ask`) always computes numbers from kb nodes — never from the model.
- Multi-currency drafts optionally fetch ECB reference rates for the expense date from Frankfurter (`https://api.frankfurter.dev`, no API key). Offline or on error, Kitty falls back to the last rate used for that currency pair in the group or to manual entry on the draft card, and never blocks Add. Every expense stores its original amount, original currency, rate, rate date, and FX source (`frankfurter`, `group-last`, `manual`, or `same-currency`).

## What it reaches and data-protection limits

- **Network**: `api.frankfurter.dev` (optional ECB reference FX rates; no secrets/keys). AI completions go through kb's own `ext.agent.complete` action, never a direct model client.
- **Storage**: none outside kb's graph (receipt photos are stored via kb's `asset.upload`).
- **Secrets**: none.
- **Page power**: `full` (standard for kb extension page halves today).
- **Read-control limit**: kb currently has no per-node read control, so anyone who can reach the shared `kb ui` server can read the entire store, including the ledger. Ledger mutations require approval (`approval: required`), `ext.kitty.claim` and `ext.kitty.unclaim` are person-only (`callers: ["person"]`) with no separate approval, and the ledger check runs on the server and CLI while Kitty is trusted and enabled. A whole-store backup restore and an offline Git merge bypass these checks.
