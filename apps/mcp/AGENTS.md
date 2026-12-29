# MCP bridge

The admin page is server-rendered HTML styled with Tailwind v4 and Frost.
Tailwind scans only `src/adminView.ts` (the `@source` in `styles/admin.css`),
so admin markup and its classes live there.

## Design rules (Frost)

This project uses Frost, the design language of www.whexy.com. Values
live in `styles/frost/tokens.css`; components and blocks are described
by the `frost` skill, which also holds the page, component and review
procedures. Load it for any UI work. `apps/policy-editor` imports
`styles/frost` too, including classes this page does not use, so check the
editor before you change or remove anything there.

- Take every color, radius, shadow and font from `tokens.css`, and never write a hex code, px value or arbitrary `[...]` class outside it. A stray value is how a design drifts one screen at a time.
- Write semantic tokens (`text-ink-muted`, `bg-canvas`, `outline-accent`), not primitives (`text-neutral-500`). Names that say what a value is for survive a palette change.
- Use only the `neutral` grays. Warm or cool grays fight the colored glow behind the glass.
- Reach for a Frost class (`glass-card`, `panel`, `paper`, `btn-glass`, `segmented`, …) before writing utilities, and promote a pattern into `components.css` once it repeats three times. One definition keeps every instance identical.
- Put long-form text on `paper`, never on glass. Blurred, tinted backgrounds cost legibility over many paragraphs.
- Use `accent` (the dusty rose) only for link highlighting, focus rings and text selection. A single functional color stays meaningful only if it is never decoration.
- Keep color decorative and behind glass: tints and blobs at low opacity, `-z-10`, with content in `relative z-10`. Text and controls stay neutral so the page reads calm.
- Give depth with light, not lines: hairline `black/5` borders and `shadow-sm shadow-black/5`, never heavy borders or dark shadows. Heavy edges break the frosted look.
- Keep all content in the single `max-w-content` (720px) column. One column is the site's reading rhythm.
- Make page-level surfaces square and edge to edge below `sm`, and step the radius down when nesting (3xl > 2xl > xl > lg). Phone screens are too narrow to spend on gutters, and nested equal radii look misaligned.
- Use `text-sm` as the UI size, `font-title` (Lato) for headings and controls, and `font-article` (Fira Sans) for reading text. Two families with fixed jobs keep chrome and content distinct.
- Animate with `duration-150` for color and `duration-200` for everything else, and never lift past `scale-[1.02]`. Calm motion is part of the look.
- Give every new interactive element the accent focus ring (`focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent`). Keyboard users need to see where they are.
- Use no green, amber or red to signal status; show unavailable data in neutral tones inside the usual component shape. The system has no status colors yet, and color used loosely stops meaning anything.
- Build only states and variants that exist in the component reference. An agent that sees a documented-but-unbuilt variant will keep reaching for it.
- When a decision is listed in the open questions (dark mode, status colors, a new block, …), ask the user before choosing. Reasonable guesses quietly become the design.
