# ChimeraCollage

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
- **Pieces: Grid, Quadtree or Freeform.**
  - *Grid* cuts both images into the same equal pieces and swaps them
    (everything below about the grid, crop and matching).
  - *Quadtree* starts from a grid of big squares (*Base columns*) and splits
    squares into four wherever that helps the target most, up to *Levels*
    times, until there are about *Pieces* of them. Flat areas get big
    pieces, detailed areas small ones. Both images are cut the same way, and
    pieces swap only with pieces of their own size. The crop, matching,
    rotation and color match work as in Grid mode. The piece map draws each
    square, with its number sized to it; the CSV gives sizes and positions in
    pixels.
  - *Freeform* follows the reference script `unevenPatchesWithRotation.m`.
    The target is split into irregular pieces along its own edges, and each
    piece is cut from wherever it fits best in the source, at any multiple of
    the *Angle step* (0 means no turning). No source is used twice, so the
    source must be larger than the result: *Source size* is its area as a
    multiple of the result's, at the same scale (it keeps its own shape).
    - *Pieces* sets roughly how many.
    - *Follow edges* sets how closely piece borders track the target's edges
      (0 gives compact blobs).
    - *Smooth outlines* rounds off ragged borders.
    - *Search detail* trades speed for precision. The searches run on up to 4
      helper workers: 60 pieces at 15° steps take about 4 s (11 s on one
      thread, with an identical result).
    - *Start from* (under Matching) sets where placing begins, the middle by
      default. Pieces are numbered and placed outward from that point, so
      the ones near it get first pick of the source. It is set the same way
      as greedy's start point below.
    - *Min width* (mm) removes any part of a piece narrower than that (a neck,
      a sliver, a spike) by giving it to a neighbor, so every piece can be
      cut. Tiny nooks where pieces meet the image's edge can remain, and the
      app says how many pixels.
    - *Improve* (off by default) lifts the worst-fitting pieces into their best
      spots and places whatever was in the way again, keeping a move only if
      it helps. It matters when the source is tight: 2.3% lower total
      difference in 2 passes with a source 3.2× the result's area, but 0.6% at 7.6×.
    - *Edit by hand* lets you move the pieces yourself, starting from the
      automatic layout.
      - Edits happen in the Side by side view, which shows the source, the
        target and the result together. On the source, drag a piece to choose
        where it is cut from, and scroll over it to turn it to any angle. The
        result updates as you go.
      - Arrow keys nudge the selected piece and `[` / `]` turn it; Delete
        takes it off the source.
      - Click a piece on the target or the result panel to select it. It is
        marked in all three panels. (The single Source, Target and Result
        views are for looking only.) *Clear all*
        empties the source; then place a selected piece by clicking the
        source.
      - *Fine-tune* (one piece, or all) searches close to where each sits, at
        any position and angle, for the best fit, never onto another piece. A
        piece that clashes is moved to the nearest free spot.
      - Pieces that overlap, or sit closer than the kerf, are outlined in red
        and counted in the footer. Exports use the pieces where you put them.
      - Once you have edited, a change that would lay the pieces out again
        asks first. Decline, and your edits stay; *Apply settings* runs the
        new layout when you are ready.
    - The cut sheet prints at the same scale as the layout, with each number
      turned with its piece. Turn the piece until its number is upright, and
      it fits the layout.
  - *Two-sided* makes a puzzle with a picture on each side, on the grid set
    below.
    - Laid out one way, the fronts show the left image (A), and turned over,
      the backs show A′: A rebuilt from pieces of the right image (B).
    - Rearranged so the backs show B, the fronts (turned over) show B′: B
      rebuilt from pieces of A.
    - One optimal pairing of fronts and backs serves both sides at once.
      *Favor* trades A′ against B′, and quarter turns work as in Grid mode.
    - Print the cut sheet on the front and the *Back print* on the reverse,
      turning the page over left to right. The *Layout* is the solution for
      B: where each numbered piece goes, back up.
    - Views: A, B, A′, B′, all four side by side, and an animation of the
      whole story: A, turned over to A′, the pieces rearranged into B (turning
      upright as they go), and turned over to B′.
- **Tabs** (Grid and Two-sided) cut the pieces as jigsaw pieces that still
  fit every slot of their kind: every inner piece is the same shape, and the
  border stays straight, so edge and corner pieces go only where their flat
  sides fit. Two styles:
  - *Classic*: one knob a side, all pointing right or down. Pieces cannot
    turn.
  - *Twin*: each side carries a knob and a socket, which keeps every piece
    the same shape even turned a quarter, so turning works.

  Knobs carry the picture beyond the piece's square, and the result is
  assembled from the true shapes. Tabbed pieces interlock, so the cut sheet is
  cut on shared curves rather than spaced for the kerf.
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
  - *Greedy* fills slots outward from a starting point, each with the best
    piece left. It is fast, but weaker far from where it starts, since the
    best pieces go first. *Start from* sets the point (the middle by
    default): type it as percentages, or *Pick on the target* and click the
    Target or Result view. The animation flies the pieces in from
    there.
  - *Compare detail* is how many samples across each piece are compared:
    1 compares mean colors only.
  - Pieces are compared in Lab (the default), RGB, or *lightness only*
    (Lab's L).
    Lightness ignores color entirely, so pieces are placed by tone alone;
    this helps most when the two images' colors have little in common.
  - *Rotation* lets each piece turn to fit its slot better: off, 180° only,
    or 90° steps (the default). A quarter turn would change a rectangle's shape, so
    non-square pieces turn by half turns only (the app says so).
- **Color match.** A copy of the source has its colors moved toward the
  target's. Pieces are then chosen by their pattern of light and dark rather
  than by their color. This changes only the choice: the result is always
  built from the original pieces. The *Recolored* view shows the copy.
  - Modes: mean and spread; histogram (the default, as in the reference);
    *covariance*, which also matches how the channels vary together (color
    casts carry over whole, not channel by channel); or an 8-color palette.
    Each works in Lab (the default) or RGB.
  - *Lightness only* matches just the tones (Lab L) and keeps each piece's
    own colors. Palette is unavailable with it.
  - *Strength* blends from no recolor (0%) to the full recolor (100%), a
    middle ground between matching tone and keeping true color.
- **Views:** Source (with the crop), Target, Result, Side by side, Animate
  (the pieces fly into place, spinning if turned) and Recolored. *Grid* and *Numbers* draw over
  any of them.
- **Output:**
  - *Kerf* (mm, 0 for scissors or a blade) is the cutting beam's width. On
    the grid and quadtree cut sheets, the pieces are spaced a kerf apart. Each
    is printed with half a kerf of its neighbors' image as bleed, and the cuts
    run down the middle of the gaps, so the beam removes exactly the gap and
    every piece comes out exactly its size. Freeform pieces are kept a kerf
    apart in the source, with cut paths half a kerf outside them.
  - Cut sheets come as SVG or DXF (R12, mm), with the cuts in red (DXF layer
    CUT) and the numbers to engrave in black (layer ENGRAVE). *Numbers on the
    cut sheet* turns the engraving off.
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

- Free rotation for grid pieces.
- Ideas still open for freeform shapes: Escher-style curved squares (every
  piece still fits every slot), hexagons and triangles, seams cut where the
  images agree (image quilting).
