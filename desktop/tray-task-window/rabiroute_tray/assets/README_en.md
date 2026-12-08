English | [简体中文](README.md)

# Bubble texture

`bubble-cat-paw-body-v2.png` is an imagegen-generated transparent RGBA body, 1254 × 1254, without a pointer, text or controls. Original v1 is retained for provenance; runtime uses v2.

The continuous opaque center defines the body, excluding transparent source padding. Slice 140, 150, 350, and 230 source pixels inward from the left, top, right, and bottom edges, respectively. The corners and both paw prints are scaled uniformly to one-tenth of their source size. The center and straight edges stretch to fit the text. Every inset is a multiple of that ratio, so the corner tiles keep the texture's aspect ratio; the bottom-right decal renders at roughly 35 × 23 px.

Qt draws the pointer independently in a 10 px strip, aiming at the visible pet artwork's horizontal center. The frame clamps to the screen's available area while the pointer continues tracking the pet. If there is insufficient room above, the bubble moves below the pet with an upward pointer; the paw remains at the body's bottom-right.

The built-in imagegen tool produced the original transparency without image post-processing. The edit prompt is in `bubble-cat-paw-body-v2.prompt.json`. Use new versioned filenames for replacements and check slice coordinates, alpha edges, short/long text and pointer seams.
