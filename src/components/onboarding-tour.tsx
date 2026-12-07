"use client";

import { useEffect, useRef } from "react";
import { driver, type DriveStep } from "driver.js";
import "driver.js/dist/driver.css";
import { shouldAutoStartTour, markTourDone } from "@/lib/tour";
import { createClient } from "@/lib/supabase/browser";

// Tour targets: stable, cheap selectors. `data-tour` hooks added where no
// stable selector exists.
const STEPS: DriveStep[] = [
  {
    element: '[data-tour="upload"]',
    popover: {
      title: "Upload your documents",
      description:
        "Upload your documents here. ILMU reads PDFs, Word files and more.",
    },
  },
  {
    element: '[data-tour="new-folder"]',
    popover: {
      title: "Organize with folders",
      description:
        "Organize files into folders. Create one with New Folder.",
    },
  },
  {
    element: '[data-tour="file-item"]',
    popover: {
      title: "Preview a file",
      description: "Click a file to preview it.",
    },
  },
  {
    element: '[data-tour="company-info"]',
    popover: {
      title: "Extract company info",
      description:
        "Open a file, then Extract to pull company info automatically.",
    },
  },
  {
    element: '[data-tour="chat"]',
    popover: {
      title: "Chat with your documents",
      description: "Ask ILMU questions about your documents.",
    },
  },
];

function getDriverInstance() {
  return driver({
    allowClose: true,
    nextBtnText: "Next",
    prevBtnText: "Back",
    doneBtnText: "Got it",
    showProgress: true,
    steps: STEPS,
    onDestroyed: () => markTourDone(),
  });
}

export function startOnboardingTour(): void {
  getDriverInstance().drive();
}

export function OnboardingTour(): null {
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void (async () => {
      const supabase = createClient();
      const { data } = await supabase.auth.getUser();
      if (shouldAutoStartTour(data.user?.email)) startOnboardingTour();
    })();
  }, []);
  return null;
}
