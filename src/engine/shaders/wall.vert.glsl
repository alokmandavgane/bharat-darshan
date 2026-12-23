// Sides of the lifted state block: quads along the outline, top edge on the terrain. On a
// `prisms` page the top is the state's column, so these are the column's sides.
uniform sampler2D uHeight;
uniform vec2 uSizeKm;
uniform float uExag;
uniform float uGamma;
uniform float uHRef;
uniform float uLift;
uniform float uDepth;        // slab thickness, km
uniform vec2 uLightDir;      // key light's ground direction, turned with the camera (F4)
uniform vec4 uLocalRect;     // country-uv rect the bound heightmap covers; (0,0,1,1) is the country tier
uniform float uRegion;       // the block's state, or -1 for the country's own sides
uniform sampler2D uPrismLut; // a `prisms` layer, as in terrain.vert.glsl
uniform float uPrismKm;

#ifdef COLUMNS                // the raised states' sides (columns.js), one state a vertex
uniform vec2 uGrid;          // quads across and down in the tops' mesh
in float region;
#endif

in vec2 side;                // outward normal of the segment, in the ground plane

out float vLit;
out float vT;                // 1 at the top edge, 0 at the bottom

vec2 luv(vec2 v) { return (v - uLocalRect.xy) / uLocalRect.zw; }

float lift(float h) {
  return h <= 0.0 ? 0.0 : uExag * pow(h / uHRef, uGamma) * uHRef * 0.001;
}

#ifdef COLUMNS
/** The top as the mesh draws it: its own nodes, on its own two triangles a quad (line.vert.glsl). */
float ground(vec2 st) {
  vec2 g = st * uGrid;
  vec2 i0 = floor(g), f = g - i0;
  vec2 a = i0 / uGrid, b = (i0 + 1.0) / uGrid;
  float h10 = lift(texture(uHeight, vec2(b.x, a.y)).r);
  float h01 = lift(texture(uHeight, vec2(a.x, b.y)).r);
  if (f.x + f.y <= 1.0) {
    float h00 = lift(texture(uHeight, a).r);
    return h00 + f.x * (h10 - h00) + f.y * (h01 - h00);
  }
  float h11 = lift(texture(uHeight, b).r);
  return h11 + (1.0 - f.x) * (h01 - h11) + (1.0 - f.y) * (h10 - h11);
}
#endif

void main() {
  vec2 st = vec2(position.x / uSizeKm.x + 0.5, position.z / uSizeKm.y + 0.5);
#ifdef COLUMNS
  float id = region;
  float top = ground(st) - 0.15;       // tucked under the top, which reaches a little past it
#else
  float id = uRegion;
  float top = lift(texture(uHeight, luv(st)).r) + uLift;
#endif
  if (id >= 0.0) {
    vec2 pr = texture(uPrismLut, vec2((id + 0.5) / 256.0, 0.5)).rg;
    top += uPrismKm * pr.r * step(0.5, pr.g);
  }
  float y = position.y > 0.5 ? top : uLift - uDepth;
  vT = position.y;
  vLit = 0.72 + 0.28 * dot(normalize(side), normalize(uLightDir));   // the key light, which turns with the camera
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position.x, y, position.z, 1.0);
}
