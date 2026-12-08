# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Existing: a Chrome extension (WXT, Manifest V3, React, TypeScript). The UI is a **side panel** about 400 px wide, plus a content script on `pm.eyefinity.com` and a small bridge on the scheduling web app's pages (patient search). Not a normal web page.

## Users

- **Front desk staff** work in Eyefinity (the EHR) all day with the side panel open beside it. They read the day's calendar, send appointments to the practice server, create approved appointment requests in the EHR scheduler, and review filled fields before clicking the EHR's own Save.
- **Dr. Priya Bhuta, OD** may use the exam-form fill (confirmed). Same panel.

Setting (confirmed): one clinic, a small team, one app lock code. Operators are mid-task in another tool; the panel must be glanceable.

## Product Purpose

Review-first automation for an EHR that has no API. It fills forms and reads the calendar; a person checks and clicks Save. It never submits a form itself. Success: appointments and exam data reach the EHR with the operator verifying each field, and nothing is guessed or overwritten.

## Positioning

The safety design is the product: an ambiguous or missing field is skipped and flagged, never guessed; an existing value is never overwritten; the server never sees the page; the human is the last step. Most autofill tools cannot say any of this.

## Operating Context

- Target: Eyefinity Encompass at `pm.eyefinity.com` only. Tabs today: Eyefinity tasks (bookings, moves and cancels from the scheduling web app to carry into Eyefinity), Appointments (send the calendar to the server), Settings. The Fill tab (capture a page's fields and fill them from a server) was removed on 2026-11-30; exam data entry will get its own tab.
- Server: `dr-app-api`. No sign-in of its own: the web app hands the extension its session when staff sign in (docs/api-contract.md, "Web app link"); the token lives in session storage.
- Sibling apps: the iPad check-in app and the scheduling web app (`appointment-web`).

## Capabilities and Constraints

- Side panel width is narrow and fixed by Chrome; it stays open while the operator works the page. Light mode.
- Per-field fill statuses exist and must stay legible: filled, unchanged, kept (already had a value), not found, invalid, unsupported, not ready; plus undo.
- Little PHI in the browser; the activity log stores counts and timestamps, never values.
- The Eyefinity "Add Appointment" dialog is bound to its real fields (read-only capture, 2026-11-25), and so is the "Add New Patient" form (2026-11-28). Working name "ChartFill" (placeholder).

## Brand Commitments

- Practice: Dr. Priya Bhuta, OD. Binding mark (confirmed by the owner): twelve petals, peach right and teal left, dark ink centre; peach #EFA283, teal #45A4B6, ink #14424C. Drawn in `drpriya-ptcheck-in/lib/core/ui/brand_mark.dart`; reproduce as SVG.
- Brand colours are the identity for the extension and the web app. They form one family with each other; the iPad app's ink-and-grey "Calm Clinic" is a relative, not a rule.

## Evidence on Hand

- Docs in `docs/` (architecture, product shape, API contract, mockup). No real patient data or usage numbers. Do not fabricate any.

## Product Principles

1. **The human is always the last step, and the UI makes that obvious.**
2. **Accuracy over automation.** A skipped, flagged field beats a wrong one.
3. **Glanceable.** The operator is looking at the EHR, not at us; status reads in a second.
4. **Say exactly what happened.** Per-field results in plain words; no raw JSON for operators.
5. **Never imply something was saved or sent when it was not.**

## Accessibility & Inclusion

WCAG AA contrast and full keyboard use (confirmed). English only for now.
