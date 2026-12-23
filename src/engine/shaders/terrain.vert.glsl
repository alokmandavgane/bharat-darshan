// Displaces a flat grid by the heightmap. Heights <= 0 (ocean) stay on the y = 0 sheet.
uniform sampler2D uHeight;   // R16F metres
uniform vec2 uSizeKm;        // grid width, height in km
uniform float uExag;         // vertical exaggeration
uniform float uGamma;        // curve exponent (PLAN.md section 6)
uniform float uHRef;         // reference height for the curve, m
uniform sampler2D uIds;      // state id / 255 (NEAREST)
uniform float uHole;         // id whose ground is flattened (the socket a lifted block left), or -1
uniform float uRegion;       // the one state this mesh is (the lifted block), or -1 for the plate
uniform float uLift;         // km added to everything drawn by this material (the lifted block)
uniform vec4 uLocalRect;     // country-uv rect the bound rasters cover; (0,0,1,1) is the country tier
// A `prisms` layer: how far each region is raised, as a lookup by id (r: 0..1 of the
// layer's range, g: 255 where the region has a value). The drawing only a 3D atlas has
// -- population or output as the height of the ground itself rather than as its colour.
uniform sampler2D uPrismLut;
uniform float uPrismKm;      // km the top of the range stands up; 0 when no prisms layer is on
#ifdef COLUMNS                // the raised states themselves (columns.js): one state a vertex
in float region;
flat out float vRegion;
#endif

out vec2 vUv;
out vec3 vPos;               // scene km: x east, y up, z south

vec2 luv(vec2 v) { return (v - uLocalRect.xy) / uLocalRect.zw; }

float lift(float h) {
  return h <= 0.0 ? 0.0 : uExag * pow(h / uHRef, uGamma) * uHRef * 0.001;
}

void main() {
  float h = texture(uHeight, luv(uv)).r;
  float y = lift(h);
  // Only a mesh that is one state is raised: a column, or the lifted block, all of it
  // together however far it reaches past the outline, and the fragment shader trims it
  // there. The plate stays down. It spans every border, so a step in it is a ramp a cell
  // wide, and close up that was a row of spikes round each state.
#ifdef COLUMNS
  float id = region;
  vRegion = region;
#else
  float id = uRegion >= 0.0 ? uRegion : floor(texture(uIds, luv(uv)).r * 255.0 + 0.5);
  if (uHole >= 0.0 && abs(id - uHole) < 0.5) y = 0.0;      // the socket the block came out of
  if (uRegion >= 0.0)
#endif
  {
    vec2 pr = texture(uPrismLut, vec2((id + 0.5) / 256.0, 0.5)).rg;
    y += uPrismKm * pr.r * step(0.5, pr.g);
  }
  // The relief runs at full height to the edge of the data. It used to settle into the
  // paper over the last 260 km, from when the plate was a rectangle lying on the page;
  // now the plate is a cut-out with walls or sits on a backdrop that keeps its own
  // height, and a strip of Tibet sinking to sea level along the plate's north edge
  // read as a trench dug round the model.
  vec3 p = vec3((uv.x - 0.5) * uSizeKm.x, y + uLift, (uv.y - 0.5) * uSizeKm.y);
  vUv = uv;
  vPos = p;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}
