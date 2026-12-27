import { useLayoutEffect, useMemo, useState, type MouseEvent } from "react";
import { invokeAction, useQuery, type MatchedRoute } from "kb-ext-sdk/page";
import { KittyDockIcon, PlusIcon } from "./icons.tsx";
import {
  GROUP_BATCH_SIZE,
  GROUPS_QUERY,
  VISIBLE_GROUP_LIMIT,
  activeNodeIdFromPath,
  createKittyGroup,
  openGroupNode,
  parseKittyGroupRows,
  queryErrorMessage,
  visibleSidebarGroups,
} from "./sidebar.ts";

/**
 * Temporary copy of kb's SidebarSection / SidebarRow styling and narrow-overlay
 * dismissal (`packages/kit/ui-sdk/src/components/sidebar-row.tsx` and
 * `packages/app/ui/src/components/sidebar/sidebar.tsx`). Replace once kb exposes
 * `SidebarSection` and `SidebarRow` (with explicit overlay dismissal) on `kb-ext-sdk/page`.
 */
const STYLE_ID = "kitty-sidebar-styles";
const SIDEBAR_CSS = `
.kitty-sb{margin-bottom:12px;display:flex;flex-direction:column;gap:2px;font-family:var(--font-sans,var(--app-font,Inter,system-ui,sans-serif))}
.kitty-sb-row{display:flex;width:100%;min-width:0;align-items:center;gap:8px;border:0;border-radius:calc(var(--radius,8px) - 2px);background:transparent;padding:4px 8px;text-align:left;font:inherit;font-size:var(--type-meta,12px);line-height:1.4;color:var(--muted-foreground);cursor:pointer;transition:background-color 100ms ease,color 100ms ease}
.kitty-sb-row:hover{background-color:color-mix(in oklab,var(--foreground) 4%,transparent);color:var(--foreground)}
.kitty-sb-row[data-indented]{padding-left:28px}
.kitty-sb-row[data-muted]{color:var(--faint-foreground)}
.kitty-sb-row[data-muted]:hover{background-color:color-mix(in oklab,var(--foreground) 3%,transparent);color:var(--muted-foreground)}
.kitty-sb-row[data-active],.kitty-sb-row[data-active]:hover{background-color:color-mix(in oklab,var(--foreground) 8%,transparent);color:var(--foreground)}
.kitty-sb-row:disabled{opacity:.6;cursor:default}
.kitty-sb-row:focus-visible{outline:2px solid var(--ring,var(--primary));outline-offset:-2px}
.kitty-sb-icon{display:flex;width:16px;height:16px;flex-shrink:0;align-items:center;justify-content:center}
.kitty-sb-label{min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.kitty-sb-chevron{display:flex;width:14px;height:14px;flex-shrink:0;align-items:center;justify-content:center;color:var(--faint-foreground);transition:transform 120ms ease}
.kitty-sb-chevron[data-open]{transform:rotate(90deg)}
.kitty-sb-note,.kitty-sb-err{margin:0;padding:4px 8px 2px 28px;font-size:var(--type-label,11px);line-height:1.45}
.kitty-sb-note{color:var(--faint-foreground)}
.kitty-sb-err{color:var(--destructive)}
@media (pointer:coarse),(max-width:720px){.kitty-sb-row{min-height:36px;padding-top:6px;padding-bottom:6px}}
@media (prefers-reduced-motion:reduce){.kitty-sb-row,.kitty-sb-chevron{transition:none}}
`;

function ensureSidebarStyles(): void {
  if (typeof document === "undefined" || document.head === null) return;
  let el = document.getElementById(STYLE_ID);
  if (el === null) {
    el = document.createElement("style");
    el.id = STYLE_ID;
    document.head.appendChild(el);
  }
  if (el.textContent !== SIDEBAR_CSS) el.textContent = SIDEBAR_CSS;
}

const dismissNarrowOverlay = () => {
  if (typeof document !== "undefined") {
    document.querySelector<HTMLButtonElement>("[data-sidebar-scrim]")?.click();
  }
};

export function KittySidebarSection({ route }: { readonly route: MatchedRoute | null }) {
  const [expanded, setExpanded] = useState(true);
  const [limit, setLimit] = useState(VISIBLE_GROUP_LIMIT);
  const [creating, setCreating] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useLayoutEffect(ensureSidebarStyles, []);

  const { rows, error, overBudget } = useQuery(expanded ? GROUPS_QUERY : null);
  const groups = useMemo(() => parseKittyGroupRows(rows), [rows]);
  const queryError = queryErrorMessage(error, overBudget);

  void route;
  const activeId =
    typeof window !== "undefined" ? activeNodeIdFromPath(window.location.pathname || "/") : null;
  const { visible, hiddenCount, nextBatch, canCollapse } = visibleSidebarGroups(
    groups,
    activeId,
    limit,
    GROUP_BATCH_SIZE,
  );

  const onOpen = (id: string, event: MouseEvent<HTMLButtonElement>) => {
    const newTab = event.metaKey || event.ctrlKey;
    if (newTab) event.stopPropagation();
    setActionError(null);
    void openGroupNode(invokeAction, id, newTab).then((res) => {
      if (!res.ok) setActionError(res.message);
    });
  };

  const onCreate = async (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (creating) return;
    setCreating(true);
    setActionError(null);
    try {
      const res = await createKittyGroup(invokeAction, { onNavigated: dismissNarrowOverlay });
      if (!res.ok) setActionError(res.message);
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="kitty-sb" role="group" aria-label="Kitty" data-kitty-sidebar="true">
      <button
        type="button"
        className="kitty-sb-row"
        aria-expanded={expanded}
        title="Kitty"
        data-kitty-sidebar-toggle="true"
        onClick={(e) => {
          e.stopPropagation();
          setExpanded((v) => !v);
        }}
      >
        <span className="kitty-sb-icon">
          <KittyDockIcon size={14} />
        </span>
        <span className="kitty-sb-label">Kitty</span>
        <span className="kitty-sb-chevron" data-open={expanded ? "" : undefined}>
          <svg width={11} height={11} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M6 3.5L10.5 8L6 12.5" />
          </svg>
        </span>
      </button>

      {expanded && queryError !== null ? (
        <p className="kitty-sb-err" role="alert" data-kitty-sidebar-error="true">
          {queryError}
        </p>
      ) : expanded && rows !== null && groups.length === 0 ? (
        <>
          <p className="kitty-sb-note" data-kitty-sidebar-empty="true">
            No groups yet — tag a node #kitty-group
          </p>
          <button
            type="button"
            className="kitty-sb-row"
            data-indented=""
            data-muted=""
            data-kitty-sidebar-create="true"
            disabled={creating}
            title="New group"
            onClick={(e) => void onCreate(e)}
          >
            <span className="kitty-sb-icon">
              <PlusIcon size={14} />
            </span>
            <span className="kitty-sb-label">{creating ? "Creating…" : "New group"}</span>
          </button>
        </>
      ) : expanded && groups.length > 0 ? (
        <>
          {visible.map((g) => (
            <button
              key={g.id}
              type="button"
              className="kitty-sb-row"
              data-indented=""
              data-active={activeId === g.id ? "" : undefined}
              data-kitty-group-id={g.id}
              aria-current={activeId === g.id ? "page" : undefined}
              title={g.name}
              onClick={(e) => onOpen(g.id, e)}
            >
              <span className="kitty-sb-label">{g.name}</span>
            </button>
          ))}
          {hiddenCount > 0 ? (
            <button
              type="button"
              className="kitty-sb-row"
              data-indented=""
              data-muted=""
              data-kitty-sidebar-more="true"
              onClick={(e) => {
                e.stopPropagation();
                setLimit((n) => n + GROUP_BATCH_SIZE);
              }}
            >
              <span className="kitty-sb-label">Show {nextBatch} more</span>
            </button>
          ) : null}
          {canCollapse ? (
            <button
              type="button"
              className="kitty-sb-row"
              data-indented=""
              data-muted=""
              data-kitty-sidebar-less="true"
              onClick={(e) => {
                e.stopPropagation();
                setLimit(VISIBLE_GROUP_LIMIT);
              }}
            >
              <span className="kitty-sb-label">Show fewer</span>
            </button>
          ) : null}
        </>
      ) : null}

      {expanded && actionError !== null ? (
        <p className="kitty-sb-err" role="alert" data-kitty-sidebar-error="true">
          {actionError}
        </p>
      ) : null}
    </div>
  );
}
