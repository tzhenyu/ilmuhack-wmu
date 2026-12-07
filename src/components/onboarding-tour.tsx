"use client";

import { useEffect, useRef } from "react";
import { driver, type Driver, type DriveStep } from "driver.js";
import "driver.js/dist/driver.css";
import {
  shouldAutoStartTour,
  markTourDone,
  markTourSkipped,
  setTourLeg,
  peekTourLeg,
  clearTourLeg,
} from "@/lib/tour";
import { createClient } from "@/lib/supabase/browser";

// The single guest tour, in the user's order. It spans three pages
// (workspace → editor → workspace → editor); progress crosses pages via a
// localStorage leg flag (lib/tour.ts). Legs:
//   (none)  → workspace steps 0–2 (welcome, Templates, open a template)
//   editor1 → editor steps (Discover fields, Save, back to home)
//   home2   → workspace steps (My Documents, open Contoh Jaya, Company Info
//             Update, New from Template)
//   editor2 → editor steps (autofill banner, finale)
// Closing (✕/Esc) at any point completes the tour.
export type TourActions = {
  goToSection: (key: "documents" | "templates" | "folders") => void;
  openAiTab: (tab: "info") => void;
};

let activeDriver: Driver | null = null;

function stopActiveTour() {
  if (activeDriver?.isActive()) activeDriver.destroy();
  activeDriver = null;
}

export function startWorkspaceTour(
  actions: TourActions,
  leg: "start" | "home2" = "start",
): void {
  stopActiveTour();

  const startSteps: DriveStep[] = [
    {
      popover: {
        title: "Welcome to DocEx 👋",
        description:
          "DocEx turns your company documents into living knowledge: it learns your company's facts from the files you store, then auto-fills them into new documents built from templates. Do each mini-task yourself — the tour advances when you act. ✕ skips anytime.",
        nextBtnText: "Start",
      },
    },
    {
      element: '[data-tour="templates-nav"]',
      advanceOn: "click",
      popover: {
        title: "1 · Templates",
        description:
          "Templates hold documents (like resi.docx) whose fields other documents reuse. <b>Click “Templates” in the sidebar to continue.</b>",
        showButtons: ["previous", "close"],
        prevBtnText: "Back",
      },
    },
    {
      element: '[data-tour="file-item"]',
      // App opens items on single click; a dblclick advance can never
      // complete because the first click unmounts the row.
      advanceOn: "click",
      waitForElement: 10000,
      onElementMissing: "stay",
      popover: {
        title: "2 · Open a template",
        description:
          "<b>Click resi.docx (or any template)</b> to open it in the editor — the tour continues there, where DocEx's AI discovers the fields.",
        showButtons: ["close"],
      },
    },
  ];

  const resumeSteps: DriveStep[] = [
    {
      element: '[data-tour="folders-nav"]',
      advanceOn: "click",
      popover: {
        title: "5 · My Documents",
        description:
          "This section stores company information in folders — one folder per company. <b>Click “My Documents” in the sidebar to continue.</b>",
        showButtons: ["previous", "close"],
        prevBtnText: "Back",
      },
    },
    {
      element: '[data-tour="file-item"]',
      // App opens items on single click; a dblclick advance can never
      // complete because the first click unmounts the row.
      advanceOn: "click",
      waitForElement: 10000,
      onElementMissing: "stay",
      popover: {
        title: "6 · Open a company folder",
        description:
          "<b>Click the “Contoh Jaya” folder</b> — a company's latest information lives inside, extracted from its stored documents.",
        showButtons: ["previous", "close"],
        prevBtnText: "Back",
      },
    },
    {
      element: '[data-tour="company-info"]',
      advanceOn: "click",
      popover: {
        title: "7 · Company Info",
        side: "left",
        description:
          "This tab shows everything DocEx has learned about the company via the Ilmu API. <b>Click the “Company Info” tab to continue.</b>",
        showButtons: ["previous", "close"],
        prevBtnText: "Back",
      },
    },
    {
      element: '[data-tour="update-btn"]',
      advanceOn: "click",
      waitForElement: 10000,
      onElementMissing: "stay",
      popover: {
        title: "8 · Update the facts",
        side: "left",
        description:
          "<b>Click “Update”</b> — DocEx re-reads the folder's documents and refreshes the company profile with the latest information.",
        showButtons: ["previous", "close"],
        prevBtnText: "Back",
      },
    },
    {
      // Distinct selector: a sidebar button also carries data-tour="ai-panel",
      // and driver would resolve that first match instead of the panel.
      element: 'aside[data-tour="ai-panel"]',
      popover: {
        title: "8 · The extracted profile",
        side: "left",
        description:
          "This is everything DocEx extracted from the folder's documents via the Ilmu API — company details, addresses, capital, directors. <b>Review the facts, then click “Next”</b> to continue.",
        nextBtnText: "Next",
        showButtons: ["next", "previous", "close"],
        prevBtnText: "Back",
      },
    },
    {
      // The toolbar's "New from Template" button inside the opened folder
      // (not the sidebar Create New dropdown).
      element: '[data-tour="new-from-template"]',
      advanceOn: "click",
      waitForElement: 10000,
      onElementMissing: "stay",
      popover: {
        title: "9 · Create from a template",
        description:
          "<b>Click “New from Template”</b>, pick <b>Residential Change</b>, and click <b>Create</b>. DocEx fills every field with the company's info — the tour continues in the editor.",
        showButtons: ["previous", "close"],
        prevBtnText: "Back",
      },
    },
  ];

  const steps = leg === "home2" ? resumeSteps : startSteps;

  activeDriver = driver({
    allowClose: true,
    nextBtnText: "Next",
    prevBtnText: "Back",
    doneBtnText: "Continue",
    showProgress: true,
    steps,
    onDestroyed: (_element, _step, opts) => {
      activeDriver = null;
      if (opts.reason === "done") {
        // Advanced past the last step of this leg — hand off to the next page.
        if (leg === "start") setTourLeg("editor1");
        if (leg === "home2") setTourLeg("editor2");
      } else {
        // Skipped (✕ / Esc) — suppress for this session only.
        markTourSkipped();
        clearTourLeg();
      }
    },
    onHighlightStarted: (_element, _step, options) => {
      const index = options.index ?? 0;
      if (leg === "start" && index === 1) actions.goToSection("templates");
      if (leg === "home2") {
        // Resume lands in the folders section (its label is "My
        // Documents"); navigating to flat "documents" would hide folders.
        if (index === 0) actions.goToSection("folders");
        if (index === 2) actions.openAiTab("info");
      }
    },
  });
  activeDriver.drive();
}

export function OnboardingTour(): null {
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    // The editor hands off via a localStorage leg. Rather than one effect
    // run (which loses to any timing race after navigation), poll briefly
    // for the leg + auth to line up, then start the right tour leg.
    const deadline = Date.now() + 15000;
    const poll = setInterval(() => {
      void (async () => {
        const leg = peekTourLeg();
        console.log("[tour] workspace poll, leg:", leg);
        if (!leg) {
          // No handoff pending. Start from the top only once, and only
          // if this is a fresh tour.
          clearInterval(poll);
          const supabase = createClient();
          const { data } = await supabase.auth.getUser();
          if (shouldAutoStartTour(data.user?.email) && TourActionsContext.current) {
            startWorkspaceTour(TourActionsContext.current);
          }
          return;
        }
        if (leg !== "home2") return; // editor legs belong to the editor page
        // The shell must have rendered the sidebar before a tour can
        // spotlight it — starting earlier yields an invisible tour.
        if (!document.querySelector('[data-tour="folders-nav"]')) return;
        if (!TourActionsContext.current) return; // shell still mounting
        const supabase = createClient();
        const { data } = await supabase.auth.getUser();
        console.log("[tour] home2 resume auth:", data.user?.email ?? "(no session yet)");
        if (!data.user?.email) return; // session still restoring — keep polling
        if (!shouldAutoStartTour(data.user.email)) {
          clearInterval(poll);
          console.log("[tour] auto-start blocked (done/skipped flag)");
          return;
        }
        clearInterval(poll);
        console.log("[tour] starting home2 leg");
        startWorkspaceTour(TourActionsContext.current!, "home2");
      })();
    }, 500);
    setTimeout(() => clearInterval(poll), deadline);
  }, []);
  return null;
}

// Set by WorkspaceShell on render; consumed by the auto-start effect above
// and the Settings replay button.
export const TourActionsContext: { current: TourActions | null } = {
  current: null,
};
