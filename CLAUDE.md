# CLAUDE.md — automation-tool (ChartFill)

Chrome extension (WXT, Manifest V3, React, TypeScript) that carries the front desk's bookings, moves and cancels into
Eyefinity and sends the Eyefinity calendar to `dr-app-api`. Read `README.md`, `PRODUCT.md` and `docs/architecture.md`
first. Workspace map of all repos: `D:/dr-priya/docs/architecture.md`.

## Rules

- **The extension saves, but never guesses.** It presses Eyefinity's Save itself only when sure; otherwise it stops and
  leaves it to a person. Never auto-pick a patient except the exactly-one-row exact-match case (`pickRow.ts`).
- **Contract first.** Server shapes live in `docs/api-contract.md`; change it before the code that uses it.
- **No credentials in the repo or in storage.** The session token lives in `chrome.storage.session` only.
- Do not restyle; the design is settled (`DESIGN.md`).

## Commands

```
npm run dev      # dev browser with HMR
npm run compile  # typecheck (tsc --noEmit)
npm test         # vitest
npm run build    # production build -> .output/chrome-mv3
```

## Explaining things: standalone interactive HTML

Whenever you need to explain a feature, a system or a code change, always generate a standalone, interactive HTML
animation (one self-contained .html file, no build step, opens by double-click) instead of a long text explanation.
Save it outside the source tree unless asked, and link it.

## Verifier-driven work

Never call work done on your own say-so. Before changing code, name the verifier that will prove it; after changing
code, run it and loop until it passes. Report the actual output, including failures.

Verifiers for this repo:

- `npm run compile` (typecheck) and `npm test` (vitest); `npm run build` before finishing a change that touches entrypoints.

- Fixing a bug: first write a failing test that reproduces it, then make it pass.
- No verifier exists for the change? Say so and add one (or state exactly how it was checked by hand).
- Do not weaken, skip or delete a test to make it pass.

# CLAUDE.md

Behavioral guidelines to reduce common LLM coding mistakes. Merge with project-specific instructions as needed.

**Tradeoff:** These guidelines bias toward caution over speed. For trivial tasks, use judgment.

## 1. Think Before Coding

**Don't assume. Don't hide confusion. Surface tradeoffs.**

Before implementing:
- State your assumptions explicitly. If uncertain, ask.
- If multiple interpretations exist, present them - don't pick silently.
- If a simpler approach exists, say so. Push back when warranted.
- If something is unclear, stop. Name what's confusing. Ask.

## 2. Simplicity First

**Minimum code that solves the problem. Nothing speculative.**

- No features beyond what was asked.
- No abstractions for single-use code.
- No "flexibility" or "configurability" that wasn't requested.
- No error handling for impossible scenarios.
- If you write 200 lines and it could be 50, rewrite it.

Ask yourself: "Would a senior engineer say this is overcomplicated?" If yes, simplify.

## 3. Surgical Changes

**Touch only what you must. Clean up only your own mess.**

When editing existing code:
- Don't "improve" adjacent code, comments, or formatting.
- Don't refactor things that aren't broken.
- Match existing style, even if you'd do it differently.
- If you notice unrelated dead code, mention it - don't delete it.

When your changes create orphans:
- Remove imports/variables/functions that YOUR changes made unused.
- Don't remove pre-existing dead code unless asked.

The test: Every changed line should trace directly to the user's request.

## 4. Goal-Driven Execution

**Define success criteria. Loop until verified.**

Transform tasks into verifiable goals:
- "Add validation" → "Write tests for invalid inputs, then make them pass"
- "Fix the bug" → "Write a test that reproduces it, then make it pass"
- "Refactor X" → "Ensure tests pass before and after"

For multi-step tasks, state a brief plan:
```
1. [Step] → verify: [check]
2. [Step] → verify: [check]
3. [Step] → verify: [check]
```

Strong success criteria let you loop independently. Weak criteria ("make it work") require constant clarification.

---

**These guidelines are working if:** fewer unnecessary changes in diffs, fewer rewrites due to overcomplication, and clarifying questions come before implementation rather than after mistakes.
