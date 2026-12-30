# Architecture

This page covers the rules that span several modules. Each module's own header
explains its local reasoning.

## Layers

```
shim/      mulberry32 (copied from HalftoneCuttable; the test harness's seeded
           noise uses it, the app does not)
core/      color (sRGB, unit Lab), raster (RGB float rasters, resampling,
           quarter turns), grid (grid size, source fit, thumbnails, middle-out
           order), turn (quarter turns), paletteSwap (the color-match port),
           assign (cost, greedy, Hungarian), pieces (the piece model),
           assemble, svg (piece map + CSV)
           fft (radix-2, 1-D and 2-D), segment (the target split into freeform
           pieces), slab (the FFT placement search), edt and contour (copied
           from HalftoneCuttable: exact distance transform; traced, oriented
           outlines)
pipeline.js  the whole chain; imports core/ only; freeform.js for that layout
worker.js  wraps pipeline.js
app.js     UI; with app/, the only DOM user. app/animate.js draws the Animate
           view, app/freeview.js the freeform views, app/edit.js does freeform
           editing by hand (src/manual.js computes it), app/samples.js makes
           the procedural samples (copied)
```

Dependencies run downward only. The app imports `pipeline.planFit` and
`core/svg.js` directly, because the crop overlay and the downloads are
computed on the main thread.

## One grid, two images

Both images are resampled onto the same `cols*tw × rows*th` raster, so every
piece is the same size and any piece fits any slot.

- **The grid's aspect follows the target**, because the target is what gets
  rebuilt. Square tiles take their rows from that aspect. With free rows, the
  tile height is whatever keeps the aspect, so tiles become rectangles. Either
  way, rounding leaves the target stretched by less than a tile.
- **The source is never stretched.** If its orientation disagrees with the
  target's, it is turned a quarter counter-clockwise first, as
  `photomosaicFn.m` does with `rot90`. Then a crop of the grid's aspect is cut
  from it. That crop is the largest that fits, divided by the zoom, and is
  slid back inside the image if it would hang over an edge.
- **`planFit` is the only place this is decided.** The app draws the crop
  overlay from the same function the pipeline runs, so the two cannot
  disagree.
- **Same-image mode** builds the grid from the source's own crop, unturned,
  and the target *is* that crop.

## Comparing pieces

- **Thumbnails** are kx × ky area averages of each tile, where ky keeps the
  tile's aspect. They come from one resample of the whole raster to
  `cols*kx × rows*ky`. Shrinking averages each footprint by its exact
  fractional coverage, and the footprints fall on tile boundaries, so no
  thumbnail sees a neighboring tile's pixels (tested on flat tiles with
  fractional footprints). k never exceeds the tile's own size, because
  enlarging would interpolate across tiles.
- **Cost** is the summed squared difference of thumbnails, in RGB (0–1) or
  unit Lab. The reported error is the RMS per value, scaled to 0–255 or ΔE.
- **Recolor is for matching only.** `paletteSwap` returns a new raster that
  feeds only the thumbnails. `assemble` copies from the original source crop,
  as the reference does with `im30` / `imOpt0`. The pipeline test checks that
  every result is an exact tile permutation of the unrecolored source, with
  each color-match mode on.

## The solvers

- **Greedy** is the reference's `pickFromMiddle`. Slots are taken in order of
  distance from a start point (`settings.greedyCenter`, fractions of the
  target, the center by default), and each gets the best unused piece. It needs no
  matrix. In same-image mode, if the only piece left is the slot's own, it is
  traded with the first slot filled.
- **Optimal** is a dense n×n Float32 cost matrix plus the shortest-augmenting-
  path Hungarian algorithm with potentials, O(n³). The harness checks it
  against brute force on 175 cases (n ≤ 7, including ties). Measured in
  Chrome: 456 pieces in 0.12 s, 2,880 in 8.5 s. The app warns above 2,000. A
  newer run terminates a busy worker rather than waiting for it, because the
  solver cannot be interrupted from inside.
- **Same-image mode** prices a piece in its own slot above any whole
  assignment, `(max + 1)(n + 1)`. That entry can never be part of an optimum
  when n ≥ 2.

## Beyond the reference

- *Covariance* is the linear Monge–Kantorovich transfer (Pitié & Kokaram
  2007): `x → M(x − μt) + μs` with `M = Ct^-½ (Ct^½ Cs Ct^½)^½ Ct^-½`. The
  matrix square roots come from a cyclic Jacobi eigen-decomposition of the
  symmetric 3×3 matrices, and a flat channel's zero eigenvalue is floored,
  not inverted. The harness confirms it reproduces the target's full
  covariance to 1e-11 on correlated data, where mean and spread misses the
  cross-channel terms by 0.004.
- *Lightness only* runs mean and spread or histogram on unit-Lab L and
  copies a and b back exactly. Converting back to RGB can clip out-of-gamut
  colors, which is the only way the colors change.
- *Strength* blends in encoded RGB after converting back, so 0.5 is exactly
  halfway, and 0 returns the original object itself.
- *Compare on lightness* converts thumbnails to unit Lab, turns them as
  triples, then keeps L alone. On a target with the source's tones and
  negated a/b, comparing on L sends 119 of 160 pieces home; comparing in RGB
  sends 1.

## paletteSwap port notes

- *Unit Lab* is exactly `lab2UnitLab.m`: each channel is re-centered on its
  range's middle, and all three are divided by one shared 204.
- *Histogram* is `mycdf.m` plus `interp1` twice. It matches through
  piecewise-linear CDFs over the distinct values, with an extra point below
  the lowest.
- *Palette* is `chooseColorsVoronoi.m` (a 20³ histogram, farthest-point
  seeding from the mean, then weighted Lloyd over the bins), with palettes
  paired by Hungarian assignment. Each pixel becomes an exponential blend of
  the target's palette. The reference's nWts equals nCols, so every color
  takes part, and the scale is the mean pair distance / 4. Distances are
  shifted by their minimum before `exp`, which cancels in the normalization
  and keeps identical palettes from dividing 0 by 0. Unlike the reference,
  the port does not halve the image first; that changes only the counts'
  scale.
- *HSV* (in the reference) is left out of the port.

## Rotation

- **One mapping.** `core/turn.js` holds the quarter-turn mapping
  (counter-clockwise, as MATLAB's `rot90`). Thumbnails, assembly and the
  tests all use it, so they cannot disagree about the direction. The
  animation and the canvas numbers turn by the same amounts in canvas
  angles.
- **Turning commutes with thumbnails.** A square tile's area-average
  footprints are symmetric, so turning a piece's thumbnail gives exactly the
  thumbnail of the turned piece (tested). Each orientation therefore costs
  only a re-indexing of the thumbnails already made, not a new resample.
- **A piece costs its best orientation in each slot.** The solvers take
  `[{q, data}]` and report `slotRot`. The pipeline test confirms that
  allowing turns never raises the optimal total, since it is a superset of
  placements. The scramble test turns and shuffles tiles, then checks the
  image is rebuilt exactly with every turn recovered.
- **Rectangles get half turns only.** A quarter turn would change a
  rectangle's shape, so `allowedTurns` falls back to 0°/180° and says so.
  `buildPieces` refuses an odd turn on a non-square piece rather than
  produce one.
- **Cost:** compare work is multiplied by the number of orientations (up to
  4), but the Hungarian step is unchanged.
- **Same-image mode** keeps a piece out of its own slot in every
  orientation.
- **For the hand-made version,** every number is underlined. The layout
  sheet draws each number turned with its piece; the cut sheet keeps them
  upright.

## Freeform pieces (cut from a slab)

`unevenPatchesWithRotation.m`'s approach: the TARGET decides the pieces, and the
source is a slab they are cut from, with waste.

- **Segmentation** (`core/segment.js`) is SLIC: k-means on (x, y, L*, a*, b*)
  from a grid of seeds, `D² = ΔE² + m²(ds/S)²`. *Follow edges* sets m from 45
  (compact) down to 8. A sweep showed that much below 8, pixel noise outweighs
  position: on an 11 ΔE edge with noise, m = 2 straddled it as often as
  compact pieces did, and m = 8 never did. The reference's blurred-indicator
  argmax smooths outlines. Then every piece is made ONE 4-connected region
  (stray parts join the neighbor they share the most border with), and
  pieces under a fifth of the average size are merged away. Labels are
  upsampled to full size by the same blurred indicators read bilinearly, and
  repaired again, so outlines are smooth curves rather than staircases of
  work pixels.
- **Search, by convolution** (`core/slab.js`), not the reference's random
  perturbation. For a piece at angle θ, the masked difference at every source
  position is `corr(ΣS², M) − 2Σ corr(S_c, M·T_c) + Σ M|T|²`. That takes one
  pass of FFT correlations per angle, with two real kernels packed into each
  complex transform, and two real results unpacked from one inverse. Overlap
  with used source is one more correlation and must be 0. Candidates are local
  minima, so a list of 24 holds distinct places. The harness checks it against
  the direct sum, and plants pieces in a source: at 90° steps each is found at
  its exact place and turn with score 0, and at 30° steps within a pixel.
- **Coarse to fine.** The FFTs run on a half-size source, then each candidate
  is refined at full search resolution by the direct difference over ±2 px.
  Together with copying columns to a contiguous buffer in `fft2` (a 256×512
  transform: 16.5 → 5.0 ms), this took 60 pieces at 15° steps from 99 s to
  11 s, with the mean error unchanged (19.2 vs 19.3/255).
- **Order.** Pieces are numbered, and placed, by their centroid's distance
  from the start point (`settings.greedyCenter`, the middle by default). The
  ones placed first get first pick of the source.
- **Geometry.** A piece's center c is its centroid snapped to a pixel center;
  a placement maps target p to source `q = u + R(θ)(p − c)`. Unturned and
  quarter-turned pieces therefore copy source pixels exactly (tested), and
  other angles read bilinearly. The output is a whole multiple f of the
  search resolution, so work and full-size placements agree exactly.
- **No overlap, kerf included, by construction.** The search runs at work
  resolution with the used area grown by one work pixel plus the kerf. That
  margin only prunes. Each candidate is then checked at FULL resolution: its
  footprint (every source pixel whose center maps back into the piece, so it
  has no holes, unlike forward mapping) must miss a keep-out map of used
  source grown by the kerf. The first candidate that passes is taken, with up
  to 240 tried. The harness recomputes every footprint independently and
  checks no pixel is shared, and with a 3 px kerf at 30° steps that every
  two pieces are more than 3 px apart.
- **Cut paths** come from each piece's signed distance to its pixel-edge
  boundary, contoured (HalftoneCuttable's marching squares) at 0 for the
  layout and at kerf/2 for the cut sheet. The piece then comes out exactly
  its size after the beam's width. Areas match the pixel count within 4%.
- **When the source is too small**, pieces that fit nowhere are left out,
  black in the result, and the app says how many.
- **Minimum width** (`segment.enforceMinWidth`). Each piece is opened with a
  disc of radius r = minWidth/2. Pixels more than r/2 beyond the opened shape
  are too thin: necks, spikes, and corners sharper than about 70°. A
  square's corner, which loses 0.41 r to any opening, is not. Only counting
  "removed by the opening" flagged every corner, and 484 of 2,400 pixels
  in the test case. Thin pixels go to the neighboring piece, spreading in
  from it, which fills a spike's sides or cuts a neck. Then the pieces are
  repaired (a cut neck's far lobe joins a neighbor) and it repeats. A nook
  where two pieces meet the image's edge can flip back and forth between
  them, so a few pixels may remain (4 of 484 in the test); the app reports
  them.
- **Improve** lifts the worst 15% of pieces, one at a time, into their best
  spot with nothing else in the way. Whatever is in the way (pieces whose
  source, grown by the kerf, the new spot touches; at most 3) is lifted and
  placed again, and the move is kept only if the total difference of all of
  them falls. The used maps are rebuilt from the pieces after each lift.
  Measured: it matters only when pieces compete for the source.
- **Parallel search.** Placement is a generator that YIELDS each FFT search.
  `runFreeform` answers in this thread (the harness's path); the app's worker
  answers through `searchPool.js`, which deals the angles round-robin to up to
  4 helper workers and merges their lists. Each angle's local minima do not
  depend on the others, so the merged list is exactly the single list (same
  places, same order: the harness checks it). In the app, the pool's result
  matched the single-thread run in every pixel and placement, in 3.75 s
  against 11.3 s.

## The cut sheet: one model, two formats

`core/cutsheet.js` builds the cut sheet once (what is printed, cut, and
engraved), and `svg.cutSheetSVG` and `dxf.cutSheetDXF` both draw it, so the
two cannot disagree. The SVG groups `print`, `cut` (red hairline) and
`engrave` (black) are what laser software reads as layers. The DXF has layers
CUT and ENGRAVE, with y flipped (DXF's y runs up). The same flip negates
every text angle; the harness reads the file back and checks both.

**Kerf on grid and quadtree sheets.** Neighbors there share an edge, so a beam
k wide along it would take k/2 from each. Instead the sheet spaces the pieces
k apart. Each piece is printed with k/2 of its real neighbors' pixels as bleed
(a clip of the one source image, not a copy), and the cut runs down the middle
of each gap. A grid's cuts stay straight lines through the whole sheet, one
per gap. The harness measures every tile edge at exactly k/2 from its cut, and
checks that no two quadtree cut rectangles overlap.

## Freeform by hand (src/manual.js)

- **The same score as the automatic search.** The freeform result carries
  what the search compared (`out.manual`): the search-resolution target, the
  recolored source in the compare space, and the piece labels. A placement
  (any position, any angle) is scored over the piece's own search pixels,
  reading the source bilinearly. At the automatic layout's own spots it
  agrees with the search's score to 0.3% comparing in RGB and 1.3% in Lab
  (turned pieces are sampled a little differently).
- **Fine-tune** runs a coarse grid around the piece (±3 search pixels, ±4° in
  five steps), then a pattern search with halving steps from the best six,
  down to 0.05 search pixels and 0.05°. The best candidate that is free, and
  no worse than where the piece is, is taken. A piece that clashes must move,
  so it takes the best free one at all, looking out to 24 search pixels. On
  noise planted in noise, a piece knocked 2 px and 3° off is found again to
  0.1 px and 0.2°.
- **Clashes, live.** `Occupancy` counts, per source pixel, how many pieces'
  zones cover it (a zone is the piece's source grown by the kerf). Two pieces
  clash when one's source lies in the other's zone. Moving a piece updates
  only its own counts, so dragging stays cheap. The automatic layout, kept a
  kerf apart by construction, shows no clashes.

## Two-sided puzzles

Each piece is a pair: an A tile on the front, a B tile on the back. Turning the
whole puzzle over (left to right) mirrors POSITIONS: slot a is seen from behind
at slot m(a), same row, mirrored column. The backs are printed to be read from
behind, so their images are not mirrored. Turning a piece by q (counter-
clockwise from the front) turns it by −q seen from behind.

- **Arrangement 1** (fronts show A): from behind, slot m(a) shows piece a's
  back, B tile b turned q. For that view to be A′, it should look like A at
  m(a).
- **Arrangement 2** (backs show B, piece with tile b in slot b, un-turned):
  that turns its front by +q. From behind, slot m(b) shows A tile a turned
  q, which should look like B at m(b).

So pairing (a, b) at turn q costs
`d(B_b turned q, A at m(a)) + d(A_a turned q, B at m(b))`. Each pair's cost
stands alone, so the best puzzle for BOTH sides is one assignment, solved
exactly (the harness checks it against brute force). The back sheet is A′
itself, laid out with the front's kerf spacing, which is the same from
either side.

**The harness simulates the physical process** from the two printed sheets
alone. It cuts fronts from A and backs from A′ read from behind, follows the
solution's instructions, and checks that the backs show B and the fronts show
B′ pixel for pixel. A planted case that needs quarter turns (B made of A's
tiles in mirrored columns, each turned) is solved exactly, with 16 of 24
pieces turned. That would fail if any turn's direction were wrong on either
side.

## Tabs that keep pieces interchangeable

Ordinary jigsaw tabs (each knob pointing either way at random) would lock every
piece to its own slot. `core/tabs.js` cuts every piece to one of a few shapes
instead:

- **The curves.** A shared edge is traversed in opposite directions, with
  opposite normals, by its two pieces. A socket is therefore a knob seen as
  `(L − t, −v)`, points reversed.
  - *Classic* puts a knob on every right and bottom edge and a socket on every
    left and top one. All inner pieces are one shape by translation, but they
    cannot turn.
  - *Twin* uses a curve that is its own reflection through the edge's middle
    (a knob on one half, a socket on the other). The same curve on all four
    edges gives a shape that tiles by translation and is unchanged by a
    quarter turn (Escher's construction).
- **A straight frame** makes border pieces differ by which sides are flat.
  `fits(i, j, q)` (flat sides turned q equal the slot's) is passed to the
  solvers as a hard constraint (`allowed`). A pairing that cannot fit costs
  more than any whole assignment, and the greedy solver's same-image fallback
  only trades between pieces that fit.
- **True shapes everywhere.** Each piece's mask is rasterized once per flat-
  sides combination, in its tile grown by a margin, and `eachPixel` maps it
  to where it lands. The result, A′ and B′ are all built from those masks.
  The harness checks that the pieces tile the picture (every pixel exactly
  once, also shuffled and turned), that a tabbed scramble is rebuilt exactly,
  and that a two-sided tabbed puzzle simulated from its printed sheets shows B
  exactly.
- **Cut sheets.** Each inner edge's curve depends only on where it is, so one
  set of curves serves the cut sheet and every arrangement's layout (mirrored
  for a view from behind). They are open polylines in the SVG and DXF.

## Quadtree pieces

- **The split comes from the target alone** (`src/quadtree.js`). Both images
  are cut with it, so each size class is a set of interchangeable squares,
  and each class is solved on its own by the grid mode's solvers. That
  covers optimal or greedy, every turn (the squares make quarter turns
  always possible), and same-image mode. A class of one piece cannot
  move, and the test allows for that.
- **Greedy splitting by gain.** The cell whose split most reduces the
  target's squared error about cell means (in Lab) goes next, until the
  piece count is reached or every cell is at the deepest level. Errors come
  in constant time from summed-area tables, and ties go to the earlier cell.
  A flat cell's gain is clamped at 0: rounding made it −1e-12, so flat cells
  never split even when asked to.
- **Whole pixels at every level:** `gridFor` rounds the base tile to a
  multiple of 2^levels, so every square has an integer size and position.
- **Thumbnails** are k×k area averages of each square, whatever its size, so
  comparisons within a class are like for like. k never exceeds the square's
  own size.
- **The harness** checks that the split covers every pixel exactly once, that
  detail draws the small squares (all 32 smallest landed in the noisy half
  of a half-flat test image), and that a copy shuffled and turned within each
  class is rebuilt exactly by both solvers.

## The piece model

`pieces.buildPieces` gives every source tile `{src, dst, w, h, outline, rot,
transform, cost, error}`. `rot` is the number of quarter turns
counter-clockwise, and `transform` is the same as a name. Pieces are indexed
and labelled by their source tile, row by row, which is the order they are
numbered on the printed cut sheet. `outline` is the tile rectangle for now:
it is the hook for other shapes. The animation and the SVG read pieces only
through this model.

## Animate

Pieces leave in the greedy order (destination nearest the start point first;
the middle when the optimal solver chose them), each
taking 40% of the timeline with an ease-in-out and a slight lift. The layers
are drawn in order: waiting pieces, then landed pieces, then pieces in flight.
That way a landed piece covers whatever has yet to leave its slot.
