"use client";

import { useEffect, useRef } from "react";
import { driver, type Driver, type DriveStep } from "driver.js";
import "driver.js/dist/driver.css";
import { shouldAutoStartTour, markTourDone } from "@/lib/tour";
import { createClient } from "@/lib/supabase/browser";

// Actions the workspace tour needs the shell to perform (navigate sections,
// open folders, switch assistant tab). Passed from WorkspaceShell, which
// owns that state.
export type TourActions = {
  goToSection: (key: "documents" | "templates") => void;
  openAiTab: (tab: "info" | "chat") => void;
};

let activeDriver: Driver | null = null;

function stopActiveTour() {
  if (activeDriver?.isActive()) activeDriver.destroy();
  activeDriver = null;
}

// Coach-mode steps: the user performs the action on the highlighted element
// and the tour advances on their click (advanceOn). Back still works, ✕
// skips everything. Steps whose element is off-screen get the UI driven to
// them via onHighlightStarted.
export function startWorkspaceTour(actions: TourActions): void {
  stopActiveTour();

  const steps: DriveStep[] = [
    {
      popover: {
        title: "Welcome to ILMU Workspace 👋",
        description:
          "ILMU turns your company documents into living, reusable knowledge. You'll do it yourself in 5 mini-tasks — follow each instruction and the tour moves on when you act. ✕ skips anytime.",
        nextBtnText: "Start",
      },
    },
    {
      element: '[data-tour="templates-nav"]',
      advanceOn: "click",
      popover: {
        title: "1 · Your first task",
        description:
          "Templates hold reusable document templates (like resi.docx) whose fields other documents reuse. <b>Click “Templates” in the sidebar to continue.</b>",
        showButtons: ["previous", "close"],
        prevBtnText: "Back",
      },
    },
    {
      element: '[data-tour="file-item"]',
      advanceOn: "click",
      waitForElement: 10000,
      onElementMissing: "stay",
      popover: {
        title: "2 · Open a template",
        description:
          "Here are your templates. <b>Click resi.docx (or any document) to continue.</b> Its fields are what other documents will borrow.",
        showButtons: ["previous", "close"],
        prevBtnText: "Back",
      },
    },
    {
      element: '[data-tour="folders-nav"]',
      advanceOn: "click",
      popover: {
        title: "3 · Company folders",
        description:
          "Company folders (e.g. <b>Contoh Jaya</b>) hold all documents for one company. <b>Click “Folders” in the sidebar to continue.</b>",
        showButtons: ["previous", "close"],
        prevBtnText: "Back",
      },
    },
    {
      element: '[data-tour="company-info"]',
      advanceOn: "click",
      popover: {
        title: "4 · Company info",
        description:
          "Open a company folder and this Company Info tab shows everything ILMU has learned about it. <b>Click the “Company Info” tab to continue.</b> Later, use <b>Update</b> there to re-read the folder and pull the latest info.",
        showButtons: ["previous", "close"],
        prevBtnText: "Back",
      },
    },
    {
      element: '[data-tour="create-new"]',
      advanceOn: "click",
      popover: {
        title: "5 · Create from a template",
        description:
          "Last task: <b>click “Create New” to continue.</b> Then pick <b>New from Template</b> — ILMU fills each template field with the company's info, so the document writes itself.",
        showButtons: ["previous", "close"],
        prevBtnText: "Back",
      },
    },
    {
      popover: {
        title: "That's the loop 🎉",
        description:
          "Templates define fields → company folders feed ILMU the facts → new documents apply them. In the editor, try <b>Discover fields</b> on a template — the tour continues there.",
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
      const index = options.state.activeIndex;
      // Drive the UI so the spotlighted element exists/visible. Don't
      // override sections the user has already navigated to themselves.
      if (index === 1 || index === 3) actions.goToSection("templates");
      if (index === 4) actions.openAiTab("info");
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
