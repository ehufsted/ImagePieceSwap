# ImagePieceSwap

An HTML5 app that cuts one image into pieces and rearranges them to rebuild
another. The pieces are only moved, never recolored or redrawn, so the result is
made entirely of the first image.

It is a port of two MATLAB scripts, `reference scripts/photomosaicFn.m` and
`paletteSwap.m`, and is laid out like `HalftoneCuttable/`.

## Use

```
powershell -ExecutionPolicy Bypass -File serve.ps1
```

Then open <http://localhost:8080/>. The page must be served; opened from disk,
browsers block its ES modules. Any static server works.

- **Images.** *Pieces from* is the image that gets cut up; *Rebuild* is the
  image to make. Drop or click to load either one, or pick a sample. ⇄ swaps
  them. *Same image* rearranges an image into itself, and no piece may stay
  where it was.
- **Grid.** Choose the number of columns. Pieces are square, or untick *Square
  pieces* to set the rows too and get rectangles. Every piece is the same size,
  so any piece fits any slot. *Output width* is the result's size in pixels.
- **Crop.** The source is cropped to the target's shape, so pieces are never
  stretched. It is turned a quarter first if its orientation disagrees with the
  target's (this can be switched off). In the Source view, drag to move the
  crop and scroll to zoom.
- **Matching.**
  - *Optimal* finds the arrangement with the least total difference. It is
    exact, but slow above about 2,000 pieces (about 9 s at 2,900).
  - *Greedy* fills slots from the middle outward, each with the best piece
    left. It is fast, but weaker toward the edges.
  - *Compare detail* is how many samples across each piece are compared:
    1 compares mean colors only.
  - Pieces are compared in RGB, Lab, or *lightness only* (Lab's L).
    Lightness ignores color entirely, so pieces are placed by tone alone;
    this helps most when the two images' colors have little in common.
  - *Rotation* lets each piece turn to fit its slot better: off, 180° only,
    or 90° steps. A quarter turn would change a rectangle's shape, so
    non-square pieces turn by half turns only (the app says so).
- **Color match.** A copy of the source has its colors moved toward the
  target's. Pieces are then chosen by their pattern of light and dark rather
  than by their color. This changes only the choice: the result is always
  built from the original pieces. The *Recolored* view shows the copy.
  - Modes: mean and spread; histogram (the default, as in the reference);
    *covariance*, which also matches how the channels vary together (color
    casts carry over whole, not channel by channel); or an 8-color palette.
    Each works in RGB or Lab.
  - *Lightness only* matches just the tones (Lab L) and keeps each piece's
    own colors. Palette is unavailable with it.
  - *Strength* blends from no recolor (0%) to the full recolor (100%), a
    middle ground between matching tone and keeping true color.
- **Views:** Source (with the crop), Target, Result, Side by side, Animate
  (the pieces fly into place, spinning if turned) and Recolored. *Grid* and *Numbers* draw over
  any of them.
- **Output:**
  - *Result PNG*.
  - *Mapping CSV*: where each piece is cut, where it goes, how far it is
    turned (degrees counter-clockwise), and its match error.
  - Two SVGs, printed at the width you set, for doing it by hand. The *cut
    sheet* is the source with numbered pieces; print it, cut along the lines,
    and put each number where the *layout* shows it. Every number is
    underlined, so its bottom is clear (and 6 is not 9). With rotation on,
    the layout draws each number turned with its piece: place the piece so
    its number sits the way the layout shows.

## Tests

```
powershell -ExecutionPolicy Bypass -File run-tests.ps1            # all
powershell -ExecutionPolicy Bypass -File run-tests.ps1 -Only core.assign,pipeline
```

These commands run `verify.html` in headless Chrome or Edge and print PASS or
FAIL lines. There is nothing to install. With the server running, you can also
open `/verify.html` in a browser; this is also the place to see real timings,
because the headless clock is virtual. Each section states its prediction and
then measures it. The sections are:

- color spaces;
- resampling;
- the grid and the crop;
- color matching;
- quarter turns: they must commute with thumbnails, and rectangles get half
  turns only;
- the solvers: Hungarian is checked against brute force, greedy against
  optimal, and same-image mode for pieces left in place;
- assembly: a shuffled image, with or without turned pieces, must come back
  exactly, every turn included;
- the piece map;
- the whole pipeline.

## Layout

See `docs/architecture.md`.

## Planned

- Shapes other than rectangles (the piece model already carries an
  `outline`).
- Free rotation.
