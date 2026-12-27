import {
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
} from "react";
import { invokeAction, type MatchedRoute } from "kb-ext-sdk/page";
import { KITTY_TAGS } from "../schema.ts";
import { useKittyGroupsState } from "./hooks.ts";
import { KittyDockIcon, PlusIcon } from "./icons.tsx";
import {
  VISIBLE_GROUP_LIMIT,
  activeNodeIdFromRoute,
  handleSidebarSectionKeyDown,
  navigateToNode,
  visibleSidebarGroups,
} from "./sidebar.ts";

const KITTY_SIDEBAR_STYLE_ID = "kitty-sidebar-styles";

function ensureSidebarStyles(): void {
  if (typeof document === "undefined" || document.head === null) return;
  let el = document.getElementById(KITTY_SIDEBAR_STYLE_ID);
  if (el === null) {
    el = document.createElement("style");
    el.id = KITTY_SIDEBAR_STYLE_ID;
    document.head.appendChild(el);
  }
  if (el.textContent !== KITTY_SIDEBAR_STYLES) {
    el.textContent = KITTY_SIDEBAR_STYLES;
  }
}

/**
 * Scoped sidebar styles mirroring kb's `SidebarSection` and `SidebarRow`
 * (`packages/kit/ui-sdk/src/components/sidebar-row.tsx`) using kb's own
 * semantic CSS custom properties so the section matches light, dark, custom
 * design systems, density, and forced colors without hardcoded inks.
 */
const KITTY_SIDEBAR_STYLES = `
.kitty-sb {
  margin-bottom: 12px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-family: var(--font-sans, var(--app-font, Inter, system-ui, -apple-system, sans-serif));
}

.kitty-sb-row {
  display: flex;
  width: 100%;
  min-width: 0;
  align-items: center;
  gap: 8px;
  border: 0;
  border-radius: calc(var(--radius, 8px) - 2px);
  background: transparent;
  padding: 4px 8px;
  text-align: left;
  font-family: inherit;
  font-size: var(--type-meta, 12px);
  line-height: 1.4;
  color: var(--muted-foreground);
  cursor: pointer;
  transition: background-color 100ms ease, color 100ms ease;
}

.kitty-sb-row:hover {
  background-color: color-mix(in oklab, var(--foreground) 4%, transparent);
  color: var(--foreground);
}

.kitty-sb-row[data-indented="true"] {
  padding-left: 28px;
}

.kitty-sb-row[data-muted="true"] {
  color: var(--faint-foreground);
}

.kitty-sb-row[data-muted="true"]:hover {
  background-color: color-mix(in oklab, var(--foreground) 3%, transparent);
  color: var(--muted-foreground);
}

.kitty-sb-row[data-active="true"] {
  background-color: color-mix(in oklab, var(--foreground) 8%, transparent);
  color: var(--foreground);
}

.kitty-sb-row[data-active="true"]:hover {
  background-color: color-mix(in oklab, var(--foreground) 8%, transparent);
  color: var(--foreground);
}

.kitty-sb-row:disabled {
  opacity: 0.6;
  cursor: default;
}

.kitty-sb-row:focus-visible {
  outline: 2px solid var(--ring, var(--primary));
  outline-offset: -2px;
}

.kitty-sb-icon {
  display: flex;
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
}

.kitty-sb-label {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.kitty-sb-meta {
  flex-shrink: 0;
  font-size: var(--type-label, 11px);
  color: var(--faint-foreground);
  font-variant-numeric: tabular-nums;
}

.kitty-sb-chevron {
  display: flex;
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  color: var(--faint-foreground);
  transition: transform 120ms ease;
}

.kitty-sb-chevron[data-open="true"] {
  transform: rotate(90deg);
}

.kitty-sb-empty {
  margin: 0;
  padding: 4px 8px 2px 28px;
  font-size: var(--type-label, 11px);
  line-height: 1.45;
  color: var(--faint-foreground);
}

.kitty-sb-error {
  margin: 0;
  padding: 2px 8px 2px 28px;
  font-size: var(--type-label, 11px);
  line-height: 1.4;
  color: var(--destructive);
}

@media (pointer: coarse), (max-width: 720px) {
  .kitty-sb-row {
    min-height: 36px;
    padding-top: 6px;
    padding-bottom: 6px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .kitty-sb-row,
  .kitty-sb-chevron {
    transition: none;
  }
}
`;

function ChevronRightSmall() {
  return (
    <svg
      width={11}
      height={11}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6 3.5L10.5 8L6 12.5" />
    </svg>
  );
}

export function KittySidebarSection({ route }: { readonly route: MatchedRoute | null }) {
  const { groups, loaded } = useKittyGroupsState();
  const [expanded, setExpanded] = useState(true);
  const [showAll, setShowAll] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const sectionRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    ensureSidebarStyles();
  }, []);

  const activeId = activeNodeIdFromRoute(route);
  const { visible, hiddenCount, expanded: showingAll } = visibleSidebarGroups(
    groups,
    activeId,
    showAll,
    VISIBLE_GROUP_LIMIT,
  );

  const onToggleSection = (event: MouseEvent<HTMLButtonElement>) => {
    // Keep narrow/phone floating sidebar open when collapsing or expanding.
    event.stopPropagation();
    setExpanded((prev) => !prev);
  };

  const onOpenGroup = (id: string, event: MouseEvent<HTMLButtonElement>) => {
    // Let clicks bubble to kb's Sidebar so the floating overlay closes on phone width.
    navigateToNode(id, event.metaKey || event.ctrlKey);
  };

  const onCreateGroup = async () => {
    if (creating) return;
    setCreating(true);
    setCreateError(null);
    try {
      const receipt = await invokeAction("node.add", {
        text: "New group",
        parent: null,
        tags: [KITTY_TAGS.group],
      });
      if (receipt.status !== "succeeded") {
        setCreateError(receipt.message || "Could not create group");
        return;
      }
      const createdId = (receipt.output as { readonly id?: unknown } | null)?.id;
      if (typeof createdId === "string" && createdId.length > 0) {
        navigateToNode(createdId);
      }
    } finally {
      setCreating(false);
    }
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    handleSidebarSectionKeyDown(event.nativeEvent, sectionRef.current);
  };

  return (
    <div
      ref={sectionRef}
      className="kitty-sb"
      role="group"
      aria-label="Kitty"
      data-kitty-sidebar="true"
      onKeyDown={onKeyDown}
    >
      <button
        type="button"
        className="kitty-sb-row"
        aria-expanded={expanded}
        onClick={onToggleSection}
        title="Kitty"
        data-kitty-sidebar-toggle="true"
      >
        <span className="kitty-sb-icon">
          <KittyDockIcon size={14} />
        </span>
        <span className="kitty-sb-label">Kitty</span>
        {!expanded && groups.length > 0 ? (
          <span className="kitty-sb-meta" aria-label={`${groups.length} groups`}>
            {groups.length}
          </span>
        ) : null}
        <span className="kitty-sb-chevron" data-open={expanded ? "true" : "false"}>
          <ChevronRightSmall />
        </span>
      </button>

      {expanded && loaded ? (
        groups.length === 0 ? (
          <>
            <p className="kitty-sb-empty" data-kitty-sidebar-empty="true">
              No groups yet — tag a node #kitty-group
            </p>
            <button
              type="button"
              className="kitty-sb-row"
              data-indented="true"
              data-muted="true"
              data-kitty-sidebar-create="true"
              disabled={creating}
              title="New group"
              onClick={() => void onCreateGroup()}
            >
              <span className="kitty-sb-icon">
                <PlusIcon size={14} />
              </span>
              <span className="kitty-sb-label">{creating ? "Creating…" : "New group"}</span>
            </button>
            {createError !== null ? (
              <p className="kitty-sb-error" role="alert">
                {createError}
              </p>
            ) : null}
          </>
        ) : (
          <>
            {visible.map((group) => {
              const active = activeId === group.id;
              return (
                <button
                  key={group.id}
                  type="button"
                  className="kitty-sb-row"
                  data-indented="true"
                  data-active={active ? "true" : undefined}
                  data-kitty-group-id={group.id}
                  aria-current={active ? "page" : undefined}
                  title={group.name}
                  onClick={(event) => onOpenGroup(group.id, event)}
                >
                  <span className="kitty-sb-label">{group.name}</span>
                </button>
              );
            })}
            {hiddenCount > 0 ? (
              <button
                type="button"
                className="kitty-sb-row"
                data-indented="true"
                data-muted="true"
                data-kitty-sidebar-more="true"
                onClick={(event) => {
                  event.stopPropagation();
                  setShowAll(true);
                }}
              >
                <span className="kitty-sb-label">Show {hiddenCount} more</span>
              </button>
            ) : showingAll && groups.length > VISIBLE_GROUP_LIMIT ? (
              <button
                type="button"
                className="kitty-sb-row"
                data-indented="true"
                data-muted="true"
                data-kitty-sidebar-less="true"
                onClick={(event) => {
                  event.stopPropagation();
                  setShowAll(false);
                }}
              >
                <span className="kitty-sb-label">Show fewer</span>
              </button>
            ) : null}
          </>
        )
      ) : null}
    </div>
  );
}
