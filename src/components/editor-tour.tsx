"use client";

import { useEffect, useRef } from "react";
import { driver, type DriveStep, type Driver } from "driver.js";
import "driver.js/dist/driver.css";
import { shouldAutoStartTour, markTourDone } from "@/lib/tour";

// Second leg of the guest tour: field workflow inside the document editor
// (open on a template). Guides Discover fields → Edit → toggle → delete.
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
      element: '[data-tour="field-panel"]',
      popover: {
        title: "Template fields",
        description:
          "This panel lists every field the template defines — sender name, tracking number, date, and so on. Fields are what make the template reusable.",
      },
    },
    {
      element: '[data-tour="discover-fields"]',
      popover: {
        title: "Discover fields",
        description:
          "Click Discover fields and ILMU's AI scans the document for key/value pairs and turns them into template fields automatically.",
      },
    },
    {
      element: '[data-tour="show-fields"]',
      popover: {
        title: "Show / hide field boxes",
        description:
          "Toggle the field boxes on the document — each field is highlighted with its label chip so you can see exactly what gets filled.",
      },
    },
    {
      element: '[data-tour="edit-fields"]',
      popover: {
        title: "Edit field names",
        description:
          "Edit renames fields inline — click a field's name in the panel and type the new name. You can also select text in the document to make a new field.",
      },
    },
    {
      element: '[data-tour="delete-field"]',
      popover: {
        title: "Delete a field",
        description:
          "The trash icon removes a field from the template (its text stays in the document).",
      },
    },
    {
      popover: {
        title: "Templates done ✅",
        description:
          "That's the template workflow. Next: open a company folder in the workspace and hit Update — then create a document from this template and watch ILMU apply the fields.",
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
