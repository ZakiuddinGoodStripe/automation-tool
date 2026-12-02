---
name: ChartFill Side Panel
description: Plain Ink, side panel edition. The web app's design system (dr-priya-scheduler/DESIGN.md) at 400px; only the differences are recorded here.
base: ../dr-priya-scheduler/DESIGN.md
typography:
  body:
    fontFamily: "Geist Variable, Geist, system-ui, sans-serif"
    fontSize: "14px"
    lineHeight: 1.45
  title:
    fontSize: "16px"
    fontWeight: 600
  section:
    fontSize: "15px"
    fontWeight: 600
  small:
    fontSize: "13px"
  visit-time:
    fontSize: "20px"
    fontWeight: 600
    fontFeature: "tnum"
sizes:
  panel: "400px (min 280px)"
  control: "36px"
  tab: "40px"
---

# Design System: Plain Ink, side panel edition

ChartFill and the web app are one product family. Everything comes from the web app's **Plain Ink** (`D:\dr-priya\dr-priya-scheduler\DESIGN.md`, tokens in `src/styles.css`): Geist (self-hosted here from `public/fonts`), white surfaces, ink text, teal `#0e6b7c` as the only action colour, peach fill with ink text for "a person must act", green for done, red for a problem, radii 6/10px (controls/cards), soft two-layer shadows and a 2px lift on card hover, a 2px teal focus ring, the same border and text colours. Status chips are icon plus words, drawn with the same icon set (`entrypoints/sidepanel/ui.tsx` is a copy of the web app's `Icon` paths; keep the names and paths identical). The words are the web app's too: "Eyefinity" on screen (never "EHR"), "appointment" (never "request"), "Move in Eyefinity", "Cancel in Eyefinity".

Adopted 2026-11-30, replacing the earlier "Tide Table" look (ink header band, sea-foam ground, Hanken Grotesk and Barlow, line-form chips).

## What differs from the web app

- **Size.** About 400px wide, 14px body, 13px small text, 36px controls, 40px tabs, 16px side margins.
- **Header.** White, not a top bar: the brand mark, "ChartFill", and one connection line under it ("Eyefinity connected · Signed in", or the first problem with the button that fixes it).
- **Tabs, not routes.** The front desk's two jobs, then setup: Eyefinity tasks (first, opened by default, peach count badge), Appointments (read the Eyefinity calendar and send it to the server), Settings (server, sign in, version). The old Fill tab, its demo/live and API-key settings and the Activity log were removed on 2026-11-30; exam data entry will get its own tab.
- **Eyefinity tasks card.** The visit time first and large (20px, tabular), then the name, then type and provider; a three-step progress (Slot opened → Filled → Saved, each step also marked done/next in words); one teal button per card whose label names the result ("Open slot and fill", "Continue", "Confirm it's saved"); the highlighted card shows the shortcut as key caps (Alt+Shift+N) and a full teal ring.
- **Running state.** The card names the step being done ("Opening 9:30 AM slot…", "Searching patient…") with a small spinner, never a bare "Working…".
- **Field report.** A one-line summary ("7 filled · 1 needs you") that opens into the field list; it opens by itself when something needs a person, and those rows come first on a peach tint.
- **States.** First run shows a three-step checklist (connect the server, sign in, open the Eyefinity calendar) until done once. Loading, empty, signed-out and error each have a designed state with one action.
- **Toolbar icons.** 16/32/48/96/128px PNGs of the brand mark (peach #EFA283, teal #45A4B6, ink #14424C), drawn from the same numbers as `BrandMark.tsx`.

## Messages

Say what happened, then what to do, in under about 25 words, naming the button that does it. Buttons are verbs naming the result.

## Product name

"ChartFill" is a working name; the owner has not chosen a final one.
