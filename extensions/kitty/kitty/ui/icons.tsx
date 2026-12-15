import { forwardRef } from "react";
import type { IconProps } from "kb-ext-sdk/page";

function makeIcon(paths: readonly string[]) {
  return forwardRef<SVGSVGElement, IconProps>(function KittySvgIcon(
    { size = 16, color = "currentColor", ...rest },
    ref,
  ) {
    return (
      <svg
        ref={ref}
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke={color}
        strokeWidth={1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        {...rest}
      >
        {paths.map((d, i) => (
          <path key={i} d={d} />
        ))}
      </svg>
    );
  });
}

export const KittyDockIcon = makeIcon([
  "M12 20a8 8 0 1 0-7-4.1L4 20l4.1-1A8 8 0 0 0 12 20z",
  "M9 11h6",
  "M9 14h4",
]);

export const ReceiptIcon = makeIcon([
  "M6 3h12v18l-3-2-3 2-3-2-3 2z",
  "M9 8h6",
  "M9 12h6",
]);

export const SearchIcon = makeIcon([
  "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z",
  "M20 20l-4.35-4.35",
]);

export const UsersIcon = makeIcon([
  "M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  "M16.5 12a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z",
  "M3.5 19c.8-3 3-4.5 5.5-4.5s4.7 1.5 5.5 4.5",
  "M15 14.5c2.3 0 4.3 1.2 5 4",
]);

export const CurrencyIcon = makeIcon([
  "M12 20a8 8 0 1 0 0-16 8 8 0 0 0 0 16z",
  "M14.5 9a3 3 0 1 0 0 6",
  "M8.5 11h4",
  "M8.5 13h4",
]);

export const UserIcon = makeIcon([
  "M12 12a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z",
  "M5 20c1.2-3.5 3.8-5 7-5s5.8 1.5 7 5",
]);

export const CameraIcon = makeIcon([
  "M4 8h3l2-3h6l2 3h3v11H4z",
  "M12 16.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z",
]);

export const SendIcon = makeIcon(["M12 19V5", "M6 11l6-6 6 6"]);

export const CloseIcon = makeIcon(["M6 6l12 12", "M18 6L6 18"]);

export const CheckIcon = makeIcon(["M5 12.5l4.5 4.5L19 7.5"]);

export const UndoIcon = makeIcon([
  "M4 9h11a5 5 0 0 1 0 10H8",
  "M8 5L4 9l4 4",
]);

export const ChevronLeftIcon = makeIcon(["M15 5l-7 7 7 7"]);

export const PlusIcon = makeIcon(["M12 5v14", "M5 12h14"]);

export const SparkIcon = makeIcon([
  "M12 3l2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2z",
]);
