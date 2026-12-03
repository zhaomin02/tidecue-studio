type Moc = { _release(): void };
type CoreParameters = {
  ids: string[]; values: Float32Array; minimumValues: Float32Array; maximumValues: Float32Array; defaultValues: Float32Array;
};
type Drawables = {
  count: number; renderOrders: Int32Array; textureIndices: Int32Array; opacities: Float32Array;
  constantFlags: Uint8Array; dynamicFlags: Uint8Array; masks: Int32Array[]; maskCounts: Int32Array;
  vertexPositions: Float32Array[]; vertexUvs: Float32Array[]; indices: Uint16Array[];
  resetDynamicFlags(): void;
};
type CubismModel = { parameters: CoreParameters; drawables: Drawables; update(): void; release(): void };
type Cubism = {
  Version: { csmGetVersion(): number };
  Moc: { fromArrayBuffer(buffer: ArrayBuffer): Moc | null };
  Model: { fromMoc(moc: Moc): CubismModel | null };
};
type WorkerInput =
  | { type: 'start'; canvas: OffscreenCanvas; payload: ArrayBuffer; width: number; height: number; mouth: number }
  | { type: 'resize'; width: number; height: number }
  | { type: 'mouth'; value: number };
type WorkerOutput = { type: 'ready' } | { type: 'error'; message: string };
type ModelHeader = { moc_length: number; texture_lengths: number[]; lipsync: string[]; blink: string[] };
type Bounds = { centerX: number; centerY: number; width: number; height: number };

const workerScope = globalThis as unknown as {
  Live2DCubismCore?: Cubism;
  importScripts(url: string): void;
  postMessage(message: WorkerOutput): void;
  onmessage: ((event: MessageEvent<WorkerInput>) => void) | null;
};

function unpack(data: ArrayBuffer) {
  const view = new DataView(data);
  let cursor = 0;
  function length() { const size = view.getUint32(cursor, true); cursor += 4; return size; }
  function chunk(size: number) {
    if (!Number.isSafeInteger(size) || size < 1 || cursor + size > data.byteLength) throw new Error('本机角色资源不完整。');
    const bytes = new Uint8Array(data, cursor, size);
    cursor += size;
    return bytes;
  }
  const core = chunk(length());
  const header: ModelHeader = JSON.parse(new TextDecoder().decode(chunk(length())));
  const moc = chunk(header.moc_length);
  if (header.texture_lengths.length < 1 || header.texture_lengths.length > 16) throw new Error('角色贴图索引无效。');
  const textures = header.texture_lengths.map(chunk);
  if (cursor !== data.byteLength) throw new Error('本机角色资源不完整。');
  return { core, header, moc, textures };
}

async function loadCubism(bytes: Uint8Array<ArrayBuffer>): Promise<Cubism> {
  const source = URL.createObjectURL(new Blob([bytes], { type: 'text/javascript' }));
  try { workerScope.importScripts(source); }
  finally { URL.revokeObjectURL(source); }
  const core = workerScope.Live2DCubismCore;
  if (core) for (let attempt = 0; attempt < 100; attempt += 1) {
    try { if (core.Version.csmGetVersion()) return core; }
    catch { await new Promise(resolve => setTimeout(resolve, 20)); }
  }
  throw new Error('Cubism Core 未能启动。');
}

const vertexSource = `
attribute vec2 a_position;
attribute vec2 a_uv;
uniform vec2 u_center;
uniform vec2 u_scale;
varying vec2 v_uv;
void main() {
  gl_Position = vec4((a_position - u_center) * u_scale, 0.0, 1.0);
  v_uv = vec2(a_uv.x, 1.0 - a_uv.y);
}`;

const fragmentSource = `
precision mediump float;
uniform sampler2D u_texture;
uniform sampler2D u_mask;
uniform vec2 u_resolution;
uniform float u_opacity;
uniform int u_clip;
varying vec2 v_uv;
void main() {
  vec4 color = texture2D(u_texture, v_uv) * u_opacity;
  if (u_clip != 0) {
    float coverage = texture2D(u_mask, gl_FragCoord.xy / u_resolution).a;
    color *= u_clip == 2 ? 1.0 - coverage : coverage;
  }
  gl_FragColor = color;
}`;

function compile(gl: WebGLRenderingContext, type: number, source: string) {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('无法创建本机角色着色器。');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error('显示设备不支持角色着色器。');
  return shader;
}

function modelBounds(drawables: Drawables): Bounds {
  let left = Infinity;
  let right = -Infinity;
  let bottom = Infinity;
  let top = -Infinity;
  drawables.vertexPositions.forEach((positions, index) => {
    if (!(drawables.dynamicFlags[index] & 1) || drawables.opacities[index] <= 0.01) return;
    for (let component = 0; component < positions.length; component += 2) {
      left = Math.min(left, positions[component]);
      right = Math.max(right, positions[component]);
      bottom = Math.min(bottom, positions[component + 1]);
      top = Math.max(top, positions[component + 1]);
    }
  });
  const width = right - left;
  const height = top - bottom;
  if (!(Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0)) throw new Error('角色没有可显示的网格。');
  return { centerX: (left + right) / 2, centerY: (bottom + top) / 2, width, height };
}

class MeshRenderer {
  private readonly program: WebGLProgram;
  private readonly position: WebGLBuffer;
  private readonly uv: WebGLBuffer;
  private readonly elements: WebGLBuffer;
  private readonly maskTexture: WebGLTexture;
  private readonly maskBuffer: WebGLFramebuffer;
  private readonly uniforms: Record<string, WebGLUniformLocation | null>;
  private readonly positions: number;
  private readonly uvs: number;
  private readonly textures: WebGLTexture[] = [];
  private maskWidth = 0;
  private maskHeight = 0;

  constructor(private readonly gl: WebGLRenderingContext) {
    const program = gl.createProgram();
    const [position, uv, elements] = [gl.createBuffer(), gl.createBuffer(), gl.createBuffer()];
    const [maskTexture, maskBuffer] = [gl.createTexture(), gl.createFramebuffer()];
    if (!program || !position || !uv || !elements || !maskTexture || !maskBuffer) throw new Error('无法初始化角色画布。');
    const vertex = compile(gl, gl.VERTEX_SHADER, vertexSource);
    const fragment = compile(gl, gl.FRAGMENT_SHADER, fragmentSource);
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('无法绘制角色。');
    this.program = program;
    this.position = position;
    this.uv = uv;
    this.elements = elements;
    this.maskTexture = maskTexture;
    this.maskBuffer = maskBuffer;
    this.positions = gl.getAttribLocation(program, 'a_position');
    this.uvs = gl.getAttribLocation(program, 'a_uv');
    this.uniforms = Object.fromEntries(['center', 'scale', 'resolution', 'texture', 'mask', 'opacity', 'clip']
      .map(name => [name, gl.getUniformLocation(program, `u_${name}`)]));
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0);
  }

  async addTexture(bytes: Uint8Array<ArrayBuffer>) {
    const gl = this.gl;
    const png = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = png.getUint32(16);
    const height = png.getUint32(20);
    if (width < 1 || height < 1 || width > 8192 || height > 8192) throw new Error('角色贴图尺寸无效。');
    const limit = Math.min(4096, gl.getParameter(gl.MAX_TEXTURE_SIZE) as number);
    const ratio = Math.min(1, limit / Math.max(width, height));
    const options: ImageBitmapOptions = { premultiplyAlpha: 'premultiply' };
    if (ratio < 1) Object.assign(options, { resizeWidth: Math.max(1, Math.round(width * ratio)), resizeHeight: Math.max(1, Math.round(height * ratio)), resizeQuality: 'high' });
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }), options);
    try {
      const texture = gl.createTexture();
      if (!texture || image.width > limit || image.height > limit) throw new Error('当前显示设备不支持这张角色贴图的尺寸。');
      gl.activeTexture(gl.TEXTURE0);
      this.bindTexture(texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      this.textures.push(texture);
    } finally { image.close(); }
  }

  private bindTexture(texture: WebGLTexture) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  private makeMask(width: number, height: number) {
    const gl = this.gl;
    const divisor = Math.max(1, width / 1024, height / 1024);
    const maskWidth = Math.max(1, Math.round(width / divisor));
    const maskHeight = Math.max(1, Math.round(height / divisor));
    if (this.maskWidth === maskWidth && this.maskHeight === maskHeight) return;
    this.maskWidth = maskWidth;
    this.maskHeight = maskHeight;
    gl.activeTexture(gl.TEXTURE1);
    this.bindTexture(this.maskTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, maskWidth, maskHeight, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.maskBuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.maskTexture, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('无法创建角色遮罩。');
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  private mesh(drawables: Drawables, index: number, clip: number, masking = false) {
    const gl = this.gl;
    const texture = this.textures[drawables.textureIndices[index]];
    const vertices = drawables.vertexPositions[index];
    const uvs = drawables.vertexUvs[index];
    const elements = drawables.indices[index];
    if (!texture || !vertices?.length || !uvs?.length || !elements?.length || drawables.opacities[index] <= 0) return;
    const flags = masking ? 0 : drawables.constantFlags[index];
    if (flags & 1) gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE);
    else if (flags & 2) gl.blendFuncSeparate(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
    else gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.uniform1i(this.uniforms.clip, clip);
    gl.uniform1f(this.uniforms.opacity, drawables.opacities[index]);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.position);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STREAM_DRAW);
    gl.vertexAttribPointer(this.positions, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.uv);
    gl.bufferData(gl.ARRAY_BUFFER, uvs, gl.STREAM_DRAW);
    gl.vertexAttribPointer(this.uvs, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.elements);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, elements, gl.STREAM_DRAW);
    gl.drawElements(gl.TRIANGLES, elements.length, gl.UNSIGNED_SHORT, 0);
  }

  draw(drawables: Drawables, order: number[], bounds: Bounds) {
    const gl = this.gl;
    const width = gl.drawingBufferWidth;
    const height = gl.drawingBufferHeight;
    const scale = 1.84 * Math.min(width / bounds.width, height / bounds.height);
    gl.useProgram(this.program);
    gl.enableVertexAttribArray(this.positions);
    gl.enableVertexAttribArray(this.uvs);
    gl.uniform2f(this.uniforms.center, bounds.centerX, bounds.centerY);
    gl.uniform2f(this.uniforms.scale, scale / width, scale / height);
    gl.uniform2f(this.uniforms.resolution, width, height);
    gl.uniform1i(this.uniforms.texture, 0);
    gl.uniform1i(this.uniforms.mask, 1);
    gl.viewport(0, 0, width, height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    order.sort((first, second) => drawables.renderOrders[first] - drawables.renderOrders[second]);
    let lastMask = '';
    for (const index of order) {
      if (!(drawables.dynamicFlags[index] & 1) || drawables.opacities[index] <= 0) continue;
      if (!drawables.maskCounts[index]) {
        this.mesh(drawables, index, 0);
        continue;
      }
      const masks = drawables.masks[index];
      const maskKey = masks.join(',');
      if (maskKey !== lastMask) {
        this.makeMask(width, height);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.maskBuffer);
        gl.viewport(0, 0, this.maskWidth, this.maskHeight);
        gl.clear(gl.COLOR_BUFFER_BIT);
        for (const mask of masks) this.mesh(drawables, mask, 0, true);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, width, height);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, this.maskTexture);
        lastMask = maskKey;
      }
      this.mesh(drawables, index, drawables.constantFlags[index] & 8 ? 2 : 1);
    }
    drawables.resetDynamicFlags();
    if (gl.isContextLost()) throw new Error('角色画布已失去显示设备。');
  }
}

let targetMouth = 0;
let width = 1;
let height = 1;
let timer: ReturnType<typeof setInterval> | undefined;

function fail(error: unknown) {
  clearInterval(timer);
  const message = error instanceof Error && /^[\u3400-\u9fff]/.test(error.message) ? error.message : '无法读取或绘制此 Live2D 角色。';
  workerScope.postMessage({ type: 'error', message });
}

function findParameters(parameters: CoreParameters, group: string[], fallback: string[]) {
  const index = (ids: string[]) => [...new Set(ids.map(id => parameters.ids.indexOf(id)).filter(value => value >= 0))];
  const configured = index(group);
  return configured.length ? configured : index(fallback);
}

async function start(canvas: OffscreenCanvas, payload: ArrayBuffer) {
  const data = unpack(payload);
  const core = await loadCubism(data.core);
  const moc = core.Moc.fromArrayBuffer(data.moc.slice().buffer);
  if (!moc) throw new Error('模型版本不受此 Cubism Core 支持，或模型文件已损坏。');
  const loaded = core.Model.fromMoc(moc);
  if (!loaded) { moc._release(); throw new Error('Cubism Core 无法初始化此模型。'); }
  const model = loaded;
  const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: true });
  if (!gl) throw new Error('当前浏览器无法创建 WebGL 角色画布。');
  const renderer = new MeshRenderer(gl);
  for (const texture of data.textures) await renderer.addTexture(texture);
  model.update();
  const bounds = modelBounds(model.drawables);
  const { parameters, drawables } = model;
  const order = Array.from({ length: drawables.count }, (_, index) => index);
  if (order.length > 2000) throw new Error('本机角色网格数量过多。');
  const mouths = findParameters(parameters, data.header.lipsync, ['ParamMouthOpenY', 'PARAM_MOUTH_OPEN_Y']);
  const eyes = findParameters(parameters, data.header.blink, ['ParamEyeLOpen', 'ParamEyeROpen', 'PARAM_EYE_L_OPEN', 'PARAM_EYE_R_OPEN']);
  const breath = parameters.ids.indexOf('ParamBreath');
  let smoothMouth = targetMouth;
  const started = performance.now();
  function frame() {
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const elapsed = (performance.now() - started) / 1000;
    const blink = Math.max(0, 1 - Math.abs(elapsed % 4.7 - 3.4) / 0.12);
    smoothMouth += (targetMouth - smoothMouth) * 0.48;
    for (const index of mouths) parameters.values[index] = parameters.defaultValues[index] +
      (parameters.maximumValues[index] - parameters.defaultValues[index]) * smoothMouth;
    for (const index of eyes) parameters.values[index] = parameters.defaultValues[index] +
      (parameters.minimumValues[index] - parameters.defaultValues[index]) * blink;
    if (breath >= 0) parameters.values[breath] = parameters.defaultValues[breath] +
      (parameters.maximumValues[breath] - parameters.defaultValues[breath]) * (1 - Math.cos(elapsed * 1.6)) * 0.22;
    model.update();
    renderer.draw(drawables, order, bounds);
  }
  frame();
  if (gl.getError() !== gl.NO_ERROR) throw new Error('显示设备无法绘制本机角色。');
  workerScope.postMessage({ type: 'ready' });
  timer = setInterval(() => { try { frame(); } catch (error) { fail(error); } }, 40);
}

workerScope.onmessage = ({ data }) => {
  if (data.type === 'start' || data.type === 'resize') {
    width = Math.max(1, Math.min(2048, data.width));
    height = Math.max(1, Math.min(2048, data.height));
  }
  if (data.type === 'mouth' || data.type === 'start') {
    const value = data.type === 'mouth' ? data.value : data.mouth;
    targetMouth = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
  }
  if (data.type === 'start') void start(data.canvas, data.payload).catch(fail);
};
