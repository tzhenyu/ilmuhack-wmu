"use client";

import { useEffect, useRef } from "react";
import { driver, type DriveStep, type Driver } from "driver.js";
import "driver.js/dist/driver.css";
import { shouldAutoStartTour, markTourDone } from "@/lib/tour";

// Second leg of the guest tour: field workflow inside the template editor.
// Coach mode — the user performs each action on the highlighted element and
// the tour advances on their click. ✕ skips; Back retraces.
export function EditorTour({ isTemplate }: { isTemplate: boolean }): null {
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void (async () => {
      const { createClient } = await import("@/lib/supabase/browser");
      const { data } = await createClient().auth.getUser();
      if (isTemplate && shouldAutoStartTour(data.user?.email, "editor")) {
        // Wait for the doc + field panel to be ready before spotlighting.
        const wait = setInterval(() => {
          if (document.querySelector('[data-tour="field-panel"]')) {
            clearInterval(wait);
            startEditorTour();
          }
        }, 500);
        // ponytail: 30s ceiling; if the doc never loads, the tour just
        // doesn't start — acceptable for a guest nicety.
        setTimeout(() => clearInterval(wait), 30000);
      }
    })();
  }, [isTemplate]);
  return null;
}

let activeDriver: Driver | null = null;

export function startEditorTour(): void {
  if (activeDriver?.isActive()) activeDriver.destroy();
  const steps: DriveStep[] = [
    {
      element: '[data-tour="discover-fields"]',
      advanceOn: "click",
      popover: {
        title: "Make the fields",
        description:
          "This template defines fields other documents reuse. <b>Click “Discover fields”</b> and DocEx's AI scans the document for key/value pairs and turns them into fields.",
        showButtons: ["previous", "close"],
        prevBtnText: "Back",
      },
    },
    {
      element: '[data-tour="show-fields"]',
      advanceOn: "click",
      popover: {
        title: "See them on the page",
        description:
          "<b>Click the eye icon to toggle field boxes</b> — each field is highlighted on the document with its label chip, so you see exactly what gets filled.",
        showButtons: ["previous", "close"],
        prevBtnText: "Back",
      },
    },
    {
      element: '[data-tour="edit-fields"]',
      advanceOn: "click",
      popover: {
        title: "Rename a field",
        description:
          "<b>Click “Edit”</b> — field names become editable inputs in the panel. Type a new name and click away. (You can also select text in the document to make a brand-new field.)",
        showButtons: ["previous", "close"],
        prevBtnText: "Back",
      },
    },
    {
      element: '[data-tour="delete-field"]',
      advanceOn: "click",
      popover: {
        title: "Remove one",
        description:
          "<b>Click the trash icon on the first field</b> to delete it — the text stays in the document, only the field goes.",
        showButtons: ["previous", "close"],
        prevBtnText: "Back",
      },
    },
    {
      popover: {
        title: "Templates done ✅",
        description:
          "You can create, discover, edit, and delete fields. Next: open a company folder in the workspace and hit <b>Update</b>, then create a document from this template and watch DocEx apply the fields.",
      },
    },
  ];
  activeDriver = driver({
    allowClose: true,
    nextBtnText: "Next",
    prevBtnText: "Back",
    doneBtnText: "Got it",
    showProgress: true,
    steps,
    onDestroyed: () => {
      markTourDone("editor");
      activeDriver = null;
    },
  });
  activeDriver.drive();
}
