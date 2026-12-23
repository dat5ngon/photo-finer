// Runs our AI model (SRVGGNetCompact, see training/model.py) on the GPU without ONNX Runtime, whose WebGPU
// build makes Safari run out of memory. The model is only 3x3 convolutions with PReLU, a pixel shuffle and
// a skip connection. Weights come from the same ONNX files. The app uses it on iPhone and iPad.

// ---- Reading the ONNX file ----

/** Yields the fields of one protobuf message as { field, value }; value is a number or a Uint8Array. */
function* fields(bytes) {
  let at = 0;
  const varint = () => {
    let value = 0;
    let scale = 1;
    let byte;
    do {
      if (at >= bytes.length) throw new Error('the model file is cut short');
      byte = bytes[at++];
      value += (byte & 127) * scale;
      scale *= 128;
    } while (byte & 128);
    return value;
  };
  while (at < bytes.length) {
    const tag = varint();
    const kind = tag & 7;
    let value;
    if (kind === 0) {
      value = varint();
    } else {
      const length = kind === 2 ? varint() : kind === 5 ? 4 : kind === 1 ? 8 : NaN;
      if (!(at + length <= bytes.length)) throw new Error('the model file cannot be read');
      value = bytes.subarray(at, at + length);
      at += length;
    }
    yield { field: Math.floor(tag / 8), value };
  }
}

const text = (bytes) => new TextDecoder().decode(bytes);
const FLOAT32 = 1;
const FLOAT16 = 10;

function readTensor(bytes) {
  const tensor = { name: '', type: 0, size: 1, raw: null };
  for (const { field, value } of fields(bytes)) {
    if (field === 2) tensor.type = value;
    else if (field === 8) tensor.name = text(value);
    else if (field === 9) tensor.raw = value;
  }
  return tensor;
}

/** The model's layers in order: { weight, bias, slope }, each as raw numbers of the file's own type. */
export function readLayers(bytes) {
  const tensors = new Map();
  const nodes = [];
  for (const { field, value } of fields(bytes)) {
    if (field !== 7) continue; // the graph
    for (const part of fields(value)) {
      if (part.field === 5) {
        const tensor = readTensor(part.value);
        tensors.set(tensor.name, tensor);
      } else if (part.field === 1) {
        const node = { type: '', inputs: [] };
        for (const { field: f, value: v } of fields(part.value)) {
          if (f === 1) node.inputs.push(text(v));
          else if (f === 4) node.type = text(v);
        }
        nodes.push(node);
      }
    }
  }
  const type = tensors.get('body.0.weight')?.type;
  if (type !== FLOAT16 && type !== FLOAT32) throw new Error('the model has an unexpected number format');
  const Numbers = type === FLOAT16 ? Uint16Array : Float32Array; // f16 values are only copied, never computed with
  const numbers = (name) => {
    const { raw } = tensors.get(name);
    return new Numbers(raw.slice().buffer);
  };
  const layers = [];
  for (const { type: op, inputs } of nodes) {
    if (op === 'Conv') layers.push({ weight: numbers(inputs[1]), bias: numbers(inputs[2]), slope: null });
    else if (op === 'PRelu') layers.at(-1).slope = numbers(inputs[1]);
  }
  const wrong = layers.some(({ weight, bias, slope }, i) => {
    const last = i === layers.length - 1;
    const outs = last ? 48 : 64;
    return weight.length !== outs * (i ? 64 : 3) * 9 || bias.length !== outs || (last ? slope !== null : slope?.length !== 64);
  });
  if (layers.length < 2 || wrong) throw new Error('the model has an unexpected layout');
  return { layers, f16: type === FLOAT16 };
}

/** Reorders one convolution to [kernel position][input group][output group], as 4x4 matrices of columns. */
function packWeights(weight, ins, outs) {
  const inGroups = Math.ceil(ins / 4);
  const outGroups = outs / 4;
  const packed = new weight.constructor(9 * inGroups * outGroups * 16);
  for (let o = 0; o < outs; o++) {
    for (let i = 0; i < ins; i++) {
      for (let k = 0; k < 9; k++) {
        const matrix = (k * inGroups + (i >> 2)) * outGroups + (o >> 2);
        packed[matrix * 16 + (i & 3) * 4 + (o & 3)] = weight[(o * ins + i) * 9 + k];
      }
    }
  }
  return packed;
}

// ---- Shaders ----

const range = (n) => [...Array(n).keys()];

function shader({ f16, inGroups, outGroups, first, last }) {
  const read = first
    ? 'vec4<T>(vec4<f32>(photo[q], photo[S * S + q], photo[2u * S * S + q], 0.0))'
    : `src[q * ${inGroups}u + i]`;
  return `
${f16 ? 'enable f16;' : ''}
alias T = ${f16 ? 'f16' : 'f32'};
override S: u32;
@group(0) @binding(0) var<storage, read> weights: array<mat4x4<T>>;
@group(0) @binding(1) var<storage, read> extra: array<vec4<T>>; // biases, then PReLU slopes
${first || last ? '@group(0) @binding(2) var<storage, read> photo: array<f32>;' : ''}
${first ? '' : '@group(0) @binding(3) var<storage, read> src: array<vec4<T>>;'}
@group(0) @binding(4) var<storage, read_write> dst: array<${last ? 'f32' : 'vec4<T>'}>;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= S || id.y >= S) { return; }
  let p = id.y * S + id.x;
  ${range(outGroups).map((o) => `var a${o} = extra[${o}];`).join(' ')}
  for (var k = 0u; k < 9u; k++) {
    // Outside the tile counts as zero; unsigned wrap-around makes -1 fail the same test.
    let x = id.x + k % 3u - 1u;
    let y = id.y + k / 3u - 1u;
    if (x >= S || y >= S) { continue; }
    let q = y * S + x;
    for (var i = 0u; i < ${inGroups}u; i++) {
      let v = ${read};
      let m = (k * ${inGroups}u + i) * ${outGroups}u;
      ${range(outGroups).map((o) => `a${o} += weights[m + ${o}u] * v;`).join('\n      ')}
    }
  }
  ${last
    ? `let out = array<vec4<T>, ${outGroups}>(${range(outGroups).map((o) => `a${o}`).join(', ')});
  let W = S * 4u;
  for (var c = 0u; c < 3u; c++) {
    let base = photo[c * S * S + p];
    for (var j = 0u; j < 16u; j++) {
      dst[(c * W + id.y * 4u + j / 4u) * W + id.x * 4u + j % 4u] = base + f32(out[c * 4u + j / 4u][j % 4u]);
    }
  }`
    : range(outGroups).map((o) => `dst[p * ${outGroups}u + ${o}u] = select(a${o} * extra[${outGroups + o}], a${o}, a${o} >= vec4<T>());`).join('\n  ')}
}`;
}

// ---- Running ----

/** Layers per submission: iOS stops GPU work that runs too long in one go. */
const LAYERS_PER_SUBMIT = 8;

export class GpuModel {
  #device;
  #layers;
  #f16;
  #weightBuffers = [];
  #tile = null; // { size, pipelines, groups, photo, output, readback, buffers }

  /** @param {Uint8Array} bytes an ONNX file; f16 files need a device with shader-f16 */
  constructor(device, bytes) {
    const { layers, f16 } = readLayers(bytes);
    if (f16 && !device.features.has('shader-f16')) throw new Error('this GPU needs the fp32 model file');
    this.#device = device;
    this.#f16 = f16;
    this.#layers = layers.map(({ weight, bias, slope }, i) => {
      const extra = new bias.constructor(bias.length + (slope?.length ?? 0));
      extra.set(bias);
      if (slope) extra.set(slope, bias.length);
      return { weights: this.#upload(packWeights(weight, i ? 64 : 3, bias.length)), extra: this.#upload(extra), first: i === 0, last: !slope };
    });
  }

  #upload(data) {
    const buffer = this.#device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.#device.queue.writeBuffer(buffer, 0, data);
    this.#weightBuffers.push(buffer);
    return buffer;
  }

  /** Rejects on GPU errors, which otherwise only reach the console and leave black tiles. */
  async #checked(work) {
    const device = this.#device;
    const kinds = ['validation', 'out-of-memory'];
    for (const kind of kinds) device.pushErrorScope(kind);
    const [outcome] = await Promise.allSettled([work()]);
    const errors = await Promise.all(kinds.map(() => device.popErrorScope().catch(() => null)));
    const error = errors.find(Boolean);
    if (error) throw new Error(error.message || 'out of GPU memory');
    if (outcome.status === 'rejected') throw outcome.reason;
    return outcome.value;
  }

  /** Compiles for square tiles of this many pixels, padding included. */
  async prepare(size) {
    if (this.#tile?.size !== size) await this.#checked(() => this.#prepare(size));
  }

  async #prepare(size) {
    this.#dropTile();
    const device = this.#device;
    const buffers = [];
    const make = (bytes, usage) => {
      const buffer = device.createBuffer({ size: bytes, usage });
      buffers.push(buffer);
      return buffer;
    };
    const { STORAGE, COPY_DST, COPY_SRC, MAP_READ } = GPUBufferUsage;
    const photo = make(3 * size * size * 4, STORAGE | COPY_DST);
    const features = [0, 1].map(() => make(size * size * 64 * (this.#f16 ? 2 : 4), STORAGE));
    const outBytes = 3 * size * size * 16 * 4;
    const output = make(outBytes, STORAGE | COPY_SRC);
    const readback = make(outBytes, COPY_DST | MAP_READ);

    const compile = (options) =>
      device.createComputePipelineAsync({
        layout: 'auto',
        compute: { module: device.createShaderModule({ code: shader({ f16: this.#f16, ...options }) }), constants: { S: size } },
      });
    const [first, middle, last] = await Promise.all([
      compile({ inGroups: 1, outGroups: 16, first: true }),
      compile({ inGroups: 16, outGroups: 16 }),
      compile({ inGroups: 16, outGroups: 12, last: true }),
    ]);
    const steps = this.#layers.map((layer, i) => {
      const pipeline = layer.first ? first : layer.last ? last : middle;
      const entries = [
        [0, layer.weights],
        [1, layer.extra],
        ...(layer.first || layer.last ? [[2, photo]] : []),
        ...(layer.first ? [] : [[3, features[(i + 1) % 2]]]),
        [4, layer.last ? output : features[i % 2]],
      ];
      const group = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: entries.map(([binding, buffer]) => ({ binding, resource: { buffer } })),
      });
      return { pipeline, group };
    });
    this.#tile = { size, steps, photo, output, readback, buffers };
  }

  /** @param {Float32Array} input planar RGB, 0..1, of the prepared size. Resolves with planar RGB four times as wide. */
  run(input) {
    return this.#checked(() => this.#run(input));
  }

  async #run(input) {
    const device = this.#device;
    const { size, steps, photo, output, readback } = this.#tile;
    device.queue.writeBuffer(photo, 0, input);
    const groups = Math.ceil(size / 8);
    for (let from = 0; from < steps.length; from += LAYERS_PER_SUBMIT) {
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      for (const { pipeline, group } of steps.slice(from, from + LAYERS_PER_SUBMIT)) {
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, group);
        pass.dispatchWorkgroups(groups, groups);
      }
      pass.end();
      if (from + LAYERS_PER_SUBMIT >= steps.length) encoder.copyBufferToBuffer(output, 0, readback, 0, output.size);
      device.queue.submit([encoder.finish()]);
    }
    await readback.mapAsync(GPUMapMode.READ);
    const result = new Float32Array(readback.getMappedRange()).slice();
    readback.unmap();
    return result;
  }

  #dropTile() {
    for (const buffer of this.#tile?.buffers ?? []) buffer.destroy();
    this.#tile = null;
  }

  destroy() {
    this.#dropTile();
    for (const buffer of this.#weightBuffers) buffer.destroy();
    this.#weightBuffers = [];
  }
}
