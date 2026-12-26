import { useEffect, useLayoutEffect } from "react";
import { copyThisPage } from "./copy.ts";
import { keepFromPage } from "./guard.ts";
import { useDark, usePath } from "./page.ts";
import { Agentation } from "./vendor/agentation/index.mjs";
import { WHERE, giveWhere } from "./where.ts";

/** Agentation's own choice of theme, which it reads as it mounts. */
const THEME_KEY = "feedback-toolbar-theme";

/** Agentation, told what only kb's page knows. */
export default function Toolbar() {
  const theme = useDark() ? "dark" : "light";
  // Agentation reads the address as it renders.
  usePath();
  useEffect(giveWhere, []);
  useEffect(keepFromPage, []);
  useLayoutEffect(() => localStorage.setItem(THEME_KEY, theme), [theme]);
  // kb framed by kb: the toolbar outside reaches in.
  if (window.frameElement !== null) return null;
  return (
    <Agentation
      key={theme}
      appName="kb"
      enableKeyboardShortcuts={false}
      identifyingAttributes={WHERE}
      onCopy={(output) => void copyThisPage(output)}
    />
  );
}
