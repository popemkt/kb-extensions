import { Effect, declarationPlugin, definePlugin } from "kb-ext-sdk";
import {
  DockPoint,
  SidebarSectionPoint,
  ValueKindPoint,
  ViewPoint,
  provideValueKind,
  provideView,
} from "kb-ext-sdk/page";
import { KITTY_MONEY_TYPE_ID, KittyGroupView, declaration } from "./kitty/schema.ts";
import { GroupPage } from "./kitty/ui/GroupPage.tsx";
import { KittyDock } from "./kitty/ui/KittyDock.tsx";
import { KittySidebarSection } from "./kitty/ui/KittySidebarSection.tsx";
import { MONEY_VALUE_SPEC, MoneySurface } from "./kitty/ui/MoneySurface.tsx";
import { KittyDockIcon } from "./kitty/ui/icons.tsx";

export default definePlugin({
  name: declaration.name,
  apply: (ctx) =>
    Effect.all(
      [
        ctx.plugin(declarationPlugin(declaration)),
        ctx.contribute(
          ValueKindPoint,
          provideValueKind(KITTY_MONEY_TYPE_ID, {
            icon: "hash",
            spec: MONEY_VALUE_SPEC,
            Surface: MoneySurface,
          }),
        ),
        ctx.contribute(
          ViewPoint,
          provideView(KittyGroupView, {
            placements: ["page", "inline"],
            sample: {},
            Component: GroupPage,
          }),
        ),
        ctx.contribute(SidebarSectionPoint, {
          id: "section",
          value: {
            order: 50,
            Component: KittySidebarSection,
          },
        }),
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
