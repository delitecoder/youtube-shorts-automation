# Studio dashboard — design system

Mode: operate (a phone-first control room for one owner). Light and dark follow the phone.

## Colour (owner palette, used with discipline)
- **Plum** `--plum` = structure and the channel's own numbers (the "Next up" card, Channel cards).
- **Pink** `--primary` = the one primary action per task (Request video, Save, Publish). Never decoration.
- **Orange** `--orange-fill` / `--orange-tint` = "needs you" and in-progress (production-line "now" step, needs).
- Status: `--ok`, `--warn`, `--bad` with their `-tint` backgrounds. No gradients, no neon, no glow.
- All colours are tokens on `:root`, redefined under `prefers-color-scheme: dark`. Never hard-code a colour.

## Type and shape
- Poppins (system fallback). Body 16px; h1 26px; card titles 17px/600; labels 13px/600 muted.
- Cards: `.sheet` — surface, 1px line, 18px radius, soft offset shadow. One card level, never nested cards.
- Controls ≥ 48px tall; segmented choices use `.seg` (active = raised surface).

## Components and states
- Buttons: `.primary` (one per task), default (secondary, outlined), `.quiet` (inline link action).
- Busy: any button started through `guard()` gets `aria-busy` (spinner, cannot double-press).
- Loading: empty `.list` shows a skeleton; `#app[aria-busy]` shows a thin top progress bar.
- Error: a failed page load shows `.page-error` with "Try again". Toasts: top on phone, bottom-right on desktop;
  `data-kind="error"` uses `--bad`.
- The production line `.track` (Idea → Script → Resources → Render → Publish) is the signature element.

## Layout
- Phone: single column, bottom tabs. ≥1000px: left rail, Home in two columns (work | channel + tools).
- Keep every element ID and `data-*` hook: `app.js`, `publish.js`, `insights.js`, `briefcheck.js` depend on them.
