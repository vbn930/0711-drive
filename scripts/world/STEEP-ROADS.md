# STEEPROADS round 2: shared gameplay road bed

The 1 m DGM1 is the height source; it mixes road, banks and retaining walls.
This game now derives a continuous road bed from smoothed centreline samples
and allows the ground beneath roads to depart from the raw terrain (credited
in the game and ODbL notice). This is not a survey of real grades or decks.

## General rule

`road_bed.py` samples the four pinned LGL DGM1 archives along all 517 OSM
road chains, smooths each longitudinal profile (2.5 m sigma) and retains
measured crossfall clipped to 6%. Shared 2.5 m terrain nodes support the whole
source strip, including junctions and seam duplicates. A sparse convex
least-squares projection constrains the actual intersected triangle directions
with margins below 25% longitudinal and 15% cross grade, preserves original
ground as a minority target, and tapers back to source over 7.5 m beyond the
support. LoD2 foundation ring/triangle intersection constraints and actual
near/far station geometry contact points protect fixed structures. Only
pre-existing above-limit directions may have bounded slack; the independent
audit below rejects unnamed/new locations. One named outside-strip source
transition on service way 1495776626 preserves the adjacent off-road crest:
a bounded 50% Gaussian blend toward prior source terrain outside asphalt.

A source conflict at the worst-05 parking aisle (OSM 1299946847) requires a
single 30 × 27.5 m refinement at 0.625 m (49 × 45 generated samples in
c_2027_21593). Meluner Straße 2's LoD2 foundation corner lies 1.706 m from the
road centre, 0.544 m within the default 2.25 m half-width; Büsnauer Straße 91
has only 0.875 m outside clearance. The first 2.5 m solution could not preserve
the foundations and flatten the road simultaneously. `road_bed_detail.py`
uses constrained source profiles, exact ring/triangle breakpoints, and
bending energy to distribute the retaining slope beside the lane. The fine
grid perimeter exactly interpolates the coarse edge (fractional millimetres
preserve quarter-grid edge samples). The mesh, wheel sampler and road drape
consume those same triangles. Far terrain stays coarse; roads draw only on
near tiles, with no change to chunk extent, other grids, models, or road widths.

The two Dachswaldweg virtual barriers (OSM 14009835 and 160037232, missing
underground way 22734672) remain closed at the exact round-one positions.
Neither the original tunnel nor its unknown deck elevation is reconstructed.

## Reproducibility and independent checks

Source grid reference and compact round-one delta are compressed build-time
data under scripts/world, never fetched by the game. They pin the source
baseline and old verifier, not the new authored correction. The general
solver regenerates the new packed bytes and local refined surface. Model
source generators read the immutable source grid, not the later gameplay
modification; their delivered models and collision outlines remain unchanged.
The full source validator still compares the original DGM grid against raw
sources with its unchanged 6 mm limit. Runtime contact and grade checks inspect
the actual modified terrain independently.

```sh
python scripts/world/steep_ground.py check
# With the pinned DGM1 source cache and reviewed source data:
# full build-campus.py calls steep_ground.apply_correction on raw output.
node scripts/world/check-steep-roads.mjs --round1 --check  # expected FAIL
node scripts/world/check-steep-roads.mjs --check          # full acceptance
node scripts/world/check-steep-roads.mjs --strict-zero    # separate zero-fragment diagnostic
node --test scripts/world/road-bed-gate.test.mjs           # old FAIL, new PASS, new spike FAIL
python scripts/world/check-road-bed-contacts.py
node scripts/world/check-road-ground.mjs --check
```

All 517 source rectangle strips are clipped against actual coarse and refined
terrain triangles. Directional slopes are constant within each triangle.
Neither centreline geometry nor strip widths are removed or shrunk; source
length 48,446.194 m includes the unchanged tunnel closures. Overlapping road
strips are counted independently. The 25%/15% limits are unchanged: allowance
requires only bounded existing named edge intervals, no new place, zero
bad centreline on this build, and at most 40 m projected residual in total.

| Measure | Round one | Round two |
| --- | ---: | ---: |
| Road chains | 517 | 517 |
| Centreline above limits | 1,859.257 m | 0 m |
| Projected strip length above limits | 7,966.466 m | 6.149 m |
| Existing named edge sites | 240 ways | 2 ways |

The remaining source-strip residuals are near S-Bahn exit contact
(OSM 24815982: 1.192 m edge only) and the narrow parking frontage
(OSM 1299946847: 4.957 m edge only). The original width is still audited.
The zero-fragment diagnostic remains FAIL; the coordinator's full bounded
acceptance is PASS. No real-world grade exemption is claimed. At the two
sites the remaining steep triangles are along the outside edge, not the
centreline. Original foundation levels differ substantially at worst-05.

The source validator checks seam continuity, exact pack hashes, source
attribution and the fine perimeter. An independent ground-contact audit
splits 1,447 LoD2 building foundation rings at every terrain grid line,
SW-NE diagonal and foundation/terrain crossing (246,901 samples), and also
checks near/far station model vertices. It checks additional departure from
the original foundation contact (maximum 0.0594 m against the 0.1 m gate; it
does not assert all pre-existing source contacts were perfect). At the narrow
frontage the maximum 1 m bank rise beside asphalt is 1.2122 m, not steeper
than the 1.2132 m prior value.
Trees, signs, lamps and furniture dynamically use the modified terrain
sampler and retain their plan positions and existing assets; the moved-anchor
CSV reports every sampled vertical delta. The largest sampled actual ground
change is +4.720 m at world (-82.5, 475), c_2031_21594. The per-road OSM
source index is written/checked by `node scripts/world/road-grade-sources.mjs [--check]`.

No additional terrain download is introduced for the original packed grid;
the small detail is carried inline in the manifest, not as a second whole
campus grid. Hardware FPS, physical-device behaviour and actual survey-level
road/ground accuracy are not checked by the offline or software-renderer tests.

### Integration with current ZVE collision source

The updated review base includes a height-aware ZVE collision generator. The
road-bed terrain makes 34 additional existing near-GLB triangles conservatively
eligible for its car-height band (2,718 → 2,752); none of the original triangles
are removed. Regenerating the collision-only JSON and its runtime manifest
preserves the complete wall outline and all other manifest fields, including
all model files, material hashes, LOD distances, placements and visual geometry.
This avoids excluding a potentially reachable facade after changing terrain.
