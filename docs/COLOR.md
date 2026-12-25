# Colour contrast

WCAG 2 relative-luminance ratios for the pairs `report/style.css` uses, last computed on 25 December 2026. `report/test/build.test.mjs` fails when a text pair drops below 4.5:1.

| Text | Ground | Used for | Ratio | Needs |
|---|---|---|---:|---:|
| `text` `#161616` | `canvas` `#ffffff` | body text | 18.10:1 | 4.5:1 |
| `text` `#161616` | `soft` `#f5f5f5` | text on grey panels | 16.60:1 | 4.5:1 |
| `muted` `#5e5e5e` | `canvas` `#ffffff` | secondary text | 6.48:1 | 4.5:1 |
| `muted` `#5e5e5e` | `soft` `#f5f5f5` | secondary text on grey panels | 5.95:1 | 4.5:1 |
| `strong` `#111111` | `accent` `#c6f45d` | main button, ticks | 14.84:1 | 4.5:1 |
| `strong` `#111111` | `danger-dot` `#ff8a76` | sign for danger | 8.23:1 | 4.5:1 |
| `danger` `#b42318` | `danger-soft` `#fdeeec` | a leak in the tables | 5.83:1 | 4.5:1 |
| `accent-text` `#45620c` | `accent-soft` `#f4fcdf` | a pass in the tables | 6.60:1 | 4.5:1 |
| `accent` `#c6f45d` | `strong` `#111111` | lines and signs on black | 14.84:1 | 4.5:1 |
| `#b8b8b8` | `strong` `#111111` | secondary text on black | 9.52:1 | 4.5:1 |
| `control` `#858585` | `surface` `#ffffff` | borders of inputs and buttons | 3.69:1 | 3:1 |

`accent` is a ground for dark text. It is never text on white. `line` only separates rows. Colour never carries a meaning alone: every state also has a word.
