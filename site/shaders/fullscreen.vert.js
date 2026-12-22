// Fullscreen triangle from gl_VertexID, so no vertex buffer is needed.
export default `#version 300 es
uniform vec4 u_view; // visible part of the image: x, y, width, height in 0..1
out vec2 v_uv;
void main() {
  vec2 pos = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)) * 2.0 - 1.0;
  // Texture row 0 is the top of the image, so flip Y.
  v_uv = u_view.xy + vec2((pos.x + 1.0) * 0.5, 1.0 - (pos.y + 1.0) * 0.5) * u_view.zw;
  gl_Position = vec4(pos, 0.0, 1.0);
}
`;
