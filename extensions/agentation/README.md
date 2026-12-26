# agentation

Comment on anything on kb's screen, and copy the comments for an agent.
It hosts [Agentation](https://github.com/benjitaylor/agentation) 3.1.2 in
kb's page: the toolbar, the comment box, the markers and the copied text
are Agentation's own, unchanged.

- **Agentation** in ⌘K, or ⌘⇧F, puts the toolbar on the screen or takes it
  off. The browser remembers which.
- **Copy feedback from every page** in ⌘K copies the comments of every page
  you left one on, as one text.

What kb adds to it:

- **Two lines under each comment's heading** in the copied text: what drew
  the commented thing (the point it is drawn at and the contribution there),
  and the node it shows.

  ```
  ### 1. presentation
  **Drawn by:** ui.views layout.node
  **Node:** Pick a venue (01KZFW1A5BT06QS7V6X6EBQMZ4)
  ```

- **kb stays still while you comment.** A press on a canvas card moves and
  selects nothing, and what you type before the comment box is open goes
  into the box, not into the row you were on.
- **Its theme is kb's**, light or dark, as you change it.

**How it works.** Its page half contributes an overlay, two commands and a
key. Agentation is about 600 kB of the page half: it arrives with kb's page,
and none of its code runs until the toolbar is on. kb marks the boxes around
what each contribution draws and what shows a node; a press copies both marks
onto the pressed element, where Agentation reads them. kb's extension SDK
promises neither mark, so a kb that renames one leaves its line out. Over
plain `http`, where a browser lets a page copy less, the text is copied
without kb's lines, and "Copy feedback from every page" copies nothing.

**What it reaches.** No secrets and no writes: your graph stays as it is. No
network either, until you give a webhook's address in Agentation's own
settings: it then sends your comments there. It keeps your comments, and whether the toolbar is on, in this browser's
`localStorage`; Agentation drops a comment after seven days. As you copy, it
reads the text of the nodes you commented on. A trusted page half runs with
the page's power, so its manifest declares the `full` page tier, and it does
use it: Agentation reads the page's elements to name what you press.

**Author** popemkt.

**License.** This extension's own code is MIT (`LICENSE`). Agentation is
© 2026 Benji Taylor, under the
[PolyForm Shield License 1.0.0](https://polyformproject.org/licenses/shield/1.0.0),
which is not an open source licence: you may use it for anything but a
product that competes with it. Both libraries it runs on are here as npm
serves them, each beside its own licence, since kb installs no packages:

| File in `agentation/` | From | SHA-256 |
| --- | --- | --- |
| `vendor/agentation/index.mjs` | `agentation@3.1.2` | `1a4d069438c9f218d20eab31150e5c2b1c6ef05c526135bd10dd492950023b1e` |
| `vendor/agentation/index.d.mts` | `agentation@3.1.2` | `ad53930a48adf24d58dd40e6d469c2e54f8133c619e490af9a4a77e84c78b438` |
| `vendor/agentation/LICENSE` | `agentation@3.1.2` | `29eb64b5c188e2d6f739a8beadf09bcbb3a386bf78ae44e07343975331fd9775` |
| `vendor/react-dom/react-dom.production.js` | `react-dom@19.2.8` | `291e0682e8b69643e8e213b6bc13849527fdd97800fef587d5be7b4a8f6a58ca` |
| `vendor/react-dom/LICENSE` | `react-dom@19.2.8` | `da6d3703ed11cbe42bd212c725957c98da23cbff1998c05fa4b3d976d1a58e93` |
