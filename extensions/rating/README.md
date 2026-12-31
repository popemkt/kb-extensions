# rating

A field type, **stars**: a field of it is drawn as five stars, and a press
on one sets it. It is the sample for a field type a family declares (kb's
DESIGN.md → Field types).

**How it works.** The declaration lists the type under kb's field types
(`FIELD_TYPE_OPTIONS`), and its option chooses the built-in type it stores
as, `number`. So kb's store, `kb set` and queries read a rating as a number,
and nothing in kb changes to hold one. It seeds one field of the type,
`rating`, which holds one value; pick "stars" as the type of any field of
your own and it is drawn the same way.

- The page half contributes the type's value kind (`provideValueKind`): a
  star as its glyph, five stars as its surface, and how a rating reads as
  text and back.
- The server and CLI check every new value of a stars field. Only whole
  numbers from 1 to 5 are accepted. An older invalid value can be removed
  or corrected and does not block edits to the rest of the note.

Update kb first. This version requires a server SDK with `validationChecks`.
An older kb stops Rating at load time. When Rating is off, a stars field
displays as a number and its values stay.

**What it reaches.** No network, storage or secrets. It seeds the stars
type and the `rating` field, and writes nothing on its own: the ratings you
set are written through kb's own `node.update`. The check looks up the type
of each field in the proposed edit.
Its page half runs with the page's power, so its manifest declares the
`full` page tier.

**Author** popemkt. **License** MIT.
