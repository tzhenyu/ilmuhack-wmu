"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Minimal 3-dot dropdown menu: a "⋯" button with absolutely-positioned
 * options, closed by clicking anywhere else or pressing Escape.
 */
export function ThreeDotMenu({
  options,
  onBusyChange,
}: {
  options: { label: string; onClick: () => void; disabled?: boolean }[];
  onBusyChange?: (busy: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function handleOutside(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function handleKey(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleKey);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative flex justify-end">
      <button
        type="button"
        aria-label="More options"
        className="rounded-md px-2 py-1 text-lg leading-none text-muted-foreground hover:bg-muted hover:text-foreground"
        onClick={() => setOpen((value) => !value)}
      >
        ⋯
      </button>
      {open && (
        <div className="absolute right-0 top-full z-10 mt-1 min-w-44 rounded-md border bg-popover py-1 shadow-md">
          {options.map((option) => (
            <button
              key={option.label}
              type="button"
              className="block w-full px-3 py-1.5 text-left text-sm hover:bg-muted disabled:opacity-50"
              disabled={option.disabled}
              onClick={() => {
                setOpen(false);
                option.onClick();
              }}
            >
              {option.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
