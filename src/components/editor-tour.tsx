"use client";

import { useEffect, useRef } from "react";
import { driver, type DriveStep, type Driver } from "driver.js";
import "driver.js/dist/driver.css";
import { getTourLeg, setTourLeg, markTourDone, clearTourLeg } from "@/lib/tour";

// Editor legs of the single guest tour. Mounted in the editor; starts only
// when the workspace leg handed off (leg flag) and the doc is ready.
//   editor1 — template editor: Discover fields → Save → back to home
//   editor2 — created doc: autofill banner → finale
export function EditorTour({ isTemplate }: { isTemplate: boolean }): null {
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void (async () => {
      // Wait for the doc + field panel to be ready before spotlighting
      // (same pattern as before, 30s ceiling — a nicety, not a guarantee).
      const wait = setInterval(() => {
        if (!document.querySelector('[data-tour="field-panel"]')) return;
        clearInterval(wait);
        // Consume the leg at start so a refresh doesn't restart this leg.
        const leg = getTourLeg();
        if (!leg) return;
        if (leg === "editor1") startEditorTour("editor1", isTemplate);
        if (leg === "editor2") startEditorTour("editor2", isTemplate);
      }, 500);
      // ponytail: 30s ceiling; if the doc never loads, the tour hand-off
      // just doesn't happen — acceptable for a guest nicety.
      setTimeout(() => clearInterval(wait), 30000);
    })();
  }, [isTemplate]);
  return null;
}

let activeDriver: Driver | null = null;
let panelResizeObserver: ResizeObserver | null = null;
let fieldPoll: ReturnType<typeof setInterval> | null = null;

function startEditorTour(
  leg: "editor1" | "editor2",
  isTemplate: boolean,
): void {
  if (activeDriver?.isActive()) activeDriver.destroy();
  if (leg === "editor1" && !isTemplate) return;

  const templateSteps: DriveStep[] = [
    // After the click, discovery runs for a few seconds. When the document
    // viewer shows the blue AI-labelled boxes, call moveNext(); wait until
    // then instead of advancing on click.
    {
      element: '[data-tour="discover-fields"]',
      advanceOn: "click",
      popover: {
        title: "3 · Discover the fields",
        // Narrow 320px panel: default placement covers the button.
        side: "left",
        description:
          "You can let AI auto-discover which fields this template might use. <b>Click “Discover fields”</b> — DocEx scans the document and turns key/value pairs into template fields. The tour moves on when the fields appear.",
        showButtons: ["previous", "close"],
        prevBtnText: "Back",
      },
      // Discovery takes a few seconds; advance automatically once discovery
      // finishes. Signal: the button flips from "Discovering…" back to
      // "Discover fields" AND field cards exist. Cards alone aren't enough —
      // a previous discovery run may have left them in the panel already.
      onHighlightStarted: () => {
        let armed = false;
        if (fieldPoll) { clearInterval(fieldPoll); fieldPoll = null; }
        fieldPoll = setInterval(() => {
          const btn = document.querySelector<HTMLButtonElement>('[data-tour="discover-fields"]');
          const btnIdle = btn && !btn.disabled && btn.textContent?.includes("Discover");
          if (!btnIdle || !document.querySelector('[data-tour="field-card"]')) return;
          // Wait one more tick: the very first poll fires before the click's
          // setDiscoverBusy has re-rendered, which would read as idle.
          if (!armed) { armed = true; return; }
          if (fieldPoll) { clearInterval(fieldPoll); fieldPoll = null; }
          activeDriver?.moveNext();
        }, 500);
        // ponytail: 90s ceiling — discovery either finished or failed by
        // then; poll just stops and the user clicks Next manually.
        setTimeout(() => {
          if (fieldPoll) { clearInterval(fieldPoll); fieldPoll = null; }
        }, 90000);
      },
    },
    {
      // Document viewer, populated with the AI-discovered fields.
      element: '[data-tour="doc-container"]',
      waitForElement: 20000,
      skipMissingElement: true,
      popover: {
        title: "Fields labelled by AI",
        description:
          "DocEx scanned the document and labelled what it found — <b>the blue boxes on the page are the discovered fields</b>, each with its label chip. Check the right panel: every field is listed there.",
        nextBtnText: "Got it",
        showButtons: ["previous", "close"],
        prevBtnText: "Back",
      },
    },
    {
      element: '[data-tour="show-fields"]',
      // Two clicks: show the boxes, then hide them — full toggle demo.
      advanceOn: {
        event: "click",
        when: (() => {
          let clicks = 0;
          return () => ++clicks >= 2;
        })(),
      },
      popover: {
        title: "4 · Adjust the selection",
        side: "left",
        description:
          "<b>Click the eye icon twice</b> — field boxes appear on the document, then toggle off. Each discovered field is highlighted with its label chip. You can also select text in the document to add a field, and rename or delete fields in the panel.",
        showButtons: ["previous", "close"],
        prevBtnText: "Back",
      },
    },
    {
      element: '[data-tour="save-btn"]',
      advanceOn: "click",
      popover: {
        title: "5 · Save the template",
        side: "left",
        description:
          "<b>Click “Save”</b> to keep the template with its discovered fields.",
        showButtons: ["previous", "close"],
        prevBtnText: "Back",
      },
    },
    {
      element: '[data-tour="home-link"]',
      advanceOn: "click",
      popover: {
        title: "6 · Back to home",
        description:
          "Saved! <b>Click the home icon</b> (top-left) to return to the workspace — the tour continues there.",
        showButtons: ["previous", "close"],
        prevBtnText: "Back",
      },
    },
  ];

  const createdSteps: DriveStep[] = [
    {
      element: '[data-tour="autofill-banner"]',
      waitForElement: 10000,
      skipMissingElement: true,
      popover: {
        title: "10 · Auto-filled for you",
        side: "left",
        description:
          "The right-side panel shows the fields DocEx detected in the document and filled automatically from the company's information. Click any field to review or override the value.",
        doneBtnText: "Finish",
      },
    },
    {
      popover: {
        title: "You're done! 🎉",
        description:
          "You've seen the whole loop: templates define fields → company folders feed the facts → new documents fill themselves. <b>Upload your own files and test it for yourself</b> — enjoy DocEx!",
        doneBtnText: "Enjoy!",
      },
    },
  ];

  const steps = leg === "editor1" ? templateSteps : createdSteps;

  activeDriver = driver({
    allowClose: true,
    nextBtnText: "Next",
    prevBtnText: "Back",
    doneBtnText: "Enjoy!",
    showProgress: true,
    steps,
    // The right panel reflows after discovery (header + field list render),
    // shifting the spotlighted button. Re-measure on every panel resize.
    onHighlightStarted: () => {
      panelResizeObserver?.disconnect();
      const panel = document.querySelector('[data-tour="field-panel"]');
      if (!panel) return;
      panelResizeObserver = new ResizeObserver(() => activeDriver?.refresh());
      panelResizeObserver.observe(panel);
    },
    onDestroyed: (_element, _step, opts) => {
      activeDriver = null;
      if (opts.reason === "done") {
        if (leg === "editor1") setTourLeg("home2");
        else {
          // editor2 finished — tour complete; consume the leg.
          markTourDone();
          clearTourLeg();
        }
      } else {
        // Skipped (✕ / Esc) — the tour is over for good; consume the leg.
        markTourDone();
        clearTourLeg();
      }
      panelResizeObserver?.disconnect();
      panelResizeObserver = null;
      if (fieldPoll) { clearInterval(fieldPoll); fieldPoll = null; }
      fieldPoll = null;
    },
  });
  activeDriver.drive();
}
