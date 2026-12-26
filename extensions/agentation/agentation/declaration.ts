import { defineExtension, type KbNode } from "kb-ext-sdk";

/** The commands ⌘K offers, by their nodes: `agentation.<local id>`, in its own namespace. */
export const SWITCH = "agentation.switch";
export const COPY_EVERY_PAGE = "agentation.copy-every-page";

const command = (at: string, id: string, text: string): KbNode => ({
  id,
  text,
  props: { "sys.f.type": [{ t: "ref", v: "sys.command" }] },
  children: [],
  createdAt: at,
  updatedAt: at,
});

/** The declaration: its two commands, filed under its own node so they stay out of the outline's home. */
export const declaration = defineExtension({
  name: "agentation",
  label: "Agentation",
  seed: (at): readonly KbNode[] => [
    command(at, SWITCH, "Agentation"),
    command(at, COPY_EVERY_PAGE, "Copy feedback from every page"),
  ],
  files: { "sys.extension.agentation": [SWITCH, COPY_EVERY_PAGE] },
});
