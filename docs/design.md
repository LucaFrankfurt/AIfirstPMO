# Design

The rules the interface follows, and the ones it is being brought back to.

This is a working document rather than a description of a finished thing: the port to Tailwind and
Radix is under way, so some of what follows is **how it is** and some is **what a screen must look
like once it has been touched**. Each section says which.

## The idea, in one paragraph

Quiet by default. One accent colour, hairline borders, almost no shadow, and no decoration that is
not carrying information. A project tool is looked at for six hours a day; anything that shouts on
the first morning is something somebody is still flinching at in week three. Colour means *status* —
overdue, blocked, done — so a colour spent on chrome is a colour that no longer means anything when
it appears on a task. Density is high enough to see a working set at once and no higher.

## The workbench: a rail, a panel, the work, and what is open beside it

The window is read from the left, and each strip answers one question. The **rail** says which of
the five areas you are in. The **panel** beside it lists that area's places. The rest is the
**work**, flush to both, and on a wide window what you open from a list stands **beside** the list.

- **Five areas, and one list of places.** Today, Projects, Talk, Library, Business — `AREAS` and
  `DESTINATIONS` in `kernel/design-system/nav.ts`. The sidebar had grown to nineteen links with the
  project tree under them, so the first project started 954px down a 900px window and every new
  module pushed it further. A new screen goes in an area, not on the end of a list. Five is also
  what a phone's bar has room for, which is why both draw the same ones.
- **One filled button per screen, and it is in the header.** It names what this screen makes. The
  way back, the title, the tabs and that button are the header; what narrows a list is in the bar
  above the list.
- **A list of places belongs in the panel, once.** The conversations are under *Talk* the way the
  projects are under *Projects* (`chat/chat-list.tsx`). They were a second column on the chat's own
  screen, beside the panel, so a laptop showed three columns of navigation before the first message.
  Where no panel stands — a phone, a tablet, one folded away — the screen draws the same list itself;
  `PanelStands` in `narrow.ts` is how it knows.
- **A card says what a board is read for.** Its key, its title, its labels, when it is due, how much
  it matters and whose it is. The cycle, the module and the points were on every card too, the same
  word on most of them; they are in *View → Show on cards* for whoever plans by them.
- **A row of facts is text.** A label, a date, a project or an estimate on a row is written in the
  row's own ink, a dot before it where a colour belongs to it. They were chips: one screen of tasks
  drew 112 of them, of which 5 could be pressed, and a thing that looks like a button and is not one
  teaches people that buttons do nothing. A `Chip` is for something chosen that can be taken away.
- **Priority is one ink.** Bars, more of them for more of it, and red only for urgent. Orange for
  *high* beside orange for *due today* made two different things the same colour.
- **A date says how it stands to today.** *Tomorrow*, *3 days late*, then the date — `dueWord` in
  `format.ts`. The word carries it; the colour only agrees.

## Tonal: surfaces, the accent's container, glass

The interface is Material 3's idea of a surface, kept quiet. Layers are told apart by *tone* rather
than by a box around each of them: a dark rail (`--rail`), a tinted panel (`--bg-sunken`), the work
on `--bg`, and the steps between — `hover`, `fill`, `active` — tones of the same hue. Hairlines stay
where they carry structure, between the rows of a list and at the edge of a column.

- **One hue.** Every neutral, the rail and the accent are steps of `--hue` in `oklch()`, whose first
  number is lightness as an eye reads it. The status colours are deliberately not on it, and of the
  chart series only the first is near it.
- **"You are here" is the accent's container.** The current area, the row a pane was opened from, a
  chosen option: `--accent-soft` with the accent as ink. The filled accent is kept for the one action
  a screen is for.
- **A control is drawn as one.** A secondary button has a hairline and the surface it stands on, a
  quiet one has neither until the pointer is on it, and `danger` is red in ink and edge. Corners are
  `--radius-sm`. Buttons were pills on a grey fill, which next to round chips on the same fill was
  one shape for two things.
- **Glass only over content.** Menus, the header a list scrolls under and the phone's bar are
  `--glass`, and a popover is not: it holds fields and grids of numbers, and where the blur is
  done in software or not at all the form behind was legible between them. Glass is opaque enough
  that the faintest ink clears 4.6:1 with solid `--fg` behind it, and fully opaque for anybody who
  asked for less transparency or more contrast, and in a browser that cannot blur. A card in the
  flow of the page is never glass.

`/design` shows every primitive in every state, and the browser checks walk it in four modes.

## Layers, which decide who wins

`app.css` has two halves and the boundary between them matters more than it looks.

The top is Tailwind's: `@import "tailwindcss"`, the `dark` variant, the two animations, the phone
helpers, `@theme inline`, and the token blocks. Everything after that — every hand-written rule
still waiting to be ported — sits inside **`@layer components`**.

That one line is the reason a ported element behaves. `@import "tailwindcss"` puts every utility in
`@layer utilities`, and CSS gives *unlayered* rules precedence over every layer no matter their
specificity. While this file was unlayered, `h1, h2, h3, h4 { margin: 0 }` beat `mt-5` on a heading,
`p { margin: 0 0 0.75em }` beat `m-0`, and the global focus outline beat `outline-none` on a button
that had already drawn its own ring. Every one of those was silent — the class was in the DOM and
did nothing.

So the order is the documented one, and the rules follow from it:

| | |
|---|---|
| `theme` | the tokens |
| `base` | preflight |
| `components` | **everything hand-written in `app.css`** |
| `utilities` | every Tailwind class |

- **A utility beats a legacy rule.** That is the premise of an incremental port: touching a screen
  means its classes now describe it, whatever the old stylesheet said.
- **A legacy rule that must beat a utility goes in `@layer utilities` with a doubled selector.**
  There are exactly three — `hide-sm`, `only-sm`, `not-sm` — because they set `display` and have to
  beat a `flex` sitting on the same element. Inside one layer specificity decides, so
  `.not-sm.not-sm` wins. Adding a fourth is a decision, not a shortcut.
- **`scripts/unstyled.mjs` compares the classes the source uses against the ones the stylesheet
  defines.** Run it after a build. A class name is a string, so nothing else can tell you that
  `class="field"` stopped meaning anything — which is what happened when the port deleted `.field`
  and left seventy-six call sites behind.
- **`packages/web/test/forms.test.ts` catches the rest of what a codemod does quietly**: a form
  whose submit button lost `type="submit"`, a `htmlFor` pointing at nothing, and two utilities in
  one string that contradict each other.
- **`packages/web/test/reachable.test.ts` asks whether a phone can get there.** Every top-level
  route has to be in `kernel/design-system/nav.ts` — which the panel and a phone's area screens both
  draw, through one component in `Areas.tsx` — or named in the test with the way it is reached. This is not hypothetical: chat was
  desktop-only for a while, and budgets, the timesheet and the register shipped switched on,
  visible in the sidebar, and unreachable on a phone, because the two navigations were two
  hand-written lists and only one had been remembered.

## Width is not the window

The three helpers that switch a control between its wide form and its compact one — `hide-sm`,
`only-sm`, `not-sm` — are **container queries on `.main`**, not media queries on the viewport. The
distinction is the whole point:

When the panel appears it takes its own width out of the screen beside it, so a window that has just
grown wide enough for it leaves the content *less* room than it had a pixel earlier. That was found
with the old sidebar, which arrived at 900px and took 248: keyed to the window, the wide project
header rendered into what was left and did not fit — its controls wrapped onto a second row, drew
over the tab strip below, and squeezed the title to nothing, for forty pixels of window that are a
laptop not quite maximised. The panel comes later, at a width that leaves the threshold below intact,
and a task docked on the right takes its share the same way. Nobody finds either by looking at one
screenshot.

- **The threshold is 764px of content**, which is what the busiest bar in the app needed when it was
  measured, in German, the longest of the three languages: the row of tools above a task list, with
  five layout buttons in it. It carries two now and the rest are in its *View* menu, so there is room
  to spare. That row used to be the project header, with the title and the add button in it as well;
  at 1024px in German it ran 284px past its room and squeezed the title to six letters. The header
  carries only what belongs to the page, and the row stands above the list.
- **Every use of the three must be inside `.main`.** A container query with no container never
  matches, so a label moved into the sidebar, or into a dialog (Radix portals those to `<body>`),
  would not turn compact — it would vanish.
- **`container-type` does not make `.main` a containing block for `position: fixed` descendants**,
  whatever layout containment usually implies. The selection bar still positions against the
  viewport and still carries `--sidebar-width` in its inset — the rail and, where it stands, the
  panel. This was checked in a browser after being written the other way, which put the bar under the
  sidebar.
- **Nothing in a one-row bar may `flex-wrap`.** `.header` is `--header-height` tall and scrolls
  sideways when its contents do not fit; a second row has nowhere to go and lands on whatever is
  beneath it. The exception is made on purpose and says so: a header given `tabs` is `.with-tabs`,
  has the tabs beside the title where the column is wide and a second row of its own where it is not,
  and tells everything sticky below it which of the two it is.
- **A bar's title carries `min-w-[72px]`, never `min-w-0`.** The floor is what makes "the header
  scrolls rather than squeezing the title away" true, and a utility saying `0` silently removes it.

`node scripts/responsive.mjs` (`npm run check:responsive`) walks every screen from 340px to 1600px
in 20px steps and asks whether the page scrolls sideways, whether a one-row bar is taller than
itself, whether a header control reaches over the tabs, and whether a title — or a field — has been
squeezed away. The field question was added after the mailbox editor shipped with its host input at
a content width of zero, on a screen the walk could not reach because the feature was switched off.

## Colour is measured, not eyeballed

The person who picks a grey can always read it. That is the whole problem, so none of this is
settled by looking:

`node scripts/contrast.mjs` (`npm run check:contrast`) walks every screen in its list in **four
modes** —
light and dark, desktop and phone — and for every element that renders text computes the real
background (walking up through transparency and blending as it goes) and the WCAG contrast against
it. The floor is 4.5:1, or 3:1 for large text.

Everything it found the first time it ran had been there since long before the port:

| | Was | Now |
|---|---|---|
| `--fg-muted`, light | 3.20 on white, 2.88 on a hovered row | ≥ 4.6 on every surface |
| `--fg-muted`, dark | 4.17 on the page, 3.89 on a card | ≥ 4.6 on every surface |
| `--danger` / `--ok`, dark | 3.06 and 3.92 — never re-stepped | re-stepped for the dark surface |
| `--warn`, light | 2.65 | re-stepped |
| Avatar initials | 6.7:1 on a blue one, 1.6:1 on a yellow-green one | ≥ 4.6 on all of them |
| White on `var(--accent)` | 5.4 light, 3.5 dark | `var(--accent-fg)`, which is what that token is for |

**Avatars solve their own lightness.** A fixed `hsl(hue 62% 52%)` cannot work, because lightness is
not brightness: at the same 52%, blue gave white 6.7:1 and yellow-green gave 1.6. `colorFor` now
binary-searches the darkest-necessary lightness per hue and caps it at the old 52%, so every avatar
that already worked is untouched and only the ones that did not get darker.

**Solve for 4.6, not 4.5.** Rounding a solution to six hex digits moves it by a hundredth or two, and
every value solved at exactly the floor landed on 4.48 — passing the maths and failing the check.

**Touch targets**, checked on the same run: the rule is 36px, or 32 inside a dense row that is itself
clickable. **Chips are 32px** — they were 22, which is a comfortable label and a poor button. What is left below 32 is a timeline bar, a disclosure
triangle and the sync pill: marks and indicators rather than controls, and each is reachable another
way. A control whose *parent* carries the padding is the case to watch — the group-collapse toggle
looked like a 35px row and answered to 19px of it.

## Tokens

Everything visual comes from a CSS custom property in `styles/app.css`, in one of two ways, and
which one depends on a single question: does the value change with the theme?

- **Colours and shadows do.** Their values live in `:root` and the two dark blocks, and
  `@theme inline` points Tailwind at them, so `bg-raised` and `var(--bg-raised)` are the same value
  and always will be.
- **Radius and type do not.** They are declared in `@theme static` and nowhere else, which makes
  that block the one source: `rounded-sm` in a component and `var(--radius-sm)` in a hand-written
  rule read the same line. The block starts with `--radius-*: initial` and `--text-*: initial`, so
  Tailwind's own steps (`rounded-xl`, `text-sm`) do not exist at all rather than sitting beside
  ours as an easier option.

The radii used to be aliased like the colours, under Tailwind 3's names. `--radius-DEFAULT` is not
a key Tailwind 4 reads, so a bare `rounded` fell back to Tailwind's own 4px and the port wrote
`rounded-[var(--radius)]` instead, everywhere. Nothing reported it, because nothing was broken in a
way a check could see: the class existed and drew a corner.

The consequence is worth stating once, because it is what made a gradual port possible: **dark mode
needs no `dark:` variants.** The variables are redefined under `[data-theme='dark']` and under
`prefers-color-scheme: dark`, so a Tailwind class built on a token is already correct in both
themes. A ported screen and an unported one cannot disagree about a colour.

### Surfaces and ink

| Token | Tailwind | What it is for |
|---|---|---|
| `--bg` | `bg` | the page |
| `--bg-sunken` | `sunken` | what sits *beside* the content — the panel, an empty state |
| `--rail` / `--rail-on` | `rail` / `rail-on` | the strip with the areas, and the one you are in; `--rail-fg` and `--rail-on-fg` are its inks |
| `--bg-raised` | `raised` | cards, sheets, menus, anything with an edge |
| `--bg-hover` / `--bg-active` | `hover` / `active` | the two interaction states, never a colour of their own |
| `--fg` | `fg` | body text and headings |
| `--fg-soft` | `soft` | labels, secondary text, icon buttons at rest |
| `--fg-muted` | `muted` | hints, timestamps, placeholders — *never* something you must read |
| `--line` / `--line-strong` | `line` / `line-strong` | hairlines, and the edge of a control |

Three levels of ink and no more. A fourth grey is how a hierarchy stops being one.

**All three are readable, including the faintest.** `--fg-muted` is for hints and timestamps, and
"not important" is not an exemption — it was #8b909b, which is 3.20:1 on white and 2.88 on a hovered
row, and it carried the tab labels. Both themes now solve it for 4.5:1 against `bg`, `sunken`,
`raised`, `hover` and `active`. The hierarchy is intact: 16.9 / 8.2 / 5.5 on the page.

### Accent and status

`--accent` is the only brand colour, and it means **"this is the action"** or **"you are here"**.
`--accent-soft` is its background for a chip or a selected row; `--accent-fg` is what goes on top of
it.

`--ok`, `--warn`, `--danger` mean exactly what they say, and are **reserved**: a warning colour used
for emphasis is a warning nobody will believe. They always ship with a word or an icon as well as
the colour, because roughly one reader in twelve cannot separate the red from the green.

**Dark re-steps them, it does not reuse them.** They are text colours as often as they are fills —
`late` is a red word, a due-today date is an amber one — so each has to clear 4.5:1 against the
surface it lands on. Reused unchanged, the light theme's red measured 3.06 against the dark page and
its green 3.92. Amber was already fine and stays. Same rule the chart pair follows.

Charts get `--chart-1`, `--chart-2` and `--chart-3` for series that are different things, and
`--stage-1` to `--stage-3` for steps of one thing — committed, invoiced, paid — which are one hue
getting darker. All six are re-stepped rather than flipped for dark. See
[`insights.md`](insights.md).

### Radius, shadow, motion

| Class | Token | Where |
|---|---|---|
| `rounded-xs` | `--radius-xs`, 4px | marks, swatches, code, a focus ring's corner |
| `rounded-sm` | `--radius-sm`, 8px | controls, chips, a row's hover |
| `rounded` | `--radius`, 12px | cards, fields, menus |
| `rounded-lg` | `--radius-lg`, 16px | popovers |
| `rounded-xl` | `--radius-xl`, 28px | sheets and dialogs |
| `rounded-full` | — | pills, dots, avatars |

The same steps as Material's shape scale, extra-small to extra-large. `xs` came last: the
hand-written rules had 2px to 7px corners on things too small for 8px — a legend swatch, a chart
bar, inline code — and rounding them to 8px would have made marks into blobs.

**Nothing else**, in the TypeScript or in `app.css`. `npm run check:tokens` refuses an arbitrary
`rounded-[…]`, one of Tailwind's own steps, a `borderRadius` written as a number in a style object,
and in the stylesheet any corner that is not `var(--radius…)`, `0`, `50%` or `999px`. A corner that
is half its box's height was a pill spelled as a number, and became `999px`.

Two shadows: `shadow-sm` (`--shadow-sm`) for a raised control, `shadow` (`--shadow`) for something
floating over the page. A card in a list gets a border, not a shadow. In the stylesheet a box-shadow
with no blur passes — it is a ring, a focus outline or a drop line drawn without moving the layout,
which is geometry rather than elevation; one with a blur has to be one of the two.

Motion is short and only ever confirms something happened: the enter and exit of a menu or a sheet.
Everything honours `prefers-reduced-motion`, and the Radix components carry `motion-reduce:animate-none`.

## Type

The system stack — `-apple-system`, `Segoe UI`, `Roboto` — because a project tool should look like
the machine it is running on, and a webfont is a second network request before anybody can read
anything.

**The scale.** Each step is a class, declared in `@theme static`:

| Class | Size | Where |
|---|---|---|
| `text-caption` | 11.5px | chips, counts, timestamps |
| `text-label` | 12.5px | labels, secondary rows, hints |
| `text-body` | 13.5px | body: task titles, menu items, buttons |
| `text-title` | 15px | a sheet title, a section heading |
| `text-headline` | 19px | a screen title, the title being edited |
| `text-display` | 26px | the title of a page being read |
| `text-input` | 16px | anything typed into on a phone — see below |

Five sizes for the interface, and two that are not a matter of taste: a page read as a document
has a title larger than any screen's, and a field on a phone has a floor set by iOS.

**There is nothing else, in the TypeScript or in `app.css`.** `npm run check:tokens` refuses an arbitrary
`text-[…px]`, Tailwind's own `text-sm` and its siblings, and a `fontSize` written as a number in a
style object. When the steps became classes, every arbitrary size was folded onto the nearest one:
`12px` became `text-label`, `13px` became `text-body`, `11px` and `10px` became `text-caption`, and a
`14px` heading became `text-title`. A half-pixel either way, on purpose this time.

The hand-written rules followed later, and the same way. They held **26** font sizes from 8px to
26px — not a scale but an accumulation, half a pixel of difference being a decision nobody made on
purpose. Each became `var(--text-…)` at the nearest step, a tie going up, and `body` with them, from
14px to 13.5px. One heading could not take the nearest: a markdown `h1` (22px) and `h2` (18px) both
round to 19px, so the `h1` went up to `text-display` to keep the two apart. What stays off the
scale is named in `tokens.mjs` with the reason: the guide's diagrams, which draw the app in
miniature; an emoji in a picker, sized as an icon; and a canvas label counter-scaled against the
zoom. The tab bar's labels were a fourth, because at the caption step "Aufgaben" ran into
"Posteingang" on a 340px phone. The bar holds the five areas now, each one short word, and they fit.

**The steps carry no line height.** Every one of them replaced an arbitrary size, and those set the
size alone; a step that also set a line height would have moved every line of text it touched,
which is a design change of its own and not this one.

**`cn.ts` has to know the steps by name.** `tailwind-merge` recognises Tailwind's own sizes and an
arbitrary length, and files every other `text-*` under colour — so `cn('text-label', 'text-muted')`
would come back as `text-muted`, the size deleted without a word. `TYPE_STEPS` in `cn.ts` tells it,
and `check:tokens` fails when that list and the stylesheet disagree.

**16px is the floor for anything typed into on a phone.** Below it iOS zooms the page in on focus
and never zooms back out. The `Input` component handles this with `text-input sm:text-body`, and so
does the chat composer. It took two fixes to get there: a placeholder that wraps counts towards a
textarea's `scrollHeight` (61px of content in a 38px box, measured), so it is `placeholder:truncate`;
and the field is refitted when the window changes size, because the font changes at 640px and a
height measured at 13.5px held 16px text three pixels short.

## Layout

Mobile-first. Three breakpoints that matter, all about the *window*, because they decide what the
window contains:

- Below **600px**, a phone held upright: the areas are the bottom bar, each opens the screen that
  lists its places, and a sheet takes the full width.
- From 600px the areas are the rail — a phone on its side, a tablet, a window dragged half across a
  laptop. The bottom bar wastes a landscape screen's scarcest direction. An area's button opens its
  panel over the work, because there is no room beside it.
- From **1100px** the panel has room and stands there, unless somebody folds it.
- From **1400px** a task has room beside the list it was opened from, and docks there instead of
  opening as a sheet (`ui/pane.tsx`). Nothing behind it is locked, so what a dialog does for a
  keyboard is done by hand: it takes the focus, Escape closes it, and the focus goes back to the row.

**The columns are as wide as somebody makes them.** The panel, the inbox beside the day and an open
task each have a line that can be dragged (`ui/divider.tsx`); arrow keys move it, Home and End take it
as far as it goes, and a double click or Enter gives the original back. The component only says what
was asked for. The least and the most are a `clamp` in `app.css`, so they follow the window: 400px
always stay for the list, and a width chosen on a large screen gives way on a small one and is there
again afterwards. It is kept on the device, like whether the panel is folded.

`PANEL_QUERY` and `DOCK_QUERY` in `narrow.ts` render the last two and `app.css` lays all of them out;
the two have to agree, and `check:figures` holds this list to them.

Everything about whether a control fits is about the *content column* instead, and asks `.main` —
see [Width is not the window](#width-is-not-the-window). The two are not interchangeable and the
bug that proved it lived at 910px.

The stylesheet also breaks at 699, 800, 900 and 1000; those are accidents to be folded into the ones
above (or into Tailwind's `sm`/`lg`) as screens are ported.

Spacing is Tailwind's 4px scale. The rail is `--rail-width` (80px), the panel beside it 224px unless it was dragged, the
two together `--sidebar-width`, and the header `--header-height` (56px), because two things need to
agree about each of them. `--gutter` is the third: the inset of a header, a list row and a page's
text, 14px on a phone and 28 beside a rail, so that a title and the first word of the row under it
start on one line.

**Touch targets are 36px or more**, which is what the `default` button size is. `iconSm` (32px) is
for a control inside a dense row where the whole row is also clickable.

**An index leads with the list, not with the summary.** A page called Budgets exists to open a
budget, and the roll-up above it is context. On a desktop the ordering barely shows — a row of
tiles is 120px and the list is still on screen. On a phone the same tiles stack two-by-two, two
chart cards follow, and the first budget starts 665 pixels down an 844-pixel screen: somebody who
opened the page to open a budget met analysis, scrolled once, met more analysis, and concluded
there were none. So the list comes first at both widths — one reading order, not two.

The corollary is about the rows themselves. A wide table scrolls sideways inside `.table-wrap`,
which is fine for a column somebody goes looking for and not fine for the one figure the row is
about. Where the useful number is off to the right on a phone, it goes under the title as a
`row-sub row-sub-sm` — the second class being the same container query as `hide-sm`, so the line
appears only where the columns it summarises are not already visible.

## Two controls must not be the same drawing

The icon set had `list` and `menu` as the same three horizontal strokes. That was invisible on a
desktop, where both carry a word beside them, and obvious on a phone, where neither does: the
header put the layout switcher and the display menu side by side and the row read as **two
hamburgers that did different things**.

- `list` is bulleted now — it is a list *layout*, not a menu.
- The display control has its own `sliders`, because it sets grouping, sorting and what is shown.

The rule this leaves: **if two controls can appear in one row, they need two glyphs.** Adding a path
that duplicates an existing one is a decision to make deliberately, and there is exactly one place
to check — `ICONS` in `kernel/design-system/ui/icon.tsx`.

**A property is its name and its value.** The task's fields are two columns of pairs, one column on
a phone, and the value is what you press. They were a wrapping row of buttons with an icon each, and
which of nine icons was the milestone was something you learned. The six that most tasks use are
always there; the rest are behind *More fields* until one of them is set, so an empty field costs a
line only where somebody asked for it.

**A form is a form.** Three label-and-control pairs sit in one line on a desktop. Letting them wrap
onto a phone gave three rows each trailing a wide empty gap — the height of a form with none of the
tidiness. Below `sm` they get one row each, label at the start, control at the end, ends aligned.

## Components

The primitives live one to a file in `kernel/design-system/ui/`, and the interactive ones are Radix
underneath.

| | Built on | Why not by hand |
|---|---|---|
| `Sheet` | Radix Dialog | focus trap, focus restored to the opener, the rest of the page hidden from a screen reader, scroll position kept |
| `MenuButton` | Radix DropdownMenu | arrow keys, Home/End, typeahead, `role=menu` with matching item roles, flipping when there is no room below. A menu with a filter box is ours on top of that: the box keeps the focus, the first match is highlighted, Enter chooses it and the arrows walk the rows, told to a screen reader through `aria-activedescendant` |
| `Tooltip` | Radix Tooltip | appears on keyboard focus, not only under a pointer |
| `Button` | CVA | one focus ring, one disabled state, one height table |
| `Input`/`Select`/`Textarea` | CVA | one focus treatment, and the 16px rule above |
| `DateField`/`DateTimeField`/`MonthField` | Radix Popover | a month that starts on Monday in every language, *today* and *tomorrow* as buttons, and arrow keys — the browser's own differs per system and starts the week where the system says |
| `Pane` | — | a task beside its list: a region rather than a dialog, so the list still answers |
| `DataTable`/`Th`/`Td`/`Tr` | CVA | what a cell is — `numeric`, `optional`, `wraps`, `lead` — as a prop, so a misspelling is a type error rather than a cell that looks slightly wrong |

`Select` is still the browser's `<select>`, and is drawn as ours where the browser allows it:
`appearance: base-select` gives the list our surface, row height and tick. Chromium has it, and
WebKit has learned it. Where a browser has not — Firefox, and a Safari from before — the same list is
opened on the same element by `ui/select-list.tsx`: the `<select>` stays, so a label, a form, a screen
reader and `onChange` find what they always found, and only the opening is ours. A phone keeps its own
wheel everywhere. `check:engines` opens one in all three, by mouse and by keyboard.

Still hand-written and still candidates: `Checkbox` and `Tabs`.

### Icons

One name per drawing in `kernel/design-system/ui/icon.tsx`, typed as `IconName` so a shape that does
not exist is a compile error rather than three quiet dots. The drawings are `lucide-react`'s and
nothing else's: the set drawn by hand here had a second stroke weight and a second idea of how big a
glyph sits in its box.

One size per context: 20px in the rail, 17px in the panel, 16px inline, 13–14px inside a small
button.

A project without an emoji of its own is the first letter of its name on its own colour (`ProjectMark`),
not a folder: a column of identical folders is a column that says nothing.

## Rules that are not about looks

These are the ones that decide whether the thing is usable, and they are checkable.

1. **Focus is always visible, and only for the keyboard.** `focus-visible`, never `focus`. A ring on
   a mouse click is noise people learn to ignore, and then they ignore it on Tab too.
2. **Every icon-only control has an `aria-label`.** A tooltip is not a name — it is decoration that
   happens to contain the same words, announced inconsistently and never shown at all on a
   touchscreen. `Button` and `MenuButton` derive the label from `title` when the control has no
   words of its own, so a call site cannot forget; a raw `<button>` that skips them is caught by
   the source check in `forms.test.ts`. The derivation is *conditional* on there being no visible
   text, because an `aria-label` **replaces** the words on screen — a label that drifts from them
   is a control a voice-control user can see and cannot say.
3. **Colour is never the only carrier.** Status has a word or a shape beside it.
4. **An empty state says what to do next**, and links to the guide where there is one. `Empty`
   exists for this; a blank panel is a dead end, and a dead end is where somebody decides the tool
   is broken.
5. **Nothing that writes is shown to somebody who may not write.** `useCanWrite()`, once, rather
   than `role !== 'guest'` in fifteen places.
6. **A destructive action is confirmed and says what it will destroy** — `useConfirm()`, with the
   name of the thing in the sentence.
7. **Text is translated, always.** Three catalogues with enforced key parity; a string in a
   component is a bug the walkthrough catches on its German walk.
8. **What you have to hit is at least 24×24.** The *target*, not the drawing: a 15px checkbox in a
   24px wrapper that carries the click is fine, and padding is how that is done — `.select-box`
   and the guide's step dots both look exactly as they did. `node scripts/a11y.mjs` measures the
   rendered boxes rather than the source, and knows about the wrapper.
9. **The heading outline has no holes in it.** One `h1` per screen, `h2` for the sections under it,
   and nothing skipped — a screen reader's heading list is the outline, and a hole in it is a
   screen somebody has to read linearly. `SectionHeading` renders `h2` for exactly this reason.
10. **The landmarks are real elements and are told apart.** One `<main>`, and any second `<nav>` or
    `<aside>` carries an `aria-label` — two entries called "complementary" name nothing.

## What the accessibility pass found

`scripts/a11y.mjs` drives a real browser and reads the real computed styles, for the same reason
`contrast.mjs` does: "it has an `aria-label` somewhere" is a claim about source, and what matters is
what the accessibility tree ends up holding. It is deliberately not an axe-core wrapper — this
project ships no runtime dependencies, and the rules that matter for an icon-button-dense project
tool are a narrower and stricter set than a generic ruleset applies.

The first run reported **44 problems on desktop and 36 on mobile**. What they were, because the
shape of the list is more useful than the count:

- **Six icon buttons named only by a `title`** — the whole layout switcher (Board, List, Table,
  Calendar, Timeline) and *New project*. On a phone, six identical grey squares.
- **One icon button with no name at all**, and it removed a person from the workspace.
- **Three fields named only by their placeholder** — both password boxes and the new-team field. A
  placeholder disappears the moment somebody types, which is exactly when "which box am I in"
  gets asked.
- **Two screens with no `h1`**, and a `SectionHeading` that rendered `h3` directly under one, so
  every settings screen had a hole in its outline.
- **No `<main>` anywhere**, including the sign-in page. `.main` was a class name.
- **Twenty-six targets under 24×24**, including the checkbox in front of every task in the app.
- **Zero focus-ring failures.** The `focus-visible` rule in `buttonVariants` had already done its
  job everywhere, which is what a rule in one place is for.

And one thing that was not an accessibility problem at all but was found by looking: the sync
indicator's dot carried `chipDot` and not `dot`, so none of the four colours keyed on
`.status-pill .dot` — green, amber, red, and the pulse while syncing — had been drawing anything.
On a desktop the word beside it covered for that. On a phone the word is hidden, and the status
indicator was an empty circle.

## Porting a screen

The port is deliberately incremental. The order inside one screen:

1. Replace `.btn`, `.input`, `.card` with the components. Do not re-style them inline.
2. Replace `style={{ … }}` with Tailwind classes. The inline style props that are left are the main
   reason two screens that should look the same do not. A value that comes from data — a label's
   colour, a bar's width — stays a style; a size or a corner never does.
3. Sizes, radii and shadows are already steps — `check:tokens` sees to it, in the TypeScript and in
   `app.css`. A rule moved out of the stylesheet keeps its step as the class of the same name.
4. Delete the CSS class from `app.css` **once the last screen stops using it, and not before** —
   `node scripts/unstyled.mjs` after a build is how you know. This is the step that went wrong: the
   commit that added the field components deleted `.field` while seventy-six `<div class="field">`
   were still on screen, and every form in the app lost its spacing without a single error.
5. Walk the screen with the keyboard only, and once at 390px wide.
6. Run `npm test` — the source-level checks in `packages/web/test/forms.test.ts` catch the four
   things a codemod breaks silently — then `npm run check:tokens`, `npm run check:css`,
   `npm run check:responsive`, `npm run check:contrast` and `npm run check:a11y`.

`app.css` was meant to be the progress bar: **1,862 lines** when the port started. It stopped being
one, because the screens that arrived after the port began brought hand-written rules of their own
faster than ported screens removed old ones, and the file grew. A line count measures the file, not
the port. What a screen being ported can be held to is the list above, and the checks in step 6.

## What stays in CSS, and why

The port is not aiming at zero. Three kinds of rule belong in the stylesheet and moving them would
make the code worse:

- **The tokens and the reset.** Everything else is built on them, including Tailwind's own theme.
- **`.md` — the rendered markdown.** That HTML is produced by `renderMarkdown` as a *string*, on the
  server as well as in the browser: a shared page and a notification email go through the same
  renderer. It cannot carry Tailwind classes, so its styling is CSS by necessity rather than by
  preference.
- **Bespoke layout scenes**: the gantt grid, the roadmap, the planner rows, the board columns, the
  guide's animated diagrams. These are one-of-a-kind geometry, often with keyframes and
  `grid-template` maths. A component's worth of utility classes describing a single chart is not
  more maintainable than the twelve lines of CSS it replaces; it is the same thing, written where it
  is harder to read.

Everything that is a *component* — anything that appears twice — is Tailwind. Where that is not yet
true, it is said here rather than left to be found:

- **The data table** was `.task-table`, a block of descendant rules that each cell opted into by
  class name. It is `DataTable`, `Th`, `Td` and `Tr` in `ui/data-table.tsx` now, with `numeric`,
  `optional`, `wraps` and `lead` as props — `lead` and not `title`, which is HTML's tooltip
  attribute. What stays a class is `table-wrap`, the box a wide table scrolls in: `check:responsive`
  knows it by name as a scroller that is meant, and the rule that lets it shrink inside a grid is
  about its parent, which no prop on the table can reach.
- **The long tail.** Most of the remaining classes are used by one screen each — `secret-flag`,
  `agenda-card`, `review-finding`, `ballot-mark` and their like. They are components of one screen,
  and they move when that screen is next worked on, by the steps in "Porting a screen" above.
- **Hooks.** Some class names stay on elements with no rule behind them, because the walkthrough
  finds things by them: `check-row`, `stat`, `kpi-row`, `stat-label`, `stat-value`, `mono`, `toast`,
  `empty`, `sheet`. `scripts/unstyled.mjs` names each with the reason, which is how a hook is told
  apart from a class whose rule went missing.
- **Form layouts and figure tiles** were classes and are now strings in code — `formField`,
  `formRow`, `checkRow` in `ui/field.tsx`, the tile and its `Stat` component in `ui/stat.tsx`,
  `pageBody` in `ui/page.ts`, `noticeWarn` in `ui/notice.ts`. Strings rather than components because
  several hundred call sites already wrote them as classes on plain elements, and the change worth
  making was where the styling lives, not the shape of every form.
