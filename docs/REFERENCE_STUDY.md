# Reference study: three motion-graphics Shorts (2026-12-01)

Made with `scripts/study_video.py` on the owner's computer: each video was cut into timestamped frames (4 per second for the first 3 s, then 1 per
second, plus every cut), measured, and the downloaded file deleted. Only frames and numbers were kept. Style reference only: nothing from these
videos (footage, text, logos, music) may be reused.

| | DLND-0I2FmM | j03DsSVIjDQ | Dtg6gmCV62U |
|---|---|---|---|
| What it is | "Elon Musk isn't just a CEO" brand-orbit explainer (After Effects) | "Most AI videos look the same / how to install it in 2 steps" (Remotion + Claude) | Glassy phone UI product reel (DaVinci Resolve Fusion) |
| Length | 9.5 s | 19.0 s | 15.2 s |
| Hard cuts | 0 | 0 | 2 (one at the end) |
| Average brightness | 223 / 255 (light grey) | 225 / 255 (warm cream) | 150 / 255 (light backdrop, dark phone) |
| Mean frame-to-frame motion | 10.6 | 4.0 | 42.0 |
| Accent | lime green on greys | terracotta on cream | pink/magenta on dark, blue UI accent |

## What each one does (read from the frames)

### DLND-0I2FmM (9.5 s, one continuous animation)
- 0.00 to 0.25 s: nearly empty light-grey canvas with a soft radial vignette; the name lands at 0.25 s: "ELON" then "MUSK" (the second word still blurry/light).
- 0.75 to 1.75 s: a small sub-line builds word by word under the title: "isn't just" then "a CEO" (each word blur-to-sharp, about 0.25 s per word). The pair rises to the top as the figure rises from the bottom edge.
- 1.75 to 3.0 s: the figure and a skyline rise with a thin lime-green orbit ring and dots circling the hands; the sub-line changes to "he's a business empire".
- 5 to 9 s: one beat per second: a white circle with a soft shadow holds a logo (Tesla, SpaceX, X, Neuralink, The Boring Company); each time a small grey label appears on the arc around it, so the list builds up around the circle.
- Type: bold grey sans, headline about 9 % of the width, sub-line about 3 %. Everything is centred. One accent colour.

### j03DsSVIjDQ (19.0 s, Remotion, one continuous animation)
- 0.25 to 0.75 s: a terracotta logo mark draws itself in (spokes grow), then the name types on to its right ("Claude Code"). 2.5 s: the name dissolves.
- 2.75 to 5 s: hook as a serif headline, line by line with blur-to-sharp: "Most AI videos look the same." then "One skill fixes that." (the second line dimmer first, the first line fades back).
- 6 to 7 s: kicker "-- THE MOTION DESIGN SKILL", headline "How to / install it" with the last words in the accent colour, an underlined sub-line "in 2 simple steps".
- 8 to 15 s: two numbered steps. Layout per step: small logo top-left, kicker "STEP 01 OF 02", a large outlined number "01" half off the top-right edge, a two-line serif title, then a white rounded input card with a typing caret and a round send button; after the send, a progress line "Installing the skill ... 100%". Two thin progress segments at the bottom show which step is active.
- 16 to 19 s: payoff "This video / was made / with it." with the last line in the accent colour and a small monospaced source line ("Skill on GitHub  owner/repo").
- Background: warm cream to peach gradient with slow blurred colour blobs, faint wave lines and a little grain. Type: serif headline about 6.5 % of the width, sans kicker and body.

### Dtg6gmCV62U (15.2 s, 3D phone mockup)
- 0 to 1 s: a tilted 3D phone swings into frame on a light grey backdrop with a soft contact shadow; the home screen fills with app icons that pop in.
- 2 to 3 s: the camera pushes into the screen; icons fly out toward the camera; a notification card slides in.
- 4 to 9 s: each beat zooms into one element of the screen and that element becomes the next screen: lock screen with a big clock and a music player, the camera app, a plane icon, then a glassy navigation arrow.
- 9 to 12 s: the camera plunges into the arrow and becomes a map; the blue route draws itself; the camera pulls back so the map is on the phone screen again.
- 13 to 15 s: the phone turns black and the logo and tagline appear on it.
- Glass UI: translucent rounded cards with soft shadows, thin highlights, large friendly type for the one number or word that matters (the clock).

## What they have in common (this became rules.md section 12)
1. Light, quiet canvas; one accent colour; near-black text; no neon or glow.
2. One continuous animation instead of cuts; something new every 1 to 2 s.
3. Words arrive one at a time with blur-to-sharp; titles then stay still.
4. Scenes hand over by blur cross-fade or by zooming into the next element.
5. The interface or mechanism is drawn (cards, typing, progress, orbits, maps) rather than described.
6. Problem, promise, numbered steps, proof, small source line.
7. Safe zones: nothing important in the bottom ~18 %.

## How the editor follows it
- `rules.md` section 12 holds the measurable rules; `.claude/agents/storywriter.md` tells the writer how to design graphics for them.
- `src/studio/video/hyperframes.py` has a light "paper" palette and look (`CSS_PAPER`), used for the content videos.
- Remotion cards (`renderer/remotion`) use the same light look and type scale.
- The 3D phone idea maps to the existing `three` scene type in `renderer/hyperframes/three_scenes.js`; add a phone template there when a topic is about an app.
