import vertexSource from '../shaders/fullscreen.vert.js';
import fragmentSource from '../shaders/adjust.frag.js';
import { drawCaption } from '../lib/caption.js';
import { planEdit } from '../lib/crop.js';
import { placeInFrame } from '../lib/frame.js';

export const DEFAULT_PARAMS = Object.freeze({
  exposure: 0,
  contrast: 0,
  saturation: 0,
  sharpen: 0,
  denoise: 0,
});

const SAME_PLACE = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const UNIFORMS = ['u_map', 'u_image', 'u_texel', 'u_exposure', 'u_contrast', 'u_saturation', 'u_sharpen', 'u_denoise', 'u_bypass'];

/** WebGL2 adjustment pipeline that draws one image into one canvas. */
export class Renderer {
  /**
   * @param {HTMLCanvasElement | OffscreenCanvas} canvas
   * @param {{ preserveDrawingBuffer?: boolean }} [options] set preserveDrawingBuffer when the canvas is read back with toBlob
   */
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.options = options;
    this.source = null;
    /** The image's own size; a closed source no longer tells. */
    this.size = null;
    this.edit = null;
    /** The picture after crop, turn and straighten, see planEdit. */
    this.plan = null;
    this.view = null;
    this.frame = null;
    /** The photo's place on the canvas, see placeInFrame. */
    this.place = null;
    this.#init();
  }

  get maxTextureSize() {
    return this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE);
  }

  /** Re-creates GL objects after a lost context is restored, then re-uploads the last image. */
  restore() {
    this.#init();
    if (!this.source) return;
    const { view } = this;
    this.setImage(this.source);
    if (view) this.setView(view);
  }

  /**
   * @param {ImageBitmap | HTMLCanvasElement} source kept for context restore; the caller owns it
   * @param {{ closeSource?: boolean }} [options] closeSource frees the ImageBitmap once the GPU has it, before the canvas grows
   */
  setImage(source, { closeSource = false } = {}) {
    const { gl } = this;
    this.source = source;
    this.size = { width: source.width, height: source.height };
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
    if (closeSource) source.close();
    this.setEdit(this.edit);
  }

  /** Crops, turns and straightens. Shows the whole result. @param {import('../lib/crop.js').Edit | null} edit */
  setEdit(edit) {
    this.edit = edit;
    if (!this.size) return;
    this.plan = planEdit(this.size.width, this.size.height, edit);
    this.setView({ x: 0, y: 0, w: this.plan.width, h: this.plan.height });
  }

  /** Shows only this part of the cropped picture, in its pixels, one per canvas pixel. */
  setView(view) {
    this.view = view;
    this.place = placeInFrame(view.w, view.h, this.frame);
    this.#uploadCaption();
    const { width, height } = this.place;
    if (this.canvas.width !== width) this.canvas.width = width;
    if (this.canvas.height !== height) this.canvas.height = height;
  }

  /** @param {import('../lib/frame.js').Frame | null} frame drawn around the current view */
  setFrame(frame) {
    this.frame = frame;
    if (this.source) this.setView(this.view);
  }

  /** @param {typeof DEFAULT_PARAMS} params @param {boolean} [bypass] draw the untouched image */
  render(params, bypass = false) {
    const { gl, loc, source, size, plan, view, place } = this;
    if (!source || gl.isContextLost()) return;
    if (place.color) {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(place.color.slice(i, i + 2), 16) / 255);
      gl.clearColor(r, g, b, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    // GL counts rows from the bottom.
    gl.viewport(place.x, place.height - place.y - view.h, view.w, view.h);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.uniform1i(loc.u_image, 0);
    const [ux, uy, , vx, vy, , ox, oy] = plan.map;
    const [x, y, w, h] = [view.x / plan.width, view.y / plan.height, view.w / plan.width, view.h / plan.height];
    gl.uniformMatrix3fv(loc.u_map, false, [ux * w, uy * w, 0, vx * h, vy * h, 0, ox + ux * x + vx * y, oy + uy * x + vy * y, 1]);
    gl.uniform2f(loc.u_texel, 1 / size.width, 1 / size.height);
    gl.uniform1f(loc.u_exposure, params.exposure);
    gl.uniform1f(loc.u_contrast, params.contrast);
    gl.uniform1f(loc.u_saturation, params.saturation);
    gl.uniform1f(loc.u_sharpen, params.sharpen);
    gl.uniform1f(loc.u_denoise, params.denoise);
    gl.uniform1i(loc.u_bypass, bypass ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (!place.lines.length) return;
    gl.viewport(0, 0, place.width, place.band);
    gl.bindTexture(gl.TEXTURE_2D, this.captionTexture);
    gl.uniformMatrix3fv(loc.u_map, false, SAME_PLACE);
    gl.uniform1i(loc.u_bypass, 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  #uploadCaption() {
    const { gl, place } = this;
    if (!place.lines.length) return;
    const canvas = typeof document === 'undefined' ? new OffscreenCanvas(1, 1) : document.createElement('canvas');
    canvas.width = place.width;
    canvas.height = place.band;
    drawCaption(canvas.getContext('2d'), place, 0);
    gl.bindTexture(gl.TEXTURE_2D, this.captionTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    canvas.width = 1;
    canvas.height = 1;
  }

  /** Frees the image on the GPU and keeps what is drawn. */
  dropImage() {
    this.gl.deleteTexture(this.texture);
    this.source = null;
  }

  /** Frees GPU memory; the canvas can be dropped afterwards. */
  dispose() {
    const { gl } = this;
    gl.deleteTexture(this.texture);
    gl.deleteTexture(this.captionTexture);
    gl.deleteProgram(this.program);
    gl.deleteVertexArray(this.vao);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    this.source = null;
  }

  #init() {
    const gl = this.canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: Boolean(this.options.preserveDrawingBuffer),
    });
    if (!gl) throw new Error('WebGL2 is not available in this browser.');
    this.gl = gl;

    this.program = linkProgram(gl, vertexSource, fragmentSource);
    this.loc = Object.fromEntries(UNIFORMS.map((name) => [name, gl.getUniformLocation(this.program, name)]));
    this.vao = gl.createVertexArray();

    this.captionTexture = createTexture(gl);
    this.texture = createTexture(gl);
  }
}

function createTexture(gl) {
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return texture;
}

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`Shader compile failed: ${log}`);
  }
  return shader;
}

function linkProgram(gl, vs, fs) {
  const program = gl.createProgram();
  const vertex = compileShader(gl, gl.VERTEX_SHADER, vs);
  const fragment = compileShader(gl, gl.FRAGMENT_SHADER, fs);
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
    throw new Error(`Program link failed: ${gl.getProgramInfoLog(program)}`);
  }
  return program;
}
