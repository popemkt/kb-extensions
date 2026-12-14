import { Effect, declarationPlugin, definePlugin } from "kb-ext-sdk";
import { DockPoint, ViewPoint, provideView } from "kb-ext-sdk/page";
import { KittyExpenseRowView, KittyGroupView, declaration } from "./kitty/schema.ts";
import { ExpenseRow } from "./kitty/ui/ExpenseRow.tsx";
import { GroupPage } from "./kitty/ui/GroupPage.tsx";
import { KittyDock } from "./kitty/ui/KittyDock.tsx";
import { KittyDockIcon } from "./kitty/ui/icons.tsx";

export default definePlugin({
  name: declaration.name,
  apply: (ctx) =>
    Effect.all(
      [
        ctx.plugin(declarationPlugin(declaration)),
        ctx.contribute(
          ViewPoint,
          provideView(KittyGroupView, {
            placements: ["page", "inline"],
            sample: {},
            Component: GroupPage,
          }),
        ),
        ctx.contribute(
          ViewPoint,
          provideView(KittyExpenseRowView, {
            placements: ["row"],
            sample: {},
            Component: ExpenseRow,
          }),
        ),
        ctx.contribute(DockPoint, {
          id: "kitty",
          value: {
            order: 40,
            label: "Kitty",
            icon: KittyDockIcon,
            Component: KittyDock,
          },
        }),
      ],
      { discard: true },
    ),
});
