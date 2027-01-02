# Campus artwork-inspired landmarks (original procedural models)

This kit contains five original authored forms, not reproductions or 3D scans. Four map-corroborated sites are integrated; the fifth is intentionally withheld from the game. No source artwork images, image-derived textures, letterforms, signatures, source mesh, or traced artwork composition were used. Locations and recorded dimensions identify the site; colours, forms, orientations and estimated dimensions are new. No clearance to commercialise the original artworks is implied.

## Public source and placement record

| Site reference / independent model | Public location/size evidence | Authored size (W × D × H m) | Placement |
|---|---|---:|---|
| Ikarus-Nadel / jade spire | [Vaihingen district listing](https://stuttgart-vaihingen.info/profile/ikarus-nadel/) records height 9 m; pinned OSM named node [5259969082](https://www.openstreetmap.org/node/5259969082). Base diameter/dimensions not published. | 2 × 2 × 9 (height sourced) | 48.7500319, 9.1054628; c_2031_21598 |
| Rosa Treppe / rose seats | [University's art inventory](https://www.f08.uni-stuttgart.de/formen-und-kraefte/leerstuehle-skulptur/) records concrete seating sculpture at Pfaffenwaldring 9; pinned OSM named node [5911627802](https://www.openstreetmap.org/node/5911627802). Dimensions NC. | 3.8 × 2.4 × 1.65 (authored estimate) | 48.7462480, 9.1055350; c_2031_21597 |
| Haus und Stuhl / portal, tower and bench | [University inventory](https://www.f08.uni-stuttgart.de/formen-und-kraefte/haus-und-stuhl/) and [campus art guide map p.2](https://www.f08.uni-stuttgart.de/.content/media/img_formen_und_kraefte/Broschuere-Formen-und-Kraefte.pdf#page=2) identify PWR 47/plaza position north of station and west of Rosa Treppe. Pinned OSM unnamed architecture artwork node [5911627801](https://www.openstreetmap.org/node/5911627801) corroborates location by topology; not survey accuracy. Dimensions NC. | 4.8 × 3.2 × 3.1 (authored estimate) | 48.7461560, 9.1052239; c_2030_21596; medium-confidence map match |
| Vaihinger Mädchen / pastel abstract figures | [City artwork listing](https://www.stuttgart.de/organigramm/adresse/wolfgang-thiel-vaihinger-maedchen) records 3.4 × 5 × 10 m; [public art portal](https://kunst-im-oeffentlichen-raum-stuttgart.de/kunstwerke/wolfgang-thiel-vaihinger-maedchen) JSON-LD coordinates 48.745974, 9.103617, within 0.83 m of pinned OSM installation node [14121059530](https://www.openstreetmap.org/node/14121059530). | 10 × 5 × 3.4 (overall sourced) | 48.745974, 9.103617; c_2030_21596 |
| Bandtäle 2 sculpture / independent tilted cube and two stones | [Building address](https://www.uni-stuttgart.de/universitaet/unser-campus/barriere-informationen/Bandtaele-2/) and [public building record p.1](https://www.uni-stuttgart.de/universitaet/profil/nachhaltigkeit/energie/energieausweise/doc/Energieausweis_EnEV_2013_Bandtaele_02.pdf#page=1) establish site context only. OSM building [32543965](https://www.openstreetmap.org/way/32543965) bounds 48.7516021–48.7523845, 9.0888052–9.0892635 (approx. x −1472…−1439, z −934…−847). Exact sculpture position/dimensions NC. | 4 × 3.2 × 2.7 (authored placeholder) | **Not placed.** Obtain reliable exact position and clearance before enabling. |

Pinned OSM geometry from this repository is © OpenStreetMap contributors (ODbL 1.0; see existing ODbL notice). All yaw values are new gameplay placements chosen for clearance, not measured original poses. Campus inventory references public factual context only. Colour/shape are visual mood interpretations and not measurements. Site/size estimates are not survey claims.

## Runtime
The actual street-furniture fetch path appends the four authored records to the existing asset in memory. All source asset bytes and generation remain unchanged. The existing per-zone vertex-colour batch, single material, and zero emissive mask are reused; there is no new external file or texture. Every model uses near/far geometry and the existing desktop 80/220 m and mobile 55/120 m detail/view ranges. The shared collision layer registers 28 segment edges and four closed footprints at boot; these are independent of visuals/LOD or residency, and match the model bases. The near spire enclosure is a conservative common polygon for the smaller far base.

| Model | Near triangles | Far triangles |
|---|---:|---:|
| Jade spire | 184 | 46 |
| Rose seats | 72 | 48 |
| Portal/tower/bench | 96 | 84 |
| Pastel figures | 124 | 64 |
| Balance stones (not placed) | 196 | 52 |
| **All five** | **672** | **294** |
| Game subset | 476 | 242 |

The count limits are ≤6000 near/≤300 far combined across *all five*, rather than per model; at most 1 additional visible draw in each affected tile (one shared batch already present). Local profile tests on actual shipped furniture asset (same tiles and sampled camera points before/after) measured max +268 triangles/+0 draws desktop, +256/+1 mobile. These are batch-stat measurements, not GPU benchmarks or representative frame-rate claims.

## Placement audit
Run `node scripts/world/check-sculptures.mjs` to recheck pinned raw OSM path segments (explicit width where supplied, otherwise conservative assumed widths), derived actual roads, original/replacement building footprints, station exact solids, existing furniture (1.2 m pad), and tree trunks. Minimum footprint-edge clearance ≥0.5 m at all tested placed sites; triangulated terrain sampled at center, vertices and edge quarters keeps the foundation seated. Minimum path edge margins (spire/seats/house/stage) 4.216 / 0.846 / 4.891 / 0.704 m; minimum road edge margins 60.135 / 19.195 / 13.408 / 41.490 m. Stage chooses 165° at city coordinates to avoid the nearby tree trunk (0.595 m margin); not a reconstruction of actual orientation. The audit checks explicit centerline corridors and model trunks, not real-world walk widths, canopy volume or inaccessible surveyed positions.
