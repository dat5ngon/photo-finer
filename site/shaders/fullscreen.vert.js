// Fullscreen triangle from gl_VertexID, so no vertex buffer is needed.
export default `#version 300 es
uniform mat3 u_map; // from the drawn area to the image, both 0..1 from the top left
out vec2 v_uv;
void main() {
  vec2 pos = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)) * 2.0 - 1.0;
  // Texture row 0 is the top of the image, so flip Y.
  v_uv = (u_map * vec3((pos.x + 1.0) * 0.5, 1.0 - (pos.y + 1.0) * 0.5, 1.0)).xy;
  gl_Position = vec4(pos, 0.0, 1.0);
}
`;
