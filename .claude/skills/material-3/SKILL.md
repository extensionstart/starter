---
name: material-3
description: Material 3 rules for the extension's UI (popup, side panel, dialogs, on-page UI) in apps/extension, packages/ui and packages/paywall. Load before building, restyling, or reviewing any of it; covers the M3 color roles, type scale, shape scale, component metrics, and the kit primitives that implement them.
---

# Material 3 in the extension UI

The extension UI follows Material 3 (M3, including the 2025 Expressive
update), built on the kit's own primitives and tokens. Values below come
from Google's Material Web design tokens (token set 34) and m3.material.io;
role names match Google's M3 theme for Tailwind (`@material/web` labs). The
marketing site (apps/web, apps/docs) has its own design system; this skill
is for the product UI only.

## Rules

- Build from `@extensionstart/ui`: Button, Card, TextField, Modal +
  DialogBody, ListItem, Badge, Skeleton, Toaster. Never
  hand-roll a button, list row, dialog, or text field. The popup's tab bar
  is plain markup in AccountHub, on purpose: keep it simple.
- Color only through the 18 roles (the light value in `@theme`, the dark
  one in the `.dark` rule; the names are shadcn/ui's, and `X-foreground` is
  the text on `X`): `background`, `foreground`, `muted-foreground`, `card`,
  `muted`, `border`, `input`, `destructive` + `-foreground`, `success` +
  `-foreground`, `warning` + `-foreground` in `assets/tailwind.css`, and
  the brand roles `primary`, `secondary` + `-foreground`, `brand` +
  `-foreground` in the palette it imports (`packages/ui/palettes/`: ember,
  blue, violet, teal, pink, mono). Roles switch with the theme;
  never pair a class with a `dark:` twin. A tint's edge is its foreground
  at 20% (`border-success-foreground/20`). Raw scale steps are only for
  illustrations. Add a role when a component needs one, with a value in
  both places.
- `primary` is brand ink: text, icons, indicators, selection and focus. The
  brand at full strength belongs to filled buttons only (`bg-brand
  text-brand-foreground`, inside Button's default variant, the same in both
  themes except in mono).
- Color carries meaning: primary marks what is active or locked,
  destructive what failed, a tint a status. Everything else is background
  and foreground.
- Default density everywhere. M3 makes density opt-in and never for dialogs,
  menus, or snackbars.

## Type scale (Tailwind class)

| Role | Size/line | Weight | Class | Used for |
|---|---|---|---|---|
| Title large (kit) | 20/28 | 500 | `text-xl leading-7 font-medium` | dialog titles, the sign-in title, empty states |
| Title medium | 16/24 | 500 | `text-base leading-6 font-medium` | card titles, plan prices |
| Title small | 14/20 | 500 | `text-sm font-medium` | the active tab, plan names |
| Body large | 16/24 | 400 | `text-base` | list headlines, text field input and label |
| Body medium | 14/20 | 400 | `text-sm` | supporting text, dialog body, snackbar |
| Body small | 12/16 | 400 | `text-xs` | floated labels, helper text, footnotes |
| Label large | 14/20 | 500 | `text-sm font-medium` | buttons |

## Shape scale

| M3 token | px | Class | Used for |
|---|---|---|---|
| extra-small | 4 | `rounded-sm` | text fields, snackbars, menus |
| small | 8 | `rounded-lg` | chips |
| medium | 12 | `rounded-xl` | cards, option rows, square buttons |
| large | 16 | `rounded-2xl` | large containers |
| extra-large | 28 | `rounded-3xl` | dialogs |
| full | pill | `rounded-full` | buttons, badges, avatars |

## Components

- **Buttons.** XS 32px (`size="sm"`, 12px sides) and S 40px (default, 16px
  sides). Label large; 20px icons, 8px gap. Filled for the one main action,
  outlined (`border` edge, muted-foreground label) for neutral
  actions, text (`ghost`, primary label) for dismissals and inline actions.
  Round by default; `shape="square"` (12px) when the button carries its own
  edge, like the inline usage line. Icon buttons: 40px container, 24px icon
  (32px container, 20px icon when compact).
- **State layers.** An overlay in the content color: 8% hover, 10% focus
  and pressed. Disabled: content at 38%, containers at 10%. Custom
  interactive elements use the `state-layer` utility (the element needs a
  position), never a hand-picked hover color.
- **Focus.** The `focus-ring` utility: 3px in primary, 2px outside (a label
  shows it for the input it wraps); `focus-ring-inset` for tabs and list
  rows.
- **Tabs.** The popup's tab bar (AccountHub): buttons with role tab, a 16px
  icon 6px from a 14px label, 10px vertical padding; muted-foreground,
  foreground and medium weight when active, with a 2px primary underline;
  a `border` divider under the row.
- **Lists.** 56px one line, 72px two, 88px three; 16px sides; 12px between
  leading element, text, and trailing element; 20px leading icons, 40px
  avatars. Headline body large, supporting body medium. Keep one leading type
  per group so text lines up; separate groups with a full-width divider.
- **Dialogs.** Modal: 28px corner, background, 24px padding, blurred black scrim at
  32%. With a `mark` (the product's 32px logo: the plan picker and the
  sign-in wall use BrandMark) the header is one row: the mark, the title
  (12px apart), the 40px close button at the end; without one, the close
  button sits in the corner. Title large (kit) title, body medium
  supporting text 8px below, then the actions 24px below, stacked
  full width: the confirming button, an optional footnote (the plan
  picker's refund line), and the dismissing text button in
  muted-foreground. Full width means no button moves when a label
  changes. Options inside a dialog are rows with a 12px corner: the
  selected one outlined in primary on secondary.
- **Text fields.** TextField: outlined, 56px, 4px corner, 1px `outline`, 3px
  primary on focus; a visible label that floats onto the outline, never a
  placeholder standing in for one. Errors that belong to a form show under
  it in body small, `text-destructive`.
- **Snackbars.** The Toaster: inverted (`bg-foreground text-background`), 4px corner, 48px minimum,
  body medium, close icon button; no color of their own. Use them for
  outcomes with nowhere else to show; an error that belongs to a form or a
  dialog shows inline instead.
- **Cards.** 12px corner, 16px padding. Outlined (background + `border`)
  in panels; elevated (`card` + shadow) for UI that floats over a page.
- **Single-choice settings.** Buttons in a row (role radio), the selected
  one filled, the rest outlined, as in Settings → Appearance.
- **Progress.** Track on secondary, indicator in primary, destructive when
  a limit is spent.

## Kit choices that differ from stock M3

- Filled buttons use the `brand` role (the palette's button color, the
  same in both themes except in mono); stock M3 fills them with primary.
- Color roles carry shadcn/ui names instead of M3's (surface is
  `background`, on-surface-variant is `muted-foreground`, error is
  `destructive`), and the M3 surface tiers, inverse and fixed roles are
  folded into `card`, `muted`, and the inverted foreground/background pair.
- The scrim keeps a backdrop blur behind dialogs.
- Dialog actions stack full width (confirm on top) instead of M3's
  end-aligned row, and dialog titles are 20/28 medium instead of headline
  small (24/32): compact for a 360px popup, and nothing jumps.
- The tab bar and the theme choice are the kit's simple versions (an
  underlined tab, three buttons), not M3 primary tabs and a segmented
  button.
- Status chips are 20px tinted pills (Badge) so they sit inside a text line;
  M3 badges are 16px counters.
- The light theme's primary is mixed from the accent ramp (accent-700 with
  35% accent-950): in ember, the ramp's dark end turns red and would read
  as error.

## Review checklist

1. Only primitives and role classes; no raw scale steps outside
   illustrations, and no `dark:` pairs.
2. Type roles from the table; weights 400 or 500, never bold.
3. Corners from the shape table.
4. Every interactive element has `state-layer` and a focus ring.
5. Heights: buttons 32/40, list rows 56/72/88, text fields 56.
6. Dialog anatomy and action order as above; one filled action per view.
7. Contrast: text 4.5:1, UI edges 3:1, in both themes (screenshot light and
   dark).
8. The popup at 360px: nothing truncates that matters, a dialog fits under
   600px.
