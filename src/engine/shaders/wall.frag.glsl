// Clean-cut, paler clay sides (PLAN.md section 3).
uniform vec3 uWall;
#ifdef COLUMNS
uniform float uDim;          // a state is open and the others step back, as in terrain.frag.glsl
#endif
in float vLit;
in float vT;
out vec4 outColor;
void main() {
  vec3 col = uWall * vLit * (0.86 + 0.14 * vT);
#ifdef COLUMNS
  col = mix(col, mix(vec3(dot(col, vec3(0.3, 0.59, 0.11))), col, 0.45) * 0.82, uDim);
#endif
  outColor = linearToOutputTexel(vec4(col, 1.0));
}
