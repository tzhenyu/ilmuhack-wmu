"use client";

import { useEffect, useRef } from "react";
import { driver, type Driver, type DriveStep } from "driver.js";
import "driver.js/dist/driver.css";
import { shouldAutoStartTour, markTourDone } from "@/lib/tour";
import { createClient } from "@/lib/supabase/browser";

// Actions the workspace tour needs the shell to perform (navigate sections,
// open folders, switch assistant tab, open a file). Passed from
// WorkspaceShell, which owns that state.
export type TourActions = {
  goToSection: (key: "documents" | "templates") => void;
  openAiTab: (tab: "info" | "chat") => void;
};

let activeDriver: Driver | null = null;

function stopActiveTour() {
  if (activeDriver?.isActive()) activeDriver.destroy();
  activeDriver = null;
}

export function startWorkspaceTour(actions: TourActions): void {
  stopActiveTour();

  const steps: DriveStep[] = [
    {
      popover: {
        title: "Welcome to ILMU Workspace",
        description:
          "ILMU turns your company documents into living, reusable knowledge. This quick tour shows you the workflow in 5 stops — click Next, or the ✕ to skip anytime.",
      },
    },
    {
      element: '[data-tour="templates-nav"]',
      popover: {
        title: "Templates",
        description:
          "The Templates folder holds reusable document templates (like resi.docx). Each template defines fields — sender name, tracking number, date — that other documents can reuse.",
      },
    },
    {
      element: '[data-tour="folders-nav"]',
      popover: {
        title: "Company folders",
        description:
          "Company folders (e.g. Contoh Jaya) hold all the documents for one company. Opening a folder lets ILMU extract and keep that company's info up to date.",
      },
    },
    {
      element: '[data-tour="ai-panel"]',
      popover: {
        title: "Company Info",
        description:
          "With a company folder open, the Company Info panel shows everything ILMU has learned. Click Update and ILMU re-reads the folder's files to pull the latest info.",
      },
    },
    {
      element: '[data-tour="create-new"]',
      popover: {
        title: "Create from a template",
        description:
          "Create New → New from Template starts a new document from a template. ILMU fills each template field with the company's info — your document writes itself.",
      },
    },
    {
      popover: {
        title: "That's the loop",
        description:
          "Templates define fields → company folders feed ILMU the facts → new documents apply them. Try it: open Templates, click resi.docx, and use Discover fields. 🎉",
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
      markTourDone("workspace");
      activeDriver = null;
    },
    onHighlightStarted: (element, step, options) => {
      // Drive the UI to match the step: opening Templates/Folders sections
      // and the Company Info tab makes the spotlighted element visible.
      const index = options.state.activeIndex;
      if (index === 1) actions.goToSection("templates");
      if (index === 2) actions.goToSection("documents");
      if (index === 3) actions.openAiTab("info");
    },
  });
  activeDriver.drive();
}

export function OnboardingTour(): null {
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void (async () => {
      const supabase = createClient();
      const { data } = await supabase.auth.getUser();
      if (shouldAutoStartTour(data.user?.email, "workspace") && TourActionsContext.current) {
        startWorkspaceTour(TourActionsContext.current);
      }
    })();
  }, []);
  return null;
}

// Set by WorkspaceShell on render; consumed by the auto-start effect above.
export const TourActionsContext: { current: TourActions | null } = {
  current: null,
};
