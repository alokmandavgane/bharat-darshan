// The clay / paper look (PLAN.md section 3): banded hypsometric colour, one soft key
// light from the north-west with wrap, ambient occlusion, paper grain, flat ocean with a baked
// coastal shadow, lighter desaturated neighbours, scored borders from distance fields.
uniform sampler2D uHeight;     // R16F metres, LINEAR
uniform vec2 uHeightTexel;     // 1 / heightmap size
uniform vec4 uLocalRect;       // country-uv rect the bound rasters cover; (0,0,1,1) is the country tier
uniform sampler2D uShade;      // r: ambient occlusion (occlusion.js), g: coastal shadow (half res, LINEAR)
uniform sampler2D uIds;        // r: state id / 255 (NEAREST)
uniform sampler2D uIndiaEdge;  // signed distance to India's outline: 0.5 on it, up inside
uniform float uEdgeRangeKm;    // distance the field reaches, each way
uniform sampler2D uStateEdge;  // the same, for the unit lifted out of the plate
uniform vec4 uStateRect;       // country-uv rect that field covers
uniform float uStateEdgeRangeKm;
uniform float uHasStateEdge;   // 0 until the unit's package has arrived
uniform sampler2D uBorders;    // r: internal, g: external border field, 255 on the line
uniform float uBorderRangeKm;  // distance at which the border field reaches 0
uniform float uBorderTexelKm;  // world size of one border-field texel
uniform sampler2D uGrain;      // tiling noise, 128 texels a tile, mipmapped
uniform vec2 uSizeKm;
uniform float uExag;
uniform float uGamma;
uniform float uHRef;
uniform float uKmPerPx;        // world size of one screen pixel (orthographic)
uniform vec2 uLightDir;        // key light's ground direction, turned with the camera (F4)
uniform vec3 uShadow;          // the model's shadow on the paper: throw km, jitter km, strength
uniform vec3 uShadowTint;      // what colour the paper goes where the model blocks the light
uniform float uBlockLift;      // km the state view's block stands above the plate, or 0

// How far a shadow is thrown per km of height: the light is (uLightDir, 1.35) with
// |uLightDir| = sqrt(2), so its elevation is atan(1.35 / sqrt(2)) and this is its
// cotangent. Keep it in step with terrain.frag's L and with wall.vert.
const float LIGHT_COT = 1.0476;
uniform float uSelected;       // state id or -1
uniform float uHover;          // state id or -1
uniform float uRegion;         // draw only this state id (the lifted block), or -1 for everything
uniform float uHole;           // state id drawn as a flat dark socket, or -1
uniform float uDim;            // 0..1: quieten every other state (state view)
uniform float uOnlyIndia;      // 1: draw India alone as a cut-out on the page, no sea or neighbours
uniform float uPrismKm;        // above 0 while a `prisms` layer raises the states (terrain.vert.glsl)
uniform float uPool;           // 1 on the backdrop: end as a round pool, not at the rect
uniform sampler2D uChoroLut;   // r: band index, g: 255 where a region has a value (NEAREST; 256 or more wide)
uniform sampler2D uChoroIds;   // a fill's own id raster, when it has one: an `areas` layer, the census districts (NEAREST)
uniform float uChoroOwnIds;    // 1 when the fill is indexed by that raster and not by the states
uniform vec3 uChoroColors[8];  // the scale's band colours
uniform float uChoroDirect;    // 1 when the lookup holds each area's own sRGB colour instead
uniform float uChoroMix;       // 0..1: how far the choropleth has faded in
uniform vec3 uTable;           // colour the model sits on
uniform vec3 uOcean;
uniform vec3 uBands[7];        // hypsometric palette, low to high
uniform vec3 uClay;            // the `plain` base style's one colour
uniform float uPlain;          // 0 bands, 1 clay (PLAN.md section 5, "Base styles")
uniform float uBandTops[7];    // upper edge of each band, m

in vec2 vUv;
in vec3 vPos;
#ifdef COLUMNS
flat in float vRegion;         // the state this column is (columns.js)
#endif
out vec4 outColor;

// Country uv -> uv inside whatever rasters are bound. Identity unless a state package is.
vec2 luv(vec2 v) { return (v - uLocalRect.xy) / uLocalRect.zw; }

float lift(float h) {
  return h <= 0.0 ? 0.0 : uExag * pow(h / uHRef, uGamma) * uHRef * 0.001;
}

vec3 terrainNormal(vec2 uv) {
  vec2 t = uHeightTexel;
  float hl = lift(texture(uHeight, uv - vec2(t.x, 0.0)).r);
  float hr = lift(texture(uHeight, uv + vec2(t.x, 0.0)).r);
  float hu = lift(texture(uHeight, uv - vec2(0.0, t.y)).r);   // north
  float hd = lift(texture(uHeight, uv + vec2(0.0, t.y)).r);   // south
  vec2 texelKm = t * uSizeKm * uLocalRect.zw;
  return normalize(vec3((hl - hr) / (2.0 * texelKm.x), 1.0, (hu - hd) / (2.0 * texelKm.y)));
}

/**
 * The clay's normal over one whole pixel. Zoomed out, a pixel spans two or three texels
 * of the heights, and a normal taken at its centre alone picks one slope out of them: the
 * relief comes out grainy and its light flickers as the model moves. Four normals across
 * the pixel are the light it would really gather. Left as their mean, not normalised,
 * because what follows is linear in it. (Mipmaps on the heights were measured against
 * this and lose: they average the slopes away before the light sees them.)
 * dx, dy: a quarter of a pixel in uv, taken by the caller outside any branch.
 */
vec3 pixelNormal(vec2 uv, vec2 dx, vec2 dy) {
  vec2 texels = 4.0 * (abs(dx) + abs(dy)) / uHeightTexel;
  if (max(texels.x, texels.y) < 1.25) return terrainNormal(uv);
  return 0.25 * (terrainNormal(uv + dx + dy) + terrainNormal(uv + dx - dy)
               + terrainNormal(uv - dx + dy) + terrainNormal(uv - dx - dy));
}

/**
 * Paper grain, 0..1, fixed to the model and the same size on the screen at every zoom: a
 * texel is one to two pixels. At one size on the ground it was a dozen texels to a pixel
 * from the home view, which is static that crawled as the model turned, and blots ten
 * pixels wide close up. Each doubling of the zoom has its own octave of the one texture;
 * two are on show at a time and cross over as the camera moves, evened out so the grain
 * keeps its strength half way. The turn between octaves hides the tile's repeat.
 */
float paperGrain(vec2 km) {
  float octave = log2(uKmPerPx * 2.8);           // 2.8 texels to a km at octave 0
  float k = floor(octave), f = octave - k;
  float a = k * 2.4, b = a + 2.4;
  vec2 p = km * (2.8 / 128.0) * exp2(-k);
  float fine = texture(uGrain, mat2(cos(a), sin(a), -sin(a), cos(a)) * p).r;
  float coarse = texture(uGrain, mat2(cos(b), sin(b), -sin(b), cos(b)) * p * 0.5).r;
  return 0.5 + (mix(fine, coarse, f) - 0.5) / sqrt(f * f + (1.0 - f) * (1.0 - f));
}

vec3 bandColour(float h) {
  vec3 c = uBands[0];
  for (int i = 0; i < 6; i++) {
    // soft band edges; the snow line is kept narrow so plateaus stay clay-coloured
    float w = i == 5 ? uBandTops[i] * 0.08 : max(20.0, uBandTops[i] * 0.3);
    c = mix(c, uBands[i + 1], smoothstep(uBandTops[i] - w, uBandTops[i] + w, h));
  }
  return c;
}

/** An 8-bit sRGB colour back to the linear light the shading works in. */
vec3 srgbToLinear(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
}

/** One area id resolved through the layer's lookup: its colour, and 0 alpha for "none". */
vec4 areaColour(float aid) {
  vec4 texel = texture(uChoroLut, vec2((aid + 0.5) / float(textureSize(uChoroLut, 0).x), 0.5));
  if (uChoroDirect > 0.5) return vec4(srgbToLinear(texel.rgb), step(0.5, texel.a));
  vec2 lut = texel.rg;
  int band = clamp(int(lut.r * 255.0 + 0.5), 0, 7);
  return vec4(uChoroColors[band], step(0.5, lut.g));
}

/**
 * An `areas` layer's fill, reconstructed to sub-texel accuracy.
 *
 * The layer ships one area id per texel, so reading it NEAREST steps along the texel
 * grid: past the raster's own pitch -- 3.4 km, which a 700 km view crosses in four
 * pixels -- the edges read as a staircase. Bilinear weights over the four texels around
 * the point give each candidate area a coverage of this pixel, and the contour where a
 * coverage passes a half is a smooth curve through the grid rather than along its steps.
 * `fwidth` then holds that crossing to about a screen pixel, so the edge stays crisp at
 * every zoom instead of softening as the texels grow. It is the trick a distance-field
 * glyph is drawn with, run on a field the build already ships, so it costs no bytes.
 *
 * Returns the area's colour in rgb and how much of this pixel it covers in a; a is 0
 * where the winner is "no area here", which leaves the clay alone.
 */
vec4 areaFill(vec2 uv) {
  vec2 ts = vec2(textureSize(uChoroIds, 0));
  vec2 g = uv * ts - 0.5;
  vec2 i0 = floor(g);
  vec2 f = g - i0;
  float w[4] = float[4]((1.0 - f.x) * (1.0 - f.y), f.x * (1.0 - f.y),
                        (1.0 - f.x) * f.y, f.x * f.y);
  vec2 off[4] = vec2[4](vec2(0.5, 0.5), vec2(1.5, 0.5), vec2(0.5, 1.5), vec2(1.5, 1.5));
  float ids[4];
  // An id is a byte, or two -- low then high -- for the census's 640 districts; a
  // one-channel raster reads 0 in g, so the same sum serves both.
  for (int k = 0; k < 4; k++) {
    vec2 b = floor(texture(uChoroIds, (i0 + off[k]) / ts).rg * 255.0 + 0.5);
    ids[k] = b.x + 256.0 * b.y;
  }
  // The two best-covered candidates: the pixel is somewhere on the edge between them.
  float firstId = 0.0, secondId = 0.0, firstCov = -1.0, secondCov = -1.0;
  for (int k = 0; k < 4; k++) {
    float cov = 0.0;
    for (int j = 0; j < 4; j++) cov += ids[j] == ids[k] ? w[j] : 0.0;
    if (cov > firstCov) {
      if (ids[k] != firstId) { secondId = firstId; secondCov = firstCov; }
      firstId = ids[k]; firstCov = cov;
    } else if (ids[k] != firstId && cov > secondCov) { secondId = ids[k]; secondCov = cov; }
  }
  // Where the winner's coverage passes a half, held to a pixel so the edge is neither a
  // staircase nor a smear. A pixel that one area covers outright never sees the blend.
  float edge = firstCov / max(firstCov + secondCov, 1e-5);
  float aa = max(fwidth(edge), 1e-4);
  float t = smoothstep(0.5 - aa, 0.5 + aa, edge);
  vec4 a = areaColour(firstId), b = areaColour(secondId);
  vec4 fill = mix(b, a, t);
  // A fine line where two areas meet. The colours say which kind an area is, and two of
  // a kind side by side -- the Godavari and Krishna basins, two plateaus -- are one colour
  // and would read as one area without it. `edge` passes a half on the contour and
  // fwidth measures it in pixels, so the line is a pixel wide at any zoom; it is drawn
  // only between two areas, never against "no area", where the fill already fades out.
  float px = abs(edge - 0.5) / aa;
  float line = (1.0 - smoothstep(0.7, 1.6, px)) * a.a * b.a * step(0.5, abs(firstId - secondId));
  fill.rgb *= 1.0 - 0.38 * line;
  return fill;
}

#ifdef COLUMNS
/**
 * Signed distance to one state's outline, km, up inside. The border fields say how far the
 * nearest outline is and not which side of it this is; the ID raster says which side, a
 * texel at a time. Signed at the four texels round the point and then blended, the zero
 * falls on the smoothed curve itself (0.06 km off it in the fine tier, 0.4 in the coarse),
 * where the raster alone would be a staircase beside the walls.
 *
 * With no outline near, the four are on one side and the most of them say which: the raster
 * has a few single texels of one state inside another, too small to be given an outline,
 * and each would be a chip of the one floating over a hole in the other.
 */
float columnEdgeKm(vec2 uv) {
  ivec2 size = textureSize(uBorders, 0);
  vec2 g = uv * vec2(size) - 0.5;
  ivec2 i0 = ivec2(floor(g));
  vec2 f = g - vec2(i0);
  float d[4];
  float near = 1e6, side = 0.0;
  for (int k = 0; k < 4; k++) {
    ivec2 t = clamp(i0 + ivec2(k & 1, k >> 1), ivec2(0), size - 1);
    vec2 b = (1.0 - texelFetch(uBorders, t, 0).rg) * uBorderRangeKm;
    float coast = abs(texelFetch(uIndiaEdge, t, 0).r * 2.0 - 1.0) * uEdgeRangeKm;
    float km = min(min(b.r, b.g), coast);
    float in_ = abs(texelFetch(uIds, t, 0).r * 255.0 - vRegion) < 0.5 ? 1.0 : -1.0;
    d[k] = in_ * km;
    near = min(near, km);
    side += in_;
  }
  if (near > 0.75 * uBorderTexelKm) return side > 0.0 ? near : -near;
  return mix(mix(d[0], d[1], f.x), mix(d[2], d[3], f.x), f.y);
}
#endif

void main() {
  float h = texture(uHeight, luv(vUv)).r;
  float land = smoothstep(-20.0, -5.0, h);          // ocean texels are <= -25 m by construction
  vec2 shade = texture(uShade, luv(vUv)).rg;
  float id = floor(texture(uIds, luv(vUv)).r * 255.0 + 0.5);

  // The lifted unit's own signed edge, once its package is here. It is what the block
  // trims its rim with and what the plate cuts its socket from, so both end on the curve
  // the walls stand on rather than on the step the ID raster takes.
  vec2 sUv = (vUv - uStateRect.xy) / uStateRect.zw;
  float inRect = step(0.0, sUv.x) * step(sUv.x, 1.0) * step(0.0, sUv.y) * step(sUv.y, 1.0);
  float stateEdgeKm = uHasStateEdge * inRect > 0.5
    ? (texture(uStateEdge, sUv).r * 2.0 - 1.0) * uStateEdgeRangeKm
    : -uStateEdgeRangeKm;

  // The country's own silhouette comes from the signed field, not from the ID raster:
  // the walls standing on it follow the smoothed outline, and a staircase underneath a
  // smooth wall is what made the coast look sawn. The field is a country raster, so it
  // is read in country uv and only by the plate -- a lifted block has its own mask.
  float aaKm = 0.75 * uKmPerPx;
  float plate = step(uRegion, -0.5);
  float mine = 1.0;
  // The unit's field says nothing past its range, about 2 km. Asked for a wider blend than
  // that, from further out, it would leave the block's whole rect standing: clear, but in
  // the way of whatever is drawn behind it.
  float stateAa = min(aaKm, 0.95 * uStateEdgeRangeKm);
  if (uRegion >= 0.0) {
    if (uHasStateEdge > 0.5) {
      if (stateEdgeKm < -stateAa) discard;
      mine = smoothstep(-stateAa, stateAa, stateEdgeKm);
    } else if (abs(id - uRegion) >= 0.5) {
      discard;
    }
  }
  float edgeKm = (texture(uIndiaEdge, vUv).r * 2.0 - 1.0) * uEdgeRangeKm;
  float inIndia = smoothstep(-aaKm, aaKm, edgeKm);
#ifdef COLUMNS
  // Trimmed on its own state's outline, and all of it is that state: no sea, no cut-out.
  // It is solid up to the outline and softens outside it, over the side below or whatever
  // lies behind: softened inside, it would show the hollow under it, where nothing is
  // drawn. The fifth of a texel is as far as this edge and the side's ever part.
  float columnKm = columnEdgeKm(vUv) + 0.2 * uBorderTexelKm;
  if (columnKm < -1.5 * aaKm) discard;
  mine = smoothstep(-1.5 * aaKm, 0.0, columnKm);
  id = vRegion;
  land = inIndia = 1.0;
  edgeKm = uEdgeRangeKm;
#endif

  // The model's shadow on the paper. A cut-out with walls standing on a page should cast
  // one, and without it the country reads as printed on the page rather than laid on it.
  //
  // It is a search back along the light for the model: step towards the light, and every
  // step that lands on the country is the country standing between this patch of paper
  // and the lamp. Nearer steps count for more, so the shade is deepest against the coast
  // and thins away from it, which is the penumbra a thick slab throws.
  //
  // The country is read from the ID raster rather than from uIndiaEdge, which would be
  // the obvious choice and is the wrong one: that field is signed distance in a narrow
  // band -- uEdgeRangeKm is 6.8 km at the first-view tier -- so a look 26 km along the
  // light lands outside everything it can say and comes back saturated. The raster is
  // coarse and stepped where the field is smooth, but six offset taps and the falloff
  // between them blur that away at the size a shadow is.
  float shade_ = 0.0;
  if (uOnlyIndia > 0.5 && plate > 0.5 && uShadow.z > 0.0 && inIndia < 0.999) {
    vec2 dir = normalize(uLightDir);
    vec2 side = vec2(-dir.y, dir.x);
    float acc = 0.0, wsum = 0.0;
    for (int i = 0; i < 6; i++) {
      float t = (float(i) + 0.5) / 6.0;
      // a little sideways jitter as well, to break up the raster's 1.7 km stair
      vec2 p = vUv + (dir * (t * uShadow.x) + side * ((float(i) - 2.5) * uShadow.y * 0.22)) / uSizeKm;
      float w = 1.0 - 0.62 * t;
      acc += w * step(0.5, texture(uIds, luv(p)).r * 255.0);
      wsum += w;
    }
    shade_ = (acc / wsum) * uShadow.z * (1.0 - inIndia);
  }
  // Outside the cut-out the plate draws nothing -- unless it is drawing the shadow.
  if (uOnlyIndia > 0.5 && plate > 0.5 && edgeKm < -2.0 * aaKm && shade_ <= 0.002) discard;
  float india = mix(step(0.5, id), inIndia, plate);
  // Inside the cut-out everything is the model, whatever the heightmap says the sea does.
  // Without this the silhouette is clean but frays just inside itself, where coastal
  // texels read below sea level and were painted as ocean at full opacity.
  if (uOnlyIndia > 0.5 && plate > 0.5) land = max(land, inIndia);
  float hole = uHole >= 0.0 ? 1.0 - step(0.5, abs(id - uHole)) : 0.0;

  // --- land: colour by height, lit by one soft light with wrap, creased by AO
  // The sea is a flat sheet painted over all of this, so it is spared the slopes.
  vec2 at = luv(vUv), dx = dFdx(at) * 0.25, dy = dFdy(at) * 0.25;
  vec3 n = vec3(0.0, 1.0, 0.0);
  if (land > 0.0) n = pixelNormal(at, dx, dy);
  // The key light belongs to the room, not to the model: it stays over the viewer's
  // left shoulder as the model turns, so turning it is like turning a thing under a
  // lamp. It is also the cartographic rule -- light from the bottom of the screen makes
  // the eye read valleys as ridges -- and now that yaw goes the whole way round, a lamp
  // bolted to the model's north-west would light the south-up view from below.
  // uLightDir is the home north-west direction turned by the camera's yaw (see terrain.js).
  vec3 L = normalize(vec3(uLightDir.x, 1.35, uLightDir.y));
  float wrap = 0.6;
  float diff = clamp((dot(n, L) + wrap) / (1.0 + wrap), 0.0, 1.0);
  vec3 sun = vec3(1.0, 0.97, 0.92);
  vec3 sky = vec3(0.90, 0.93, 1.0);
  vec3 light = sky * 0.50 + sun * 0.62 * diff;
  float ao = mix(1.0, shade.r, 0.75);
  // The base style. A thematic page asks for `plain` and the bands give way to one clay,
  // so the page's own colours are the only colours on the model; the light and the
  // occlusion carry the relief by themselves. Physical pages keep the bands.
  vec3 albedo = mix(bandColour(h), uClay, uPlain);
  // A choropleth tints the clay rather than covering it: the value replaces the
  // hypsometric colour, and the same light, ambient occlusion and grain go over the top,
  // so the relief is still there to read under the colour. A region with no value keeps
  // its own colour, and so do the sea, the neighbours and the backdrop, whose id is 0.
  if (uChoroMix > 0.0) {
    // Which id the fill is chosen by. A choropleth asks the state under the pixel; an
    // `areas` layer asks its own raster, where an id is a plateau or a coalfield. That
    // raster covers the whole country, so it is read in country uv (vUv) rather than
    // through luv(), which a lifted block redirects to its own package.
    // A choropleth's edges are the state borders, which the shader already draws as
    // crisp lines from their distance fields; an `areas` raster has no such lines behind
    // it, so its own edges have to be reconstructed (see areaFill).
    // A branch on a uniform, not a ternary: every page that is not an `areas` page would
    // otherwise pay for areaFill's four samples whether or not its result was used.
    vec4 fill;
    if (uChoroOwnIds > 0.5) fill = areaFill(vUv);
    else fill = areaColour(id);
    albedo = mix(albedo, fill.rgb, uChoroMix * fill.a);
  }
  vec3 col = albedo * light * ao;

  // neighbours: same relief, paler and quieter, so India reads without drawing their lines
  float lum = dot(col, vec3(0.3, 0.59, 0.11));
  vec3 quiet = mix(vec3(lum), vec3(0.83, 0.78, 0.71), 0.55);
  col = mix(quiet, col, max(india, 1.0 - land));

  // --- ocean: a flat matte sheet, darker under the coast, a hint of the shelf
  float depth = clamp(-h / 3000.0, 0.0, 1.0);
  vec3 ocean = uOcean * (1.0 - 0.18 * depth);
  ocean = mix(ocean * 1.025, ocean, smoothstep(0.0, 250.0, -h));
  float coast = shade.g * shade.g * (3.0 - 2.0 * shade.g);       // smoothstep of the baked distance
  ocean *= 1.0 - 0.32 * coast;
  col = mix(ocean, col, land);

  // --- borders: the fields measure to the smoothed outlines of step 1, so a level set of
  // one is that curve rather than the pixels under it, and the line is drawn at a width
  // asked for in screen pixels. The old 0.55 and 0.85 were against a field that measured
  // to the border *pixels*, which lent every line half a texel of unearned weight that
  // grew with the zoom, so the numbers here are larger for the same look.
  //
  // What an unsigned field cannot do is hold a line thinner than its own texel: bilinear
  // interpolation across a cell never dips below the smallest of its four corners, so a
  // thinner level set breaks into dashes (5% of the cells on the line at 0.4 texels, none
  // by 0.75). Hold the width at that floor and let the line fade out instead of fattening
  // once the camera has outrun what the field can say.
  vec2 b = texture(uBorders, luv(vUv)).rg;
  float dInt = (1.0 - b.r) * uBorderRangeKm;
  float dExt = (1.0 - b.g) * uBorderRangeKm;
  // And the other end: the field reaches uBorderRangeKm from a border and saturates
  // there, so a line asking for more than that (plus its anti-aliasing) finds every
  // pixel on the plate "on a border" and the whole country goes dark -- which is what
  // happened at the zoom ceiling, where a 1.6 px line is 19 km against a 14 km field.
  // The width is capped at half the range, and the line fades out once that cap is
  // under a pixel on screen, since a line that thin is only a darkening of the fill.
  float cap = 0.5 * uBorderRangeKm;
  float aa = min(aaKm, 0.25 * uBorderRangeKm);
  float grain = 0.75 * uBorderTexelKm;
  float askInt = 1.1 * uKmPerPx, askExt = 1.6 * uKmPerPx;
  float held = 1.0 - smoothstep(2.0, 6.0, grain / max(askInt, 1e-6));
  float wInt = clamp(askInt, grain, cap), wExt = clamp(askExt, grain, cap);
  float reach = smoothstep(0.3, 0.8, cap / uKmPerPx);
  // Only the plate scores borders: a block has one state in it, and its rasters are
  // its own, so the country field would be read through the wrong rect.
  float lineInt = plate * held * reach * (1.0 - smoothstep(wInt - aa, wInt + aa, dInt));
  float lineExt = plate * held * reach * (1.0 - smoothstep(wExt - aa, wExt + aa, dExt));
  col = mix(col, col * 0.70, lineInt * 0.85 * land);
  col = mix(col, vec3(0.075, 0.058, 0.050), lineExt * 0.85 * land);

  // --- selection: a warm lift of the fill and a firm outline where it meets its
  // neighbours (one-texel look-around in the ID raster); hover is a whisper of the same
  float sel = india * (1.0 - step(0.5, abs(id - uSelected)));
  float hov = india * (1.0 - step(0.5, abs(id - uHover))) * (1.0 - sel);
  if (uSelected >= 0.0) {
    float n0 = floor(textureOffset(uIds, vUv, ivec2( 1, 0)).r * 255.0 + 0.5);
    float n1 = floor(textureOffset(uIds, vUv, ivec2(-1, 0)).r * 255.0 + 0.5);
    float n2 = floor(textureOffset(uIds, vUv, ivec2( 0, 1)).r * 255.0 + 0.5);
    float n3 = floor(textureOffset(uIds, vUv, ivec2( 0,-1)).r * 255.0 + 0.5);
    float anySel = max(max(1.0 - step(0.5, abs(n0 - uSelected)), 1.0 - step(0.5, abs(n1 - uSelected))),
                       max(1.0 - step(0.5, abs(n2 - uSelected)), 1.0 - step(0.5, abs(n3 - uSelected))));
    float anyOther = max(max(step(0.5, abs(n0 - uSelected)), step(0.5, abs(n1 - uSelected))),
                         max(step(0.5, abs(n2 - uSelected)), step(0.5, abs(n3 - uSelected))));
    float onEdge = max(sel * anyOther, (1.0 - sel) * anySel);
    float dEdge = min(dInt, dExt);
    float wSel = max(2.0 * uKmPerPx, grain);
    float outline = held * (1.0 - smoothstep(wSel - aa, wSel + aa, dEdge)) * onEdge;
    col = mix(col, col * vec3(1.16, 1.07, 0.84) + vec3(0.05, 0.025, 0.0), sel);
    col = mix(col, vec3(0.32, 0.12, 0.04), outline * 0.9);
  }
  col = mix(col, col * 1.07 + 0.015, hov);

  // --- state view: the rest of the country steps back, the socket is flat and dark.
  // The socket is the one edge still cut from the ID raster, a state at a time being
  // more than one field can hold; feathering it over a texel turns its staircase into
  // a shadow, which is what a cut in clay looks like anyway.
  // The socket: the state field when the package is here, else the old raster test
  // feathered over a texel, which is the best a 1.7 km mask can do.
  float socket = uHasStateEdge > 0.5
    ? smoothstep(-stateAa, stateAa, stateEdgeKm) * step(0.0, uHole)
    : hole * smoothstep(0.0, 1.2 * uBorderTexelKm, min(dInt, dExt));
#ifdef COLUMNS
  socket = 0.0;
#endif
  float lumd = dot(col, vec3(0.3, 0.59, 0.11));
  col = mix(col, mix(vec3(lumd), col, 0.45) * 0.82, uDim * land * (1.0 - socket));

  // The lifted block's own shadow, on the country around its socket. The same search
  // back along the light as the plate's shadow on the paper, but looking for the block's
  // footprint -- the id it was cut from -- and thrown by how far it now stands above the
  // plate rather than by the height of the relief. Only the plate draws it: the block is
  // the thing casting it.
  if (plate > 0.5 && uHole >= 0.0 && uBlockLift > 0.0 && uShadow.z > 0.0) {
    vec2 dir = normalize(uLightDir);
    vec2 side = vec2(-dir.y, dir.x);
    float acc = 0.0, wsum = 0.0;
    for (int i = 0; i < 6; i++) {
      float t = (float(i) + 0.5) / 6.0;
      vec2 p = vUv + (dir * (t * uBlockLift * LIGHT_COT) + side * ((float(i) - 2.5) * uBlockLift * 0.06)) / uSizeKm;
      float w = 1.0 - 0.6 * t;
      float idp = floor(texture(uIds, luv(p)).r * 255.0 + 0.5);
      acc += w * (1.0 - step(0.5, abs(idp - uHole)));
      wsum += w;
    }
    col *= 1.0 - (acc / wsum) * uShadow.z * (1.0 - socket) * land;
  }

  col = mix(col, uTable * 0.5, socket);

  // --- paper grain, fixed to the model
  col *= 0.94 + 0.12 * paperGrain(vPos.xz) * (1.0 - socket);

  // Dissolve into what is behind over the last 420 km of the data (premultiplied alpha)
  // instead of ending at a rim: on the backdrop, that is where the fine raster hands
  // over to the coarse one. The cut-out ends on the outline and nowhere else: the west
  // of Kutch lies 20 km inside the rect, and a rim fade there took it away.
  float edge = min(min(vUv.x, 1.0 - vUv.x) * uSizeKm.x, min(vUv.y, 1.0 - vUv.y) * uSizeKm.y);
  float rim = smoothstep(0.0, 420.0, edge);
  float fade = uOnlyIndia > 0.5 && plate > 0.5 ? inIndia : rim;
  // A raised state stands on its own sides, so it is solid to the last: faded, its top
  // would show the inside of them.
#ifdef COLUMNS
  fade = 1.0;
#else
  if (uRegion >= 0.0 && uPrismKm > 0.0) fade = 1.0;
#endif
  // The backdrop is solid the whole way in under the plate, and the engine clears the
  // depth buffer between the two, so the plate covers it wherever the plate is opaque.
  // Fading it in under the plate's own fade looks like the same thing and is not: one
  // sheet composited over another comes to a + b(1 - a), which for b = 1 - a dips to
  // three quarters in the middle of the band -- a quarter of the page showing, in a ring
  // all the way round. Only a solid sheet behind a fading one adds up to an opaque
  // picture.
  //
  // Going out it ends as a round pool rather than at a rectangle. The projection is the
  // plate's, which is what lets the two meet at all, and a cone stretches badly five
  // thousand km from its parallels, so the corners dissolve before they can show.
  if (uPool > 0.5) fade = 1.0 - smoothstep(0.52, 0.86, length(vPos.xz / (uSizeKm * 0.5)));
  fade *= mine;                                           // the block's rim, softened
  vec4 o = linearToOutputTexel(vec4(col, 1.0));
  // The shadow lies under the model, so the clay composites over it rather than being
  // mixed with it: a + b(1 - a), premultiplied, which is one sheet over another.
  float sa = shade_ * rim;
  if (sa <= 0.0) { outColor = vec4(o.rgb * fade, fade); return; }
  vec3 tint = linearToOutputTexel(vec4(uShadowTint, 1.0)).rgb;
  outColor = vec4(o.rgb * fade + tint * sa * (1.0 - fade), fade + sa * (1.0 - fade));
}
