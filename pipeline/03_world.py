#!/usr/bin/env python3
"""Step 3: the land around India, coarse, so the model is not standing on nothing.

With Surroundings switched on the map drew the neighbours inside the project grid and
then stopped, a few hundred km out, which left India on a small island of terrain. This
crops a much wider, much coarser sheet -- SCALE tiles of the project grid across and
down, India in the middle one -- from a low zoom of the same elevation source, and the
engine lays it under the plate as a backdrop.

Outputs:
  terrain/world-heights.bin.gz   int16 steps along the rendered curve over the wide rect,
                                 flat where no view can show it (unseen)
  terrain/world-coast.bin.gz     uint8 at half resolution: coastal shadow, and the engine's
                                 ambient occlusion parameters (02_dem.ao_params)

It is not on the first view: the backdrop is fetched the first time Surroundings is
switched on, and nothing else depends on it.

Needs a low zoom of the terrain tiles over the wide box:
  python3 pipeline/03_world.py --fetch
"""
import argparse
import importlib.util
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from pipeline.lib import fetch, grid, lcc, pack  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

_spec = importlib.util.spec_from_file_location('dem', os.path.join(ROOT, 'pipeline', '02_dem.py'))
dem = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(dem)

SCALE = 3.0          # tiles of the project grid across and down, India in the middle
HEIGHT_PX = 640      # about 16 km per pixel: a backdrop, and now on by default, so it is kept small
ZOOM = 4             # terrain tiles at roughly 10 km per pixel
OCEAN_STEP_M = 50.0  # coarser than the country tiers: this is scenery, not bathymetry
# Where the sheet is never on screen its heights are one flat sea, which costs nothing to
# ship: past the round pool it fades out in (terrain.frag.glsl, uPool, gone by 0.86 of the
# half-size) and under the plate (src/engine/world.js, COVERED_KM). Both keep a margin for
# what a visible pixel reads around itself: the occlusion's 66 km, or one cell of the
# coarsest mesh, 41 km, and a texel for the filtering. test/world.test.js holds the centre to what the engine covers.
POOL_END = 0.90
COVERED_KM = 935.0
MARGIN_KM = 100.0


def world_rect():
    """The wide rect in projected metres, and its lon/lat box for the tile fetch."""
    half_e = (grid.E_MAX - grid.E_MIN) * SCALE / 2
    half_n = (grid.N_MAX - grid.N_MIN) * SCALE / 2
    e0, e1 = grid.E_CENTRE - half_e, grid.E_CENTRE + half_e
    n0, n1 = grid.N_CENTRE - half_n, grid.N_CENTRE + half_n
    # The edges of a conic are curved, so walk them rather than trusting four corners.
    t = np.linspace(0, 1, 200)
    ex = np.concatenate([e0 + (e1 - e0) * t, e0 + (e1 - e0) * t, np.full(200, e0), np.full(200, e1)])
    ny = np.concatenate([np.full(200, n0), np.full(200, n1), n0 + (n1 - n0) * t, n0 + (n1 - n0) * t])
    lon, lat = lcc.inverse(ex, ny)
    lon, lat = lon[np.isfinite(lon)], lat[np.isfinite(lat)]
    box = (float(lon.min()), max(-84.0, float(lat.min())), float(lon.max()), min(84.0, float(lat.max())))
    return (e0, n0, e1, n1), box


def size():
    w = (grid.E_MAX - grid.E_MIN) / (grid.N_MAX - grid.N_MIN)
    return int(round(HEIGHT_PX * w / 64.0)) * 64, HEIGHT_PX


def sample(mosaic, xr, width, height, rect):
    """Every output pixel centre: projected -> lon/lat -> Mercator pixel -> bilinear."""
    e0, n0, e1, n1 = rect
    ex = e0 + (np.arange(width) + 0.5) * (e1 - e0) / width
    ny = n1 - (np.arange(height) + 0.5) * (n1 - n0) / height
    EX, NY = np.meshgrid(ex, ny)
    lon, lat = lcc.inverse(EX, NY)
    lat = np.clip(np.nan_to_num(lat, nan=0.0), -84.0, 84.0)
    lon = np.nan_to_num(lon, nan=0.0)
    n = 2 ** ZOOM * 256.0
    mx = (lon + 180.0) / 360.0 * n - xr[0] * 256
    lr = np.radians(lat)
    my = (1.0 - np.log(np.tan(lr) + 1.0 / np.cos(lr)) / np.pi) / 2.0 * n - xr[2] * 256
    return dem.sample_bilinear(mosaic, mx, my)


def unseen(width, height, km):
    """The pixels no view can show, and the flat centre's size in km."""
    x = ((np.arange(width) + 0.5) / width * 2 - 1)[None, :]
    y = ((np.arange(height) + 0.5) / height * 2 - 1)[:, None]
    plate = (grid.E_MAX - grid.E_MIN) / 1000.0, (grid.N_MAX - grid.N_MIN) / 1000.0
    hole = [max(0.0, p - 2 * (COVERED_KM + MARGIN_KM)) for p in plate]
    centre = (np.abs(x) * km[0] < hole[0]) & (np.abs(y) * km[1] < hole[1])
    return (np.hypot(x, y) > POOL_END) | centre, hole


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--fetch', action='store_true', help='download the tiles first')
    ap.add_argument('--out', default=os.path.join(ROOT, 'public', 'data'))
    args = ap.parse_args()

    rect, box = world_rect()
    width, height = size()
    km = (rect[2] - rect[0]) / 1000.0, (rect[3] - rect[1]) / 1000.0
    print(f'  wide rect {km[0]:.0f} x {km[1]:.0f} km, lon {box[0]:.1f}..{box[2]:.1f}, lat {box[1]:.1f}..{box[3]:.1f}')
    if args.fetch:
        fetch.fetch_terrarium(ZOOM, box, margin=1)
    xr = fetch.tile_range(ZOOM, *box, margin=1)
    mosaic = dem.load_mosaic(ZOOM, xr)
    print(f'  mosaic z{ZOOM}: {mosaic.shape[1]}x{mosaic.shape[0]}')

    h = sample(mosaic, xr, width, height, rect)
    land = h > 0.0
    ocean = np.minimum(np.round(np.minimum(h, 0.0) / OCEAN_STEP_M) * OCEAN_STEP_M, -OCEAN_STEP_M)
    h = np.where(land, np.maximum(h, 0.0), ocean)

    km_per_px = km[1] / height
    land2 = dem.box_down(land.astype(np.float32), 2) >= 0.5
    # The plate searches its horizon about 45 km out; at this pitch that is three cells,
    # not thirteen, or the backdrop's hills would shade each other across 200 km and the
    # sheet would read far darker than the plate it hands over to.
    reach = dem.AO_STEPS[-1] * (grid.HEIGHT_KM / 1024) * 2
    # The engine computes it (src/engine/occlusion.js); the coast pack says how.
    steps = tuple(s for s in dem.AO_STEPS if s * km_per_px * 2 <= reach) or (1,)
    print(f'  ambient occlusion: {len(steps)} steps, reaching {max(steps) * km_per_px * 2:.0f} km')
    # The same coastal shadow the plate bakes, in km. Widening it here was what made the
    # sea change tone across the band where the two sheets hand over.
    r = max(1, int(np.ceil(dem.COAST_RANGE_KM / (km_per_px * 2))))
    d = dem.bounded_distance(land2, r)
    coast = np.where(land2, 0.0, 1.0 - np.clip(d / r, 0.0, 1.0))
    coast8 = np.clip(np.round(coast * 255), 0, 255).astype(np.uint8)

    # Last, so the coast above is still measured to the real one.
    hidden, hole = unseen(width, height, km)
    h = np.where(hidden, -OCEAN_STEP_M, h)

    out = os.path.join(args.out, 'terrain')
    p1 = os.path.join(out, 'world-heights.bin.gz')
    p2 = os.path.join(out, 'world-coast.bin.gz')
    s1 = pack.write(p1, pack.encode_curve(h, dem.HEIGHT_CURVE), 'int16', 'plane', split=True, kind='world-heights',
                    units='m', curve=dem.HEIGHT_CURVE, km_per_px=km_per_px,
                    width_km=round(km[0], 1), height_km=round(km[1], 1), scale=SCALE,
                    flat_km=[round(v, 1) for v in hole], source=f'terrarium z{ZOOM}')
    s2 = pack.write(p2, coast8, 'uint8', 'plane', kind='world-coast', km_per_px=km_per_px * 2,
                    coast_range_km=dem.COAST_RANGE_KM, ao=dem.ao_params(steps))
    print(f'  {width}x{height}: {km_per_px:.1f} km/px, heights {h.min():.0f}..{h.max():.0f} m, '
          f'land {land.mean() * 100:.1f}%, {hidden.mean() * 100:.0f}% never seen; wrote {os.path.relpath(p1, ROOT)} ({s1 / 1024:.0f} KB), '
          f'{os.path.relpath(p2, ROOT)} ({s2 / 1024:.0f} KB)')


if __name__ == '__main__':
    main()
