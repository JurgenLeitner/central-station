# Design

Central Station uses Calyx's visual identity: calm, warm and paper-like. Muted surfaces, one accent colour, clear separation between accounts, list and message.

## Principles

1. **Content first.** The frame recedes; the message list and the message carry the contrast.
2. **One accent.** Selection, links, focus and main actions share one colour.
3. **Layered surfaces.** Accounts column, list and reader differ by surface tone, with hairline borders as backup.
4. **Quiet motion.** Short and never decorative; switched off by *Reduce motion*.
5. **Readable by construction.** A unit test checks the contrast of every theme.

## Layout

Three columns: accounts (180 to 420 px, default 248), message list (default 400) and reader (the rest). The two splitters can be dragged; double-click resets them. Tuta replaces the list and the reader with its own web page.

## Colours

Components use colour roles only, never fixed colours. The roles and all values live in `src/shared/themes.ts`:

| Role | Used for |
| --- | --- |
| `chrome`, `sidebar` | Title bar, accounts column |
| `list`, `listUnread` | Message list, unread rows |
| `reader` | Message, settings |
| `elevated` | Menus, dialogs, cards |
| `weak`, `strong` | Hover and pressed fills |
| `text`, `textWeak`, `textHint`, `textDisabled` | Text hierarchy |
| `border`, `borderWeak` | Separators |
| `accent`, `accentText` | Interaction colour and text on it |
| `danger`, `warning`, `success`, `info`, `star`, `markBg`, `markText` | Signals and highlights |

Themes: **Porcelain** (the default look), **Linen**, **Sage**, **Dusk** (default dark), **Graphite**, **Evergreen**. An accent can be a preset or any colour.

The contrast test (`test/unit/core.test.mjs`) requires, per theme: body text at least 7:1 on the reader, list, accounts column and raised surfaces; secondary text at least 4.5:1 on the reader; text on the accent at least 4.5:1. A custom accent is not covered by the test.

## Type, density and list styles

- Inter (bundled). Interface size 80 to 150 %.
- Density: compact, comfortable, spacious.
- Selected message: tint, fill or outline. Unread: bold, accent or tint. Read: muted or plain.

## Attachment viewer

Same colours as the app. It opens in its own window or, by setting, inside the reader column with a *Back to message* bar above it. In a narrow column the toolbar wraps onto a second line. Files that cannot be shown get a card with the reason and the available actions.
