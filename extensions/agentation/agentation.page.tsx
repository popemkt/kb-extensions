import { Suspense, lazy } from "react";
import { Effect, declarationPlugin, definePlugin } from "kb-ext-sdk";
import {
  CommandPoint,
  KeybindingPoint,
  OverlayPoint,
  provideKeybinding,
  type Command,
} from "kb-ext-sdk/page";
import { COPY_EVERY_PAGE, SWITCH, declaration } from "./agentation/declaration.ts";
import { toggle, useSwitched } from "./agentation/switched.ts";

/** Agentation runs none of its code until it is first switched on: it wraps the page's timers as it loads. */
const Toolbar = lazy(() => import("./agentation/toolbar.tsx"));

function Overlay() {
  return useSwitched() ? (
    <Suspense fallback={null}>
      <Toolbar />
    </Suspense>
  ) : null;
}

const command = (id: string, run: Command["run"]) => ({
  id: id.slice(declaration.name.length + 1),
  value: { id, menu: { where: "global" }, run } satisfies Command,
});

/** The page half: the toolbar while it is on, and the commands and key for it. */
export default definePlugin({
  name: declaration.name,
  apply: (ctx) =>
    Effect.all(
      [
        ctx.plugin(declarationPlugin(declaration)),
        ctx.contribute(OverlayPoint, { id: "toolbar", value: { order: 90, Component: Overlay } }),
        ctx.contribute(CommandPoint, command(SWITCH, toggle)),
        ctx.contribute(
          CommandPoint,
          command(COPY_EVERY_PAGE, async () => {
            const { copyEveryPage } = await import("./agentation/copy.ts");
            await copyEveryPage();
          }),
        ),
        // Agentation's own chord for it. Its own listener is off (`toolbar.tsx`).
        ctx.contribute(
          KeybindingPoint,
          provideKeybinding("switch", {
            context: "core.page",
            chord: "Mod-Shift-f",
            run: { command: SWITCH },
          }),
        ),
      ],
      { discard: true },
    ),
});
