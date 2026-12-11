'use strict'
const nodeCrypto = require('node:crypto')

let idlUtils = null
try { idlUtils = require('jsdom/lib/generated/idl/utils') } catch (e) { try { idlUtils = require('../node_modules/jsdom/lib/generated/idl/utils') } catch (e2) { idlUtils = null } }

const nativeSources = new WeakMap()
const patchedRealms = new WeakSet()

function patchToStringRealm(globalObject) {
  if (patchedRealms.has(globalObject)) return
  try {
    const Fn = globalObject.Function
    if (!Fn) return
    const orig = Fn.prototype.toString
    const patched = function toString() {
      const s = nativeSources.get(this)
      if (s !== undefined) return s
      return orig.call(this)
    }
    nativeSources.set(patched, 'function toString() {\n    [native code]\n}')
    Fn.prototype.toString = patched
    patchedRealms.add(globalObject)
  } catch (e) {}
}

function nativize(fn, name) {
  const n = name || fn.name || ''
  try { Object.defineProperty(fn, 'name', { value: n, configurable: true }) } catch (e) {}
  nativeSources.set(fn, `function ${n}() {\n    [native code]\n}`)
  return fn
}

let hostToStringPatched = false
function patchHostToString() {
  if (hostToStringPatched) return
  hostToStringPatched = true
  try {
    const orig = Function.prototype.toString
    const patched = function toString() {
      const s = nativeSources.get(this)
      if (s !== undefined) return s
      return orig.call(this)
    }
    nativeSources.set(patched, 'function toString() {\n    [native code]\n}')
    Function.prototype.toString = patched
  } catch (e) {}
}
patchHostToString()

function def(win, name, value) {
  try { Object.defineProperty(win, name, { value, writable: true, configurable: true }) } catch (e) {}
}

function defGetter(obj, prop, fn, name) {
  try { Object.defineProperty(obj, prop, { get: nativize(fn, name || ('get ' + prop)), configurable: true }) } catch (e) {}
}

function originOf(url) {
  try { return new URL(url).origin } catch (e) { return 'null' }
}

const PLUGIN_DEFS = [
  ['PDF Viewer', 'internal-pdf-viewer'],
  ['Chrome PDF Viewer', 'internal-pdf-viewer'],
  ['Chromium PDF Viewer', 'internal-pdf-viewer'],
  ['Microsoft Edge PDF Viewer', 'internal-pdf-viewer'],
  ['WebKit built-in PDF', 'internal-pdf-viewer'],
]

function buildPlugins() {
  const plugins = []
  const mimes = []
  const mkMime = (type, suffixes, description) => ({ type, suffixes, description, enabledPlugin: null })
  for (const [name, filename] of PLUGIN_DEFS) {
    const p = { name, filename, description: 'Portable Document Format', length: 2 }
    const m1 = mkMime('application/pdf', 'pdf', 'Portable Document Format')
    const m2 = mkMime('text/pdf', 'pdf', 'Portable Document Format')
    m1.enabledPlugin = p
    m2.enabledPlugin = p
    p[0] = m1
    p[1] = m2
    p.item = nativize(function item(i) { return this[i] || null }, 'item')
    p.namedItem = nativize(function namedItem(n) { return n === 'application/pdf' ? this[0] : (n === 'text/pdf' ? this[1] : null) }, 'namedItem')
    plugins.push(p)
  }
  mimes.push(plugins[0][0], plugins[0][1])
  const arr = plugins
  arr.item = nativize(function item(i) { return this[i] || null }, 'item')
  arr.namedItem = nativize(function namedItem(n) { return this.find((p) => p.name === n) || null }, 'namedItem')
  arr.refresh = nativize(function refresh() {}, 'refresh')
  const mt = mimes
  mt.item = nativize(function item(i) { return this[i] || null }, 'item')
  mt.namedItem = nativize(function namedItem(n) { return this.find((m) => m.type === n) || null }, 'namedItem')
  return { plugins: arr, mimeTypes: mt }
}

function buildPerformance(win, profile) {
  const perf = win.performance
  if (!perf || perf.__cfzPerfFull) return
  try {
    if (!win.PerformanceEntry || win.PerformanceEntry.__cfzStub) {
      class PerformanceEntry { } nativize(PerformanceEntry, 'PerformanceEntry')
      def(win, 'PerformanceEntry', PerformanceEntry)
      PerformanceEntry.__cfzStub = true
    }
    if (!win.PerformanceMark) {
      class PerformanceMark extends win.PerformanceEntry { } nativize(PerformanceMark, 'PerformanceMark')
      def(win, 'PerformanceMark', PerformanceMark)
    }
    if (!win.PerformanceMeasure) {
      class PerformanceMeasure extends win.PerformanceEntry { } nativize(PerformanceMeasure, 'PerformanceMeasure')
      def(win, 'PerformanceMeasure', PerformanceMeasure)
    }
  } catch (e) {}
  const MarkC = win.PerformanceMark || Object
  const MeasC = win.PerformanceMeasure || Object
  const entries = []
  const MAX_ENTRIES = 300
  const push = (e) => { entries.push(e); if (entries.length > MAX_ENTRIES) entries.shift() }
  const listeners = { resourcetimingbufferfull: [] }
  const observers = []
  const nowMs = () => { try { return perf.now() } catch (e) { return Date.now() } }
  const mkEntry = (name, entryType, startTime, duration, Ctor, extra) => {
    const e = new Ctor()
    Object.defineProperty(e, 'name', { value: String(name), writable: false, enumerable: true, configurable: true })
    Object.defineProperty(e, 'entryType', { value: entryType, writable: false, enumerable: true, configurable: true })
    Object.defineProperty(e, 'startTime', { value: startTime, writable: false, enumerable: true, configurable: true })
    Object.defineProperty(e, 'duration', { value: duration, writable: false, enumerable: true, configurable: true })
    e.toJSON = nativize(function toJSON() { return { name: e.name, entryType, startTime, duration } }, 'toJSON')
    if (extra) { for (const [k, v] of Object.entries(extra)) { try { Object.defineProperty(e, k, { value: v, writable: false, enumerable: true, configurable: true }) } catch (er) {} } }
    return e
  }
  const mark = nativize(function mark(name, options) {
    const st = (options && typeof options.start === 'number') ? options.start : nowMs()
    const detail = (options && options.detail !== undefined) ? options.detail : null
    const e = mkEntry(name, 'mark', st, 0, MarkC, { detail })
    push(e)
    notify('mark', e)
    return e
  }, 'mark')
  const measure = nativize(function measure(name, startOrOptions, endMarkOrStart) {
    let st = 0, en = nowMs()
    if (startOrOptions && typeof startOrOptions === 'object') {
      const o = startOrOptions
      if (typeof o.start === 'number') st = o.start
      else if (typeof o.start === 'string') { const m = findLast(mark, o.start); if (!m) throw new win.Error('Failed to execute measure: mark ' + o.start + ' not found'); st = m.startTime }
      if (typeof o.end === 'number') en = o.end
      else if (typeof o.end === 'string') { const m = findLast(mark, o.end); if (m) en = m.startTime }
      if (typeof o.duration === 'number' && typeof st === 'number') en = st + o.duration
    } else if (typeof startOrOptions === 'string') {
      const m = findLast(mark, startOrOptions)
      if (m) st = m.startTime
      if (typeof endMarkOrStart === 'number') en = endMarkOrStart
      else if (typeof endMarkOrStart === 'string') { const m2 = findLast(mark, endMarkOrStart); if (m2) en = m2.startTime }
    }
    const detail = (startOrOptions && typeof startOrOptions === 'object' && startOrOptions.detail !== undefined) ? startOrOptions.detail : null
    const e = mkEntry(name, 'measure', st, Math.max(0, en - st), MeasC, { detail })
    push(e)
    notify('measure', e)
    return e
  }, 'measure')
  function findLast(kind, name) { for (let i = entries.length - 1; i >= 0; i--) { const e = entries[i]; if (e.name === String(name) && (kind === mark ? e.entryType === 'mark' : e.entryType === 'measure')) return e } return null }
  const clearMarks = nativize(function clearMarks(name) { for (let i = entries.length - 1; i >= 0; i--) if (entries[i].entryType === 'mark' && (name === undefined || entries[i].name === String(name))) entries.splice(i, 1) }, 'clearMarks')
  const clearMeasures = nativize(function clearMeasures(name) { for (let i = entries.length - 1; i >= 0; i--) if (entries[i].entryType === 'measure' && (name === undefined || entries[i].name === String(name))) entries.splice(i, 1) }, 'clearMeasures')
  const getEntries = nativize(function getEntries() { return entries.slice() }, 'getEntries')
  const getEntriesByType = nativize(function getEntriesByType(type) { return entries.filter((e) => e.entryType === String(type)) }, 'getEntriesByType')
  const getEntriesByName = nativize(function getEntriesByName(name, type) { return entries.filter((e) => e.name === String(name) && (type === undefined || e.entryType === String(type))) }, 'getEntriesByName')
  const clearResourceTimings = nativize(function clearResourceTimings() { for (let i = entries.length - 1; i >= 0; i--) if (entries[i].entryType === 'resource') entries.splice(i, 1) }, 'clearResourceTimings')
  const setResourceTimingBufferSize = nativize(function setResourceTimingBufferSize(n) { }, 'setResourceTimingBufferSize')
  const perfToJSON = perf.toJSON || nativize(function toJSON() { return { timeOrigin: perf.timeOrigin, timing: undefined } }, 'toJSON')
  const eventCounts = new Map()
  const defPerf = (prop, value, getter) => { try { Object.defineProperty(perf, prop, getter ? { get: value, configurable: true } : { value, writable: true, configurable: true }) } catch (e) {} }
  try {
    const origNow = perf.now.bind(perf)
    defPerf('now', nativize(function now() { return Math.floor(origNow() / 0.1) * 0.1 }, 'now'))
  } catch (e) {}
  defPerf('mark', mark)
  defPerf('measure', measure)
  defPerf('clearMarks', clearMarks)
  defPerf('clearMeasures', clearMeasures)
  defPerf('getEntries', getEntries)
  defPerf('getEntriesByType', getEntriesByType)
  defPerf('getEntriesByName', getEntriesByName)
  defPerf('clearResourceTimings', clearResourceTimings)
  defPerf('setResourceTimingBufferSize', setResourceTimingBufferSize)
  defPerf('onresourcetimingbufferfull', null)
  defPerf('toJSON', perfToJSON)
  defPerf('eventCounts', () => eventCounts, true)
  defPerf('memory', () => ({ jsHeapSizeLimit: 4294705152, totalJSHeapSize: 35362816, usedJSHeapSize: 20873432 }), true)
  if (typeof perf.addEventListener !== 'function') perf.addEventListener = nativize(function addEventListener(t, f) { (listeners[t] = listeners[t] || []).push(f) }, 'addEventListener')
  if (typeof perf.removeEventListener !== 'function') perf.removeEventListener = nativize(function removeEventListener(t, f) { const a = listeners[t] || []; const i = a.indexOf(f); if (i >= 0) a.splice(i, 1) }, 'removeEventListener')
  if (typeof perf.dispatchEvent !== 'function') perf.dispatchEvent = nativize(function dispatchEvent(ev) { return true }, 'dispatchEvent')
  if (!perf.timeOrigin || isNaN(Number(perf.timeOrigin))) { try { Object.defineProperty(perf, 'timeOrigin', { value: Date.now(), configurable: true }) } catch (e) {} }
  function notify(type, entry) {
    for (const ob of observers) { try { ob.__cfzDeliver(type, entry) } catch (e) {} }
  }
  class PerformanceObserver {
    constructor(cb) {
      if (typeof cb !== 'function') throw new TypeError('PerformanceObserver constructor requires a callback')
      this.callback = cb
      this.__cfzTypes = []
    }
    observe(options) {
      const o = options || {}
      let types = []
      let buffered = false
      if (o.entryTypes) types = Array.from(o.entryTypes).map(String)
      else if (o.type) { types = [String(o.type)]; buffered = !!o.buffered }
      this.__cfzTypes = types
      observers.push(this)
      if (buffered) {
        const matched = entries.filter((e) => types.indexOf(e.entryType) >= 0)
        if (matched.length) this.__cfzFlush(matched)
      }
    }
    __cfzFlush(list) {
      try { this.callback.call(this, { getEntries: () => list.slice(), getEntriesByType: (t) => list.filter((e) => e.entryType === String(t)), getEntriesByName: (n) => list.filter((e) => e.name === String(n)), toJSON: () => ({}) }, this) } catch (e) {}
    }
    __cfzDeliver(type, entry) {
      if (this.__cfzTypes.length && this.__cfzTypes.indexOf(type) < 0) return
      const self = this
      setTimeout(() => { self.__cfzFlush([entry]) }, 0)
    }
    disconnect() { const i = observers.indexOf(this); if (i >= 0) observers.splice(i, 1) }
    takeRecords() { return [] }
  }
  def(PerformanceObserver, 'supportedEntryTypes', ['longtask', 'mark', 'measure', 'navigation', 'paint', 'resource', 'event', 'largest-contentful-paint', 'layout-shift'])
  def(win, 'PerformanceObserver', PerformanceObserver)
  if (process.env.CFZ_BASEENT === '1') {
    try {
      const navUrl = String(win.location.href)
      const tDom = 18 + (Math.floor(nowMs() * 7) % 40)
      const tDcl = tDom + 2 + (Math.floor(nowMs() * 13) % 20)
      const tLoad = tDcl + 3 + (Math.floor(nowMs() * 11) % 25)
      const navBytes = 12000 + (Math.floor(nowMs() * 3) % 9000)
      const nav = mkEntry(navUrl, 'navigation', 0, tLoad, win.PerformanceEntry, {
        initiatorType: 'navigation', type: 'navigate', redirectCount: 0, redirected: false,
        unloadEventStart: 0, unloadEventEnd: 0, domInteractive: tDom,
        domContentLoadedEventStart: tDcl, domContentLoadedEventEnd: tDcl,
        domComplete: tLoad, loadEventStart: tLoad, loadEventEnd: tLoad,
        transferSize: navBytes, encodedBodySize: navBytes, decodedBodySize: navBytes,
        responseStart: 9, requestStart: 4, responseEnd: 12, connectStart: 1, connectEnd: 6,
        domainLookupStart: 0, domainLookupEnd: 2, fetchStart: 2, startTime: 0, workerStart: 0,
        secureConnectionStart: 3, nextHopProtocol: 'h2', activationStart: 0, criticalCHRestart: 0,
        earlyHintsStart: 0, renderBlockingStatus: 'non-blocking', responseStatus: 200, contentType: 'text/html',
      })
      push(nav)
      const fp = mkEntry('first-paint', 'paint', tDom + 4, 0, win.PerformanceEntry, {})
      push(fp)
      const fcp = mkEntry('first-contentful-paint', 'paint', tDom + 5, 0, win.PerformanceEntry, {})
      push(fcp)
    } catch (e) {}
  }
  def(win, '__cfzPerfAddResource', nativize(function __cfzPerfAddResource(name, initiatorType, startTime, duration, transferSize) {
    try {
      const st = typeof startTime === 'number' ? startTime : nowMs()
      const du = typeof duration === 'number' ? duration : 20
      const bytes = transferSize || 0
      const e = mkEntry(String(name), 'resource', st, du, win.PerformanceEntry, {
        initiatorType: String(initiatorType || 'other'), nextHopProtocol: 'h2',
        workerStart: 0, redirectStart: 0, redirectEnd: 0, fetchStart: st,
        domainLookupStart: st, domainLookupEnd: st, connectStart: st, secureConnectionStart: st,
        connectEnd: st, requestStart: st, responseStart: st, responseEnd: st + du,
        transferSize: bytes, encodedBodySize: bytes, decodedBodySize: bytes,
        redirectCount: 0, responseStatus: 200, renderBlockingStatus: 'non-blocking',
        deliveryType: '', contentType: '',
      })
      push(e)
      notify('resource', e)
      return e
    } catch (er) {}
  }, '__cfzPerfAddResource'))
  perf.__cfzPerfFull = true
}

const WEBGL_CONSTANTS = {
  7936: 'WebKit', 7937: 'WebKit WebGL', 7938: 'WebGL 1.0 (OpenGL ES 2.0 Chromium)',
  35724: 'WebGL GLSL ES 1.0 (OpenGL ES GLSL ES 1.0 Chromium)',
  3379: 16384, 34076: 16384, 34921: 16, 36347: 4096, 36348: 30, 36349: 1024,
  35660: 16, 35661: 32, 34930: 16, 3410: 24, 3411: 8, 3412: 8, 3413: 8, 3414: 24, 3415: 8,
  33901: 1, 33902: 1, 3379: 16384, 3386: [32767, 32767], 34024: [16384, 16384], 33901: [1, 1024],
  3408: 16384, 3409: 256, 34679: 1, 35371: 4, 34211: 1, 34212: 1, 34213: 1, 34914: 1,
}
const WEBGL_EXTENSIONS = ['ANGLE_instanced_arrays', 'EXT_blend_minmax', 'EXT_color_buffer_half_float', 'EXT_disjoint_timer_query', 'EXT_float_blend', 'EXT_frag_depth', 'EXT_shader_texture_lod', 'EXT_texture_compression_bptc', 'EXT_texture_compression_rgtc', 'EXT_texture_filter_anisotropic', 'EXT_sRGB', 'OES_element_index_uint', 'OES_fbo_render_mipmap', 'OES_standard_derivatives', 'OES_texture_float', 'OES_texture_float_linear', 'OES_texture_half_float', 'OES_texture_half_float_linear', 'OES_vertex_array_object', 'WEBGL_color_buffer_float', 'WEBGL_compressed_texture_s3tc', 'WEBGL_compressed_texture_s3tc_srgb', 'WEBGL_debug_renderer_info', 'WEBGL_debug_shaders', 'WEBGL_depth_texture', 'WEBGL_draw_buffers', 'WEBGL_lose_context', 'WEBGL_multi_draw']

function makeWebGLContext(win, canvasEl, profile) {
  const gl = {}
  const dummy = { }
  let lost = false
  for (const [k, v] of Object.entries({
    VENDOR: 7936, RENDERER: 7937, VERSION: 7938, SHADING_LANGUAGE_VERSION: 35724,
    MAX_TEXTURE_SIZE: 3379, MAX_CUBE_MAP_TEXTURE_SIZE: 34076, MAX_VERTEX_ATTRIBS: 34921,
    MAX_VERTEX_UNIFORM_VECTORS: 36347, MAX_VARYING_VECTORS: 36348, MAX_FRAGMENT_UNIFORM_VECTORS: 36349,
    MAX_COMBINED_TEXTURE_IMAGE_UNITS: 35661, MAX_TEXTURE_IMAGE_UNITS: 34930, MAX_RENDERBUFFER_SIZE: 34024,
    RED_BITS: 3410, GREEN_BITS: 3411, BLUE_BITS: 3412, ALPHA_BITS: 3413, DEPTH_BITS: 3414, STENCIL_BITS: 3415,
    ALIASED_LINE_WIDTH_RANGE: 33901, ALIASED_POINT_SIZE_RANGE: 33902, MAX_VIEWPORT_DIMS: 3386,
    UNMASKED_VENDOR_WEBGL: 37445, UNMASKED_RENDERER_WEBGL: 37446, MAX_TEXTURE_MAX_ANISOTROPY_EXT: 34046,
  })) { gl[k] = v }
  gl.canvas = canvasEl
  gl.drawingBufferWidth = 300
  gl.drawingBufferHeight = 150
  gl.isContextLost = nativize(function isContextLost() { return lost }, 'isContextLost')
  gl.getContextAttributes = nativize(function getContextAttributes() { return { alpha: true, antialias: true, depth: true, desynchronized: false, failIfMajorPerformanceCaveat: false, powerPreference: 'default', premultipliedAlpha: true, preserveDrawingBuffer: false, stencil: false, xrCompatible: false } }, 'getContextAttributes')
  gl.getParameter = nativize(function getParameter(p) {
    if (p === 37445) return profile.webglVendor
    if (p === 37446) return profile.webglRenderer
    if (p === WEBGL_CONSTANTS[p] && p === 3386) return new win.Int32Array([32767, 32767])
    if (p === 33901) return new win.Float32Array([1, 1])
    if (p === 33902) return new win.Float32Array([1, 1024])
    const v = WEBGL_CONSTANTS[p]
    return v === undefined ? (typeof p === 'number' && p <= 4096 ? p : 0) : v
  }, 'getParameter')
  gl.getSupportedExtensions = nativize(function getSupportedExtensions() { return WEBGL_EXTENSIONS.slice() }, 'getSupportedExtensions')
  gl.getExtension = nativize(function getExtension(name) {
    if (name === 'WEBGL_debug_renderer_info') return { UNMASKED_VENDOR_WEBGL: 37445, UNMASKED_RENDERER_WEBGL: 37446 }
    if (name === 'WEBGL_lose_context') return { loseContext: nativize(function () { lost = true }, 'loseContext'), restoreContext: nativize(function () { lost = false }, 'restoreContext') }
    if (name === 'EXT_texture_filter_anisotropic') return { MAX_TEXTURE_MAX_ANISOTROPY_EXT: 34046 }
    return {}
  }, 'getExtension')
  gl.createShader = nativize(() => ({}), 'createShader')
  gl.createProgram = nativize(() => ({}), 'createProgram')
  gl.createBuffer = nativize(() => ({}), 'createBuffer')
  gl.createTexture = nativize(() => ({}), 'createTexture')
  gl.createFramebuffer = nativize(() => ({}), 'createFramebuffer')
  gl.createRenderbuffer = nativize(() => ({}), 'createRenderbuffer')
  gl.createVertexArray = nativize(() => ({}), 'createVertexArray')
  gl.createQuery = nativize(() => ({}), 'createQuery')
  gl.shaderSource = nativize(function shaderSource() {}, 'shaderSource')
  gl.compileShader = nativize(function compileShader() {}, 'compileShader')
  gl.getShaderParameter = nativize(function getShaderParameter() { return true }, 'getShaderParameter')
  gl.getShaderInfoLog = nativize(function getShaderInfoLog() { return '' }, 'getShaderInfoLog')
  gl.attachShader = nativize(function attachShader() {}, 'attachShader')
  gl.linkProgram = nativize(function linkProgram() {}, 'linkProgram')
  gl.useProgram = nativize(function useProgram() {}, 'useProgram')
  gl.getProgramParameter = nativize(function getProgramParameter() { return true }, 'getProgramParameter')
  gl.getProgramInfoLog = nativize(function getProgramInfoLog() { return '' }, 'getProgramInfoLog')
  gl.getAttribLocation = nativize(function getAttribLocation() { return 0 }, 'getAttribLocation')
  gl.getUniformLocation = nativize(function getUniformLocation() { return {} }, 'getUniformLocation')
  gl.bindBuffer = nativize(function bindBuffer() {}, 'bindBuffer')
  gl.bindTexture = nativize(function bindTexture() {}, 'bindTexture')
  gl.bindFramebuffer = nativize(function bindFramebuffer() {}, 'bindFramebuffer')
  gl.bindRenderbuffer = nativize(function bindRenderbuffer() {}, 'bindRenderbuffer')
  gl.bindVertexArray = nativize(function bindVertexArray() {}, 'bindVertexArray')
  gl.enableVertexAttribArray = nativize(function enableVertexAttribArray() {}, 'enableVertexAttribArray')
  gl.disableVertexAttribArray = nativize(function disableVertexAttribArray() {}, 'disableVertexAttribArray')
  gl.vertexAttribPointer = nativize(function vertexAttribPointer() {}, 'vertexAttribPointer')
  gl.bufferData = nativize(function bufferData() {}, 'bufferData')
  gl.texImage2D = nativize(function texImage2D() {}, 'texImage2D')
  gl.texParameteri = nativize(function texParameteri() {}, 'texParameteri')
  gl.viewport = nativize(function viewport() {}, 'viewport')
  gl.clearColor = nativize(function clearColor() {}, 'clearColor')
  gl.clear = nativize(function clear() {}, 'clear')
  gl.drawArrays = nativize(function drawArrays() {}, 'drawArrays')
  gl.drawElements = nativize(function drawElements() {}, 'drawElements')
  gl.readPixels = nativize(function readPixels(x, y, w, h, fmt, type, pixels) {
    if (pixels && pixels.fill) for (let i = 0; i < pixels.length; i++) pixels[i] = (i % 4 === 3) ? 255 : ((i * 37 + 11) % 251)
  }, 'readPixels')
  gl.finish = nativize(function finish() {}, 'finish')
  gl.flush = nativize(function flush() {}, 'flush')
  gl.getError = nativize(function getError() { return 0 }, 'getError')
  gl.enable = nativize(function enable() {}, 'enable')
  gl.disable = nativize(function disable() {}, 'disable')
  gl.blendFunc = nativize(function blendFunc() {}, 'blendFunc')
  gl.depthFunc = nativize(function depthFunc() {}, 'depthFunc')
  gl.pixelStorei = nativize(function pixelStorei() {}, 'pixelStorei')
  gl.deleteShader = nativize(function deleteShader() {}, 'deleteShader')
  gl.deleteProgram = nativize(function deleteProgram() {}, 'deleteProgram')
  gl.deleteBuffer = nativize(function deleteBuffer() {}, 'deleteBuffer')
  gl.deleteTexture = nativize(function deleteTexture() {}, 'deleteTexture')
  gl.getShaderPrecisionFormat = nativize(function getShaderPrecisionFormat() { return { rangeMin: 127, rangeMax: 127, precision: 23 } }, 'getShaderPrecisionFormat')
  gl.isShader = nativize(() => true, 'isShader')
  gl.isProgram = nativize(() => true, 'isProgram')
  gl.isBuffer = nativize(() => false, 'isBuffer')
  gl.isTexture = nativize(() => false, 'isTexture')
  gl.getContextAttributes = gl.getContextAttributes
  return gl
}

function makeAudioClass(win) {
  const param = (v) => ({ value: v, defaultValue: v, minValue: v < 0 ? -100 : 0, maxValue: 10000, setValueAtTime: nativize(function () {}, 'setValueAtTime'), linearRampToValueAtTime: nativize(function () {}, 'linearRampToValueAtTime'), exponentialRampToValueAtTime: nativize(function () {}, 'exponentialRampToValueAtTime'), cancelScheduledValues: nativize(function () {}, 'cancelScheduledValues') })
  class AudioNodeStub {
    constructor() { this.channelCount = 2; this.channelCountMode = 'explicit'; this.channelInterpretation = 'speakers'; this.context = null }
    connect() { return arguments[0] || null }
    disconnect() {}
    addEventListener() {}
    removeEventListener() {}
  }
  class FakeAudioContext {
    constructor(opts) {
      this.sampleRate = (opts && opts.sampleRate) || 44100
      this.state = 'suspended'
      this.currentTime = 0
      this.baseLatency = 0.005
      this.outputLatency = 0.01
      this.destination = new AudioNodeStub()
      this.listener = { positionX: param(0), positionY: param(0), positionZ: param(0), forwardX: param(0), forwardY: param(0), forwardZ: param(-1), upX: param(0), upY: param(1), upZ: param(0) }
      this.onstatechange = null
    }
    resume() { this.state = 'running'; return Promise.resolve() }
    close() { return Promise.resolve() }
    suspend() { return Promise.resolve() }
    createOscillator() { return Object.assign(new AudioNodeStub(), { type: 'triangle', frequency: param(350), detune: param(0), start: nativize(function () {}, 'start'), stop: nativize(function () {}, 'stop'), onended: null }) }
    createDynamicsCompressor() { return Object.assign(new AudioNodeStub(), { threshold: param(-24), knee: param(30), ratio: param(12), attack: param(0.003), release: param(0.25), reduction: 0 }) }
    createGain() { return Object.assign(new AudioNodeStub(), { gain: param(1) }) }
    createAnalyser() { return Object.assign(new AudioNodeStub(), { fftSize: 2048, frequencyBinCount: 1024, minDecibels: -100, maxDecibels: -30, smoothingTimeConstant: 0.8, getFloatFrequencyData: nativize(function (a) { for (let i = 0; i < a.length; i++) a[i] = -100 - (i % 37) }, 'getFloatFrequencyData'), getByteFrequencyData: nativize(function (a) { for (let i = 0; i < a.length; i++) a[i] = (i * 13) % 256 }, 'getByteFrequencyData'), getFloatTimeDomainData: nativize(function (a) { for (let i = 0; i < a.length; i++) a[i] = Math.sin(i / 10) * 0.4 }, 'getFloatTimeDomainData'), getByteTimeDomainData: nativize(function (a) { for (let i = 0; i < a.length; i++) a[i] = 128 + Math.round(Math.sin(i / 10) * 20) }, 'getByteTimeDomainData') }) }
    createBuffer(ch, len, rate) {
      const chans = []
      for (let c = 0; c < ch; c++) {
        const d = new win.Float32Array(len)
        for (let i = 0; i < len; i++) d[i] = Math.sin(i * 0.017 + c) * 0.4 + Math.sin(i * 0.001) * 0.1
        chans.push(d)
      }
      return { numberOfChannels: ch, length: len, sampleRate: rate || this.sampleRate, duration: len / (rate || this.sampleRate), getChannelData: (i) => chans[i] || chans[0] }
    }
    createBufferSource() { return Object.assign(new AudioNodeStub(), { buffer: null, loop: false, loopStart: 0, loopEnd: 0, playbackRate: param(1), start: nativize(function () {}, 'start'), stop: nativize(function () {}, 'stop'), onended: null }) }
    createBiquadFilter() { return Object.assign(new AudioNodeStub(), { type: 'lowpass', frequency: param(350), Q: param(1), detune: param(0), gain: param(0) }) }
    createScriptProcessor(b) { return Object.assign(new AudioNodeStub(), { bufferSize: b || 4096, onaudioprocess: null }) }
  }
  class FakeOfflineAudioContext extends FakeAudioContext {
    constructor(ch, len, rate) { super({ sampleRate: rate }); this.length = len; this.numberOfChannels = ch; this.oncomplete = null }
    startRendering() {
      this.state = 'running'
      const buf = this.createBuffer(this.numberOfChannels, this.length, this.sampleRate)
      return new Promise((res) => setTimeout(() => { this.state = 'closed'; if (this.oncomplete) this.oncomplete({ renderedBuffer: buf }); res(buf) }, 5))
    }
  }
  return { AudioContext: FakeAudioContext, OfflineAudioContext: FakeOfflineAudioContext }
}

function makeBridgeRegistry(ctx) {
  const w2id = new WeakMap()
  const realParent = new WeakMap()
  let seq = 1
  const cache = new Map()
  const logger = (level, msg) => { try { if (ctx && typeof ctx.log === 'function') ctx.log(level, msg) } catch (e) {} }
  const queues = new Map()
  const idOf = (w) => { if (!w2id.has(w)) w2id.set(w, seq++); return w2id.get(w) }
  const registerParent = (childWin, parentWin) => { try { realParent.set(childWin, parentWin) } catch (e) {} }
  function getProxy(targetWin, sourceWin) {
    if (targetWin === sourceWin) return targetWin
    const key = idOf(targetWin) + ':' + idOf(sourceWin)
    if (cache.has(key)) return cache.get(key)
    const p = createProxy(targetWin, sourceWin)
    cache.set(key, p)
    return p
  }
  function createProxy(targetWin, sourceWin) {
    const post = nativize(function postMessage(message, targetOrigin, transfer) { deliver(targetWin, message, sourceWin) }, 'postMessage')
    const proxy = new Proxy({ postMessage: post, closed: false, length: 0 }, {
      get(t, prop) {
        if (prop === 'postMessage') return post
        if (prop === 'closed') return false
        if (prop === 'length') return 0
        if (prop === 'frames' || prop === 'self' || prop === 'window' || prop === Symbol.toPrimitive) return prop === 'frames' ? proxy : proxy
        if (prop === 'then') return undefined
        if (prop === 'parent' || prop === 'top') return getProxy(realParent.get(targetWin) || targetWin, sourceWin)
        if (prop === 'frameElement') return null
        if (prop === 'opener') return null
        if (prop === 'location') return { href: targetWin.location.href, origin: originOf(targetWin.location.href), protocol: targetWin.location.protocol, host: targetWin.location.host, hostname: targetWin.location.hostname, port: targetWin.location.port, pathname: targetWin.location.pathname, search: targetWin.location.search, hash: targetWin.location.hash, assign: nativize(function () {}, 'assign'), replace: nativize(function () {}, 'replace'), reload: nativize(function () {}, 'reload'), toString: nativize(function () { return targetWin.location.href }, 'toString') }
        if (prop === 'focus' || prop === 'blur' || prop === 'close' || prop === 'print' || prop === 'stop' || prop === 'scroll' || prop === 'scrollTo' || prop === 'scrollBy') return nativize(function () {}, String(prop))
        try {
          const v = targetWin[prop]
          if (typeof v === 'function') return nativize(function () {}, String(prop))
          return v
        } catch (e) { return undefined }
      },
      set() { return false },
      has() { return true },
      deleteProperty() { return false },
    })
    return proxy
  }
  function dispatchItem(targetWin, message, sourceWin) {
    const origin = originOf(sourceWin.location.href)
    const ev = new targetWin.MessageEvent('message', { data: message })
    if (idlUtils) {
      try {
        const impl = idlUtils.implForWrapper(ev)
        if (impl) Object.defineProperty(impl, 'isTrusted', { get: () => true, set: () => {}, configurable: true })
      } catch (e) {}
    }
    Object.defineProperty(ev, 'source', { get: () => getProxy(sourceWin, targetWin), configurable: true })
    Object.defineProperty(ev, 'origin', { get: () => origin, configurable: true })
    targetWin.dispatchEvent(ev)
  }
  function deliver(targetWin, message, sourceWin) {
    let tag = ''
    try {
      const s = typeof message === 'string' ? message : JSON.stringify(message)
      if (s && (s.includes('cloudflare-challenge') || s.includes('cf-'))) tag = (s.length > 180 ? s.slice(0, 180) : s)
    } catch (e) {}
    logger('info', 'bridge deliver to=' + originOf(targetWin.location.href) + ' from=' + originOf(sourceWin.location.href) + (tag ? ' data=' + tag : ''))
    let q = queues.get(targetWin)
    if (!q) { q = { items: [], draining: false }; queues.set(targetWin, q) }
    q.items.push({ message, sourceWin })
    if (q.draining) return
    q.draining = true
    const drain = () => {
      const item = q.items.shift()
      if (!item) { q.draining = false; return }
      setTimeout(() => {
        try { dispatchItem(targetWin, item.message, item.sourceWin) } catch (e) {
          try { logger('warn', 'deliver failed: ' + String(e && e.message)) } catch (e2) {}
        }
        setTimeout(drain, 1 + Math.floor(Math.random() * 5))
      }, 2 + Math.floor(Math.random() * 6))
    }
    drain()
  }
  return { getProxy, deliver, registerParent }
}

function trustedClickSequence(win, el, opts) {
  if (!win || !el) return
  opts = opts || {}
  let rect
  try { rect = el.getBoundingClientRect() } catch (e) { rect = { left: 12, top: 12, width: 24, height: 24 } }
  const cx = opts.clientX != null ? opts.clientX : Math.round(rect.left + rect.width / 2)
  const cy = opts.clientY != null ? opts.clientY : Math.round(rect.top + rect.height / 2)
  const base = { bubbles: true, cancelable: true, composed: true, view: win, clientX: cx, clientY: cy, screenX: cx + 112, screenY: cy + 87, button: 0, buttons: 1, detail: 1 }
  const events = []
  if (win.PointerEvent) {
    events.push(new win.PointerEvent('pointerover', Object.assign({}, base, { pointerId: 1, pointerType: 'mouse', isPrimary: true, width: 1, height: 1, pressure: 0, buttons: 0 })))
    events.push(new win.PointerEvent('pointerdown', Object.assign({}, base, { pointerId: 1, pointerType: 'mouse', isPrimary: true, width: 1, height: 1, pressure: 0.5 })))
  }
  events.push(new win.MouseEvent('mouseover', Object.assign({}, base, { buttons: 0 })))
  events.push(new win.MouseEvent('mousedown', base))
  if (win.PointerEvent) {
    events.push(new win.PointerEvent('pointerup', Object.assign({}, base, { pointerId: 1, pointerType: 'mouse', isPrimary: true, width: 1, height: 1, pressure: 0, buttons: 0 })))
  }
  events.push(new win.MouseEvent('mouseup', Object.assign({}, base, { buttons: 0 })))
  events.push(new win.MouseEvent('click', Object.assign({}, base, { buttons: 0 })))
  for (const e of events) {
    try { Object.defineProperty(e, 'isTrusted', { get: () => true }) } catch (err) {}
  }
  let i = 0
  const step = () => {
    if (i >= events.length) return
    const e = events[i++]
    try { el.dispatchEvent(e) } catch (err) {}
    setTimeout(step, 10 + Math.floor(Math.random() * 25))
  }
  step()
}

function buildEnv(win, ctx) {
  const profile = ctx.profile
  patchToStringRealm(win)
  win.PointerEvent = win.PointerEvent || class PointerEvent extends win.MouseEvent {}
  const nav = win.navigator
  const navProps = {
    userAgent: profile.ua,
    appVersion: profile.appVersion,
    appName: 'Netscape',
    appCodeName: 'Mozilla',
    product: 'Gecko',
    productSub: '20030107',
    vendor: 'Google Inc.',
    vendorSub: '',
    platform: profile.platform,
    language: profile.languages[0],
    languages: profile.languages,
    hardwareConcurrency: profile.hardwareConcurrency,
    deviceMemory: profile.deviceMemory,
    maxTouchPoints: 0,
    cookieEnabled: true,
    onLine: true,
    pdfViewerEnabled: true,
    webdriver: false,
    doNotTrack: null,
    oscpu: undefined,
  }
  for (const [k, v] of Object.entries(navProps)) {
    defGetter(nav, k, () => v)
  }
  const pm = buildPlugins()
  defGetter(nav, 'plugins', () => pm.plugins, 'get plugins')
  defGetter(nav, 'mimeTypes', () => pm.mimeTypes, 'get mimeTypes')
  nav.javaEnabled = nativize(function javaEnabled() { return false }, 'javaEnabled')
  nav.sendBeacon = nativize(function sendBeacon() { return true }, 'sendBeacon')
  nav.getBattery = nativize(function getBattery() {
    return Promise.resolve({ charging: true, chargingTime: 0, dischargingTime: Infinity, level: 1, addEventListener: function () {}, removeEventListener: function () {} })
  }, 'getBattery')
  def(nav, 'connection', { effectiveType: '4g', rtt: 50, downlink: 10, saveData: false, type: 'wifi', onchange: null, addEventListener: function () {}, removeEventListener: function () {} })
  nav.userAgentData = {
    brands: profile.brands, mobile: false, platform: profile.uaPlatform,
    getHighEntropyValues: nativize(function getHighEntropyValues(hints) {
      return Promise.resolve({ brands: profile.brands, mobile: false, platform: profile.uaPlatform, architecture: 'x86', bitness: '64', model: '', platformVersion: profile.platformVersion, uaFullVersion: profile.uaFullVersion, fullVersionList: profile.brands, wow64: false })
    }, 'getHighEntropyValues'),
  }
  def(nav, 'storage', { estimate: nativize(function estimate() { return Promise.resolve({ usage: 121323516, quota: 299706064896, usageDetails: { caches: 91233782 } }) }, 'estimate'), persist: nativize(function () { return Promise.resolve(false) }, 'persist'), persisted: nativize(function () { return Promise.resolve(false) }, 'persisted') })
  def(nav, 'permissions', { query: nativize(function query(d) { const s = { notifications: 'prompt', geolocation: 'prompt', camera: 'prompt', microphone: 'prompt', midi: 'granted' }; return Promise.resolve({ state: s[(d && d.name) || ''] || 'granted', name: (d && d.name) || '', onchange: null, addEventListener: function () {}, removeEventListener: function () {} }) }, 'query') })
  def(nav, 'mediaDevices', { enumerateDevices: nativize(function () { return Promise.resolve([{ kind: 'audioinput', deviceId: '', groupId: 'a1', label: '' }, { kind: 'audiooutput', deviceId: '', groupId: 'a2', label: '' }, { kind: 'videoinput', deviceId: '', groupId: 'v1', label: '' }]) }, 'enumerateDevices'), getUserMedia: nativize(function () { return Promise.reject(new win.DOMException('Requested device not found', 'NotFoundError')) }, 'getUserMedia'), addEventListener: function () {}, removeEventListener: function () {} })
  def(nav, 'clipboard', { writeText: nativize(function (t) { return Promise.resolve() }, 'writeText'), readText: nativize(function () { return Promise.resolve('') }, 'readText') })
  try { Object.defineProperty(nav, 'clientInformation', { value: nav, configurable: true }) } catch (e) {}
  def(nav, 'credentials', { create: nativize(function () { return Promise.reject(new Error('not allowed')) }, 'create'), get: nativize(function () { return Promise.resolve(undefined) }, 'get'), store: nativize(function () { return Promise.resolve(undefined) }, 'store'), isAvailable: nativize(function () { return Promise.resolve(false) }, 'isAvailable') })
  def(nav, 'mediaCapabilities', { decodingInfo: nativize(function () { return Promise.resolve({ supported: true, smooth: true, powerEfficient: true }) }, 'decodingInfo'), encodingInfo: nativize(function () { return Promise.resolve({ supported: true, smooth: true, powerEfficient: true }) }, 'encodingInfo') })
  def(nav, 'mediaSession', { metadata: null, playbackState: 'none', setActionHandler: nativize(function () {}, 'setActionHandler'), setCameraActive: nativize(function () {}, 'setCameraActive'), setMicrophoneActive: nativize(function () {}, 'setMicrophoneActive') })
  nav.getGamepads = nativize(function getGamepads() { return [] }, 'getGamepads')
  nav.canShare = nativize(function canShare() { return false }, 'canShare')
  nav.share = nativize(function share() { return Promise.reject(new Error('not allowed')) }, 'share')
  nav.taintEnabled = nativize(function taintEnabled() { return false }, 'taintEnabled')
  def(nav, 'wakeLock', { request: nativize(function () { return Promise.reject(new Error('not allowed')) }, 'request') })
  def(nav, 'hid', { getDevices: nativize(function () { return Promise.resolve([]) }, 'getDevices'), requestDevice: nativize(function () { return Promise.reject(new Error('not allowed')) }, 'requestDevice') })
  def(nav, 'virtualKeyboard', { boundingRect: { x: 0, y: 0, width: 0, height: 0 }, overlaysContent: false, show: nativize(function () {}, 'show'), hide: nativize(function () {}, 'hide') })
  def(nav, 'scheduling', { isInputPending: nativize(function () { return false }, 'isInputPending') })
  def(nav, 'locks', { request: nativize(function (n, o, cb) { if (typeof cb === 'function') return cb({ name: n, mode: 'exclusive', release: function () {} }); return Promise.resolve() }, 'request'), query: nativize(function () { return Promise.resolve(undefined) }, 'query') })
  def(nav, 'gpu', { requestAdapter: nativize(function () { return Promise.resolve(null) }, 'requestAdapter'), wgslLanguageFeatures: new win.Set() })
  def(nav, 'xr', { isSessionSupported: nativize(function () { return Promise.resolve(false) }, 'isSessionSupported') })
  def(nav, 'userActivation', { hasBeenActive: true, isActive: true })
  def(nav, 'windowControlsOverlay', { visible: false, getTitle: nativize(function () { return '' }, 'getTitle'), addEventListener: function () {}, removeEventListener: function () {} })
  def(nav, 'keyboard', { getLayoutMap: nativize(function () { return Promise.reject(new Error('not allowed')) }, 'getLayoutMap'), lock: nativize(function () { return Promise.resolve() }, 'lock'), unlock: nativize(function () {}, 'unlock') })
  def(win, 'crossOriginIsolated', false)
  def(win, 'isSecureContext', true)
  def(win, 'applicationCache', { status: 0, oncached: null, onchecking: null, ondownloading: null, onerror: null, onnoupdate: null, onprogress: null, onupdateready: null, update: function () {}, swapCache: function () {}, addEventListener: function () {}, removeEventListener: function () {} })
  def(win, 'launchQueue', { setConsumer: nativize(function () {}, 'setConsumer') })
  def(win, 'cookieStore', { get: nativize(function () { return Promise.resolve(null) }, 'get'), getAll: nativize(function () { return Promise.resolve([]) }, 'getAll'), set: nativize(function () { return Promise.resolve() }, 'set'), delete: nativize(function () { return Promise.resolve() }, 'delete'), addEventListener: function () {}, removeEventListener: function () {} })
  def(win, 'sharedStorage', { worklet: { addModule: nativize(function () { return Promise.resolve() }, 'addModule') }, set: nativize(function () { return Promise.resolve() }, 'set'), append: nativize(function () { return Promise.resolve() }, 'append'), select: nativize(function () { return Promise.reject(new Error('not allowed')) }, 'select') })
  try { buildPerformance(win, profile) } catch (e) { try { ctx.log('warn', 'performance build failed: ' + String(e && e.message)) } catch (e2) {} }
  try {
    const tsd = Object.getOwnPropertyDescriptor(win.Event.prototype, 'timeStamp')
    if (tsd && tsd.get) {
      Object.defineProperty(win.Event.prototype, 'timeStamp', {
        get: function () {
          let v = null
          try { v = tsd.get.call(this) } catch (e) { v = null }
          const n = Number(v)
          const to = Number(win.performance && win.performance.timeOrigin) || 0
          if (n > 1e12 && to > 0) return n - to
          return v
        },
        configurable: true,
        enumerable: true,
      })
    }
  } catch (e) {}
  if (win.console) {
    for (const m of ['profile', 'profileEnd', 'timeStamp', 'context', 'createTask', 'dirxml', 'groupCollapsed']) {
      try { if (!win.console[m]) win.console[m] = nativize(function () {}, m) } catch (e) {}
    }
  }
  try { Object.defineProperty(win.document, 'onvisibilitychange', { value: null, writable: true, configurable: true }) } catch (e) {}
  try { Object.defineProperty(win.document, 'prerendering', { value: false, configurable: true }) } catch (e) {}
  try { Object.defineProperty(win.document, 'browsingTopics', { value: nativize(function () { return Promise.resolve([]) }, 'browsingTopics'), configurable: true }) } catch (e) {}
  try { Object.defineProperty(win.document, 'timeline', { value: win.performance, configurable: true }) } catch (e) {}
  if (process.env.CFZ_PAYLOAD_SNIF === '1' && win.TextEncoder) {
    try {
      const OrigTE = win.TextEncoder
      const fsx = require('node:fs')
      class SniffTE extends OrigTE {
        encode(str) {
          const out = super.encode(str)
          try {
            if (out && out.length > 400) {
              fsx.mkdirSync('/tmp/cfz_dump', { recursive: true })
              const tag = String(win.location.href).replace(/[^a-z0-9]+/gi, '_').slice(-40)
              const n = fsx.readdirSync('/tmp/cfz_dump').length
              fsx.writeFileSync('/tmp/cfz_dump/sniff_' + n + '_' + tag + '_' + out.length + '.txt', Buffer.from(out))
              ctx.log('info', 'sniff encode len=' + out.length + ' head=' + String(str).slice(0, 120))
            }
          } catch (e) {}
          return out
        }
      }
      win.TextEncoder = SniffTE
    } catch (e) { ctx.log('warn', 'sniff TE failed: ' + String(e && e.message)) }
  }
  try { Object.defineProperty(win.location, 'ancestorOrigins', { value: { length: 0, item: nativize(function () { return null }, 'item'), contains: nativize(function () { return false }, 'contains') }, configurable: true }) } catch (e) {}
  const scr = { width: profile.screen.width, height: profile.screen.height, availWidth: profile.screen.availWidth, availHeight: profile.screen.availHeight, colorDepth: profile.screen.colorDepth, pixelDepth: profile.screen.pixelDepth, isExtended: false, onchange: null, addEventListener: function () {}, removeEventListener: function () {} }
  defGetter(scr, 'orientation', () => ({ type: 'landscape-primary', angle: 0, onchange: null, addEventListener: function () {}, removeEventListener: function () {} }))
  def(win, 'screen', scr)
  win.outerWidth = profile.window.outerWidth
  win.outerHeight = profile.window.outerHeight
  win.innerWidth = profile.window.innerWidth
  win.innerHeight = profile.window.innerHeight
  win.devicePixelRatio = profile.devicePixelRatio
  win.screenX = 0
  win.screenY = 0
  win.screenLeft = 0
  win.screenTop = 0
  win.pageXOffset = 0
  win.pageYOffset = 0
  win.scrollX = 0
  win.scrollY = 0
  win.name = ''
  win.opener = null
  win.status = ''
  win.closed = false
  win.length = 0
  win.event = undefined
  def(win, 'chrome', {
    app: { isInstalled: false, InstallState: { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' }, RunningState: { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' }, getDetails: nativize(function () { return null }, 'getDetails'), getIsInstalled: nativize(function () { return false }, 'getIsInstalled') },
    runtime: { OnInstalledReason: { CHROME_UPDATE: 'chrome_update', INSTALL: 'install', UPDATE: 'update' }, PlatformArch: { ARM: 'arm', ARM64: 'arm64', MIPS: 'mips', MIPS64: 'mips64', X86_32: 'x86-32', X86_64: 'x86-64' }, PlatformNaclArch: { ARM: 'arm', X86_32: 'x86-32', X86_64: 'x86-64' }, PlatformOs: { ANDROID: 'android', CROS: 'cros', LINUX: 'linux', MAC: 'mac', OPENBSD: 'openbsd', WIN: 'win' }, RequestUpdateCheckStatus: { NO_UPDATE: 'no_update', THROTTLED: 'throttled', UPDATE_AVAILABLE: 'update_available' }, connect: nativize(function () { return { onMessage: null, onDisconnect: null, postMessage: function () {}, disconnect: function () {} } }, 'connect'), sendMessage: nativize(function () {}, 'sendMessage'), id: undefined },
    csi: nativize(function () { return { startE: Date.now() - 30000, onloadT: Date.now() - 25000, pageT: 25000, tran: 15 } }, 'csi'),
    loadTimes: nativize(function () { return { requestTime: Date.now() / 1000 - 3, startLoadTime: Date.now() / 1000 - 3, commitLoadTime: Date.now() / 1000 - 2, finishDocumentLoadTime: Date.now() / 1000 - 1, finishLoadTime: Date.now() / 1000 - 1, firstPaintTime: Date.now() / 1000 - 1, firstPaintAfterLoadTime: 0, navigationType: 'Other', wasFetchedViaSpdy: true, wasNpnNegotiated: true, npnNegotiatedProtocol: 'h2', wasAlternateProtocolAvailable: false, connectionInfo: 'h2' } }, 'loadTimes'),
  })
  win.matchMedia = nativize(function matchMedia(q) {
    const s = String(q || '')
    const matches = [
      '(prefers-color-scheme: light)',
      '(any-hover: hover)', '(hover: hover)',
      '(any-pointer: fine)', '(pointer: fine)',
      '(prefers-reduced-motion: no-preference)',
      '(display-mode: browser)', '(resolution: 96dpi)',
      '(color)', '(color: 8)', '(color-gamut: srgb)',
      '(dynamic-range: standard)', '(forced-colors: none)',
      '(inverted-colors: none)', '(scripting: enabled)',
      '(update: fast)', '(grid: 0)',
    ].some((p) => s.includes(p))
    return { matches, media: s, onchange: null, addListener: function () {}, removeListener: function () {}, addEventListener: function () {}, removeEventListener: function () {}, dispatchEvent: function () { return false } }
  }, 'matchMedia')
  win.Notification = class Notification {
    constructor(title, options) { this.title = title; this.body = (options && options.body) || ''; this.tag = (options && options.tag) || ''; this.icon = (options && options.icon) || ''; this.lang = (options && options.lang) || ''; this.dir = (options && options.dir) || 'auto'; this.onclick = null; this.onshow = null; this.onerror = null; this.onclose = null }
    close() {}
    addEventListener() {}
    removeEventListener() {}
    dispatchEvent() { return false }
    static get permission() { return 'default' }
    static get maxActions() { return 2 }
    static requestPermission(cb) { const r = 'denied'; if (cb) cb(r); return Promise.resolve(r) }
  }
  const stubCtorNames = ['Audio', 'SpeechSynthesisUtterance', 'MediaSource', 'SourceBuffer', 'Path2D', 'DOMMatrix', 'DOMMatrixReadOnly', 'DOMPoint', 'DOMPointReadOnly', 'DOMRect', 'DOMRectReadOnly', 'WebKitCSSMatrix', 'Gamepad', 'GamepadButton', 'GamepadEvent', 'MediaStream', 'MediaStreamTrack', 'RTCSessionDescription', 'RTCIceCandidate', 'RTCCertificate', 'RTCRtpSender', 'RTCRtpReceiver', 'USB', 'Bluetooth', 'HID', 'SerialPort', 'MIDIMessageEvent', 'MIDIInput', 'MIDIOutput', 'NetworkInformation', 'XPathEvaluator', 'XSLTProcessor', 'VTTCue', 'TextTrackCue', 'TextTrackList', 'TimeRanges', 'MediaController', 'MediaError', 'ToggleEvent', 'Element', 'PictureInPictureEvent', 'SubmitEvent', 'ClipboardEvent', 'DragEvent', 'DeviceMotionEvent', 'DeviceOrientationEvent', 'HashChangeEvent', 'PageTransitionEvent', 'PopStateEvent', 'StorageEvent', 'TransitionEvent', 'WheelEvent', 'WebKitPoint', 'Counter', 'CSSPrimitiveValue', 'CSSRule', 'ScreenOrientation']
  for (const name of stubCtorNames) {
    if (win[name] === undefined) {
      try {
        const C = class {}
        nativize(C, name)
        def(win, name, C)
      } catch (e) {}
    }
  }
  win.__cfzApiStats = {}
  const bump = (k) => { try { win.__cfzApiStats[k] = (win.__cfzApiStats[k] || 0) + 1 } catch (e) {} }
  const counted = (k, fn, name) => nativize(function () { bump(k); return fn.apply(this, arguments) }, name)
  try {
    const c2dorig = win.HTMLCanvasElement.prototype.toDataURL
    win.HTMLCanvasElement.prototype.toDataURL = counted('canvas.toDataURL', c2dorig, 'toDataURL')
  } catch (e) {}
  try {
    const ctxOrig = win.HTMLCanvasElement.prototype.getContext
    win.HTMLCanvasElement.prototype.getContext = nativize(function getContext(type) {
      const t = String(type || '').toLowerCase()
      bump('canvas.getContext.' + (t === '2d' ? '2d' : t.startsWith('webgl') ? 'webgl' : t))
      return ctxOrig.apply(this, arguments)
    }, 'getContext')
  } catch (e) {}
  try {
    const OrigAC = win.OfflineAudioContext
    win.OfflineAudioContext = class extends OrigAC {
      constructor(...a) { super(...a); bump('OfflineAudioContext') }
    }
    const OrigAC2 = win.AudioContext
    win.AudioContext = class extends OrigAC2 {
      constructor(...a) { super(...a); bump('AudioContext') }
    }
  } catch (e) {}
  try {
    const gcsOrig = win.getComputedStyle
    win.getComputedStyle = nativize(function getComputedStyle() { bump('getComputedStyle'); return gcsOrig.apply(this, arguments) }, 'getComputedStyle')
  } catch (e) {}
  try {
    const cniOrig = win.Document.prototype.createNodeIterator
    win.Document.prototype.createNodeIterator = counted('createNodeIterator', cniOrig, 'createNodeIterator')
    const ctwOrig = win.Document.prototype.createTreeWalker
    win.Document.prototype.createTreeWalker = counted('createTreeWalker', ctwOrig, 'createTreeWalker')
  } catch (e) {}
  const audioClasses = makeAudioClass(win)
  win.AudioContext = audioClasses.AudioContext
  win.OfflineAudioContext = audioClasses.OfflineAudioContext
  win.webkitAudioContext = audioClasses.AudioContext
  try { if (win.AudioNode === undefined) { win.AudioNode = class AudioNode {}; nativize(win.AudioNode, 'AudioNode') } } catch (e) {}
  try { if (win.AudioWorkletNode === undefined) { win.AudioWorkletNode = class AudioWorkletNode extends (win.AudioNode || class {}) {}; nativize(win.AudioWorkletNode, 'AudioWorkletNode') } } catch (e) {}
  try { if (win.AudioWorklet === undefined) { win.AudioWorklet = class AudioWorklet { addModule() { return Promise.resolve() } }; nativize(win.AudioWorklet, 'AudioWorklet') } } catch (e) {}
  win.MediaQueryList = class MediaQueryList extends win.EventTarget {
    constructor() { super(); this.matches = false; this.media = ''; this.onchange = null }
    addListener() {}
    removeListener() {}
  }
  win.Sanitizer = class Sanitizer {
    constructor() {}
    sanitize(input) { return input }
    getConfiguration() { return {} }
    static getDefaultConfiguration() { return {} }
  }
  win.ClipboardItem = class ClipboardItem {
    constructor(items) { this.items = items }
  }
  win.PaymentRequest = class PaymentRequest {
    constructor() {}
    show() { return Promise.reject(new Error('not allowed')) }
    abort() { return Promise.resolve() }
    canMakePayment() { return Promise.resolve(false) }
  }
  win.ImageData = class ImageData {
    constructor(a, b, c) {
      if (Array.isArray(a) || (a && a.buffer instanceof ArrayBuffer)) { this.data = a; this.width = b; this.height = c } else { this.width = a || 1; this.height = b || 1; this.data = new win.Uint8ClampedArray(this.width * this.height * 4) }
    }
  }
  win.TextMetrics = class TextMetrics {}
  win.CanvasRenderingContext2D = class CanvasRenderingContext2D {}
  win.CanvasGradient = class CanvasGradient {}
  win.CanvasPattern = class CanvasPattern {}
  win.Path2D = win.Path2D || class Path2D {}
  win.WebGLRenderingContext = class WebGLRenderingContext {}
  win.WebGL2RenderingContext = class WebGL2RenderingContext {}
  win.OffscreenCanvas = class OffscreenCanvas {
    constructor(w, h) {
      this.width = w || 300
      this.height = h || 150
      this.__napi = null
    }
    getContext(type, attrs) {
      if (String(type) === '2d') {
        if (!this.__napi) this.__napi = createCanvas(this.width, this.height)
        return this.__napi.getContext('2d')
      }
      return makeWebGLContext(win, this, profile)
    }
    transferToImageBitmap() { return this.__napi || createCanvas(this.width, this.height) }
    convertToBlob() { return Promise.resolve(new win.Blob([])) }
    toDataURL() { if (!this.__napi) this.__napi = createCanvas(this.width, this.height); return this.__napi.toDataURL('image/png') }
  }
  win.trustedTypes = {
    createPolicy: nativize(function createPolicy(name, rules) {
      const p = {}
      for (const k of Object.keys(rules || {})) {
        p[k] = nativize(function (v) { return (rules[k])(v) }, k)
      }
      return p
    }, 'createPolicy'),
    isHTML: nativize(function isHTML(v) { return true }, 'isHTML'),
    isScript: nativize(function isScript() { return false }, 'isScript'),
    isScriptURL: nativize(function isScriptURL() { return false }, 'isScriptURL'),
    emptyPolicy: null,
    getDefaultPolicyName: nativize(function getDefaultPolicyName() { return 'dompurify' }, 'getDefaultPolicyName'),
  }
  win.TrustedTypes = win.trustedTypes
  win.caches = {
    open: nativize(function open() { return Promise.resolve({ match: function () { return Promise.resolve(undefined) }, put: function () { return Promise.resolve() }, add: function () { return Promise.resolve() } }) }, 'open'),
    match: nativize(function match() { return Promise.resolve(undefined) }, 'match'),
    has: nativize(function has() { return Promise.resolve(false) }, 'has'),
    delete: nativize(function del() { return Promise.resolve(false) }, 'delete'),
    keys: nativize(function keys() { return Promise.resolve([]) }, 'keys'),
  }
  if (win.Element && win.Element.prototype) {
    for (const [name, fn] of [
      ['setPointerCapture', function setPointerCapture() {}],
      ['releasePointerCapture', function releasePointerCapture() {}],
      ['hasPointerCapture', function hasPointerCapture() { return false }],
      ['checkVisibility', function checkVisibility() { return true }],
      ['scrollIntoViewIfNeeded', function scrollIntoViewIfNeeded() {}],
      ['requestFullscreen', function requestFullscreen() { return Promise.reject(new Error('not allowed')) }],
      ['webkitRequestFullscreen', function webkitRequestFullscreen() {}],
    ]) {
      if (!win.Element.prototype[name]) win.Element.prototype[name] = nativize(fn, name)
    }
  }
  if (win.HTMLElement && win.HTMLElement.prototype) {
    for (const [name, fn] of [
      ['showPopover', function showPopover() {}],
      ['hidePopover', function hidePopover() {}],
      ['togglePopover', function togglePopover() {}],
      ['requestPictureInPicture', function requestPictureInPicture() { return Promise.reject(new Error('no video')) }],
    ]) {
      if (!win.HTMLElement.prototype[name]) win.HTMLElement.prototype[name] = nativize(fn, name)
    }
  }
  if (win.Document && win.Document.prototype) {
    for (const [name, fn] of [
      ['execCommand', function execCommand() { return false }],
      ['hasPrivateTokens', function hasPrivateTokens() { return Promise.resolve(false) }],
      ['hasRedemptionRecord', function hasRedemptionRecord() { return Promise.resolve(false) }],
      ['requestStorageAccess', function requestStorageAccess() { return Promise.reject(new Error('not allowed')) }],
      ['exitPointerLock', function exitPointerLock() {}],
      ['getSelection', function getSelection() { return { rangeCount: 0, addRange: function () {}, removeAllRanges: function () {}, collapse: function () {}, toString: function () { return '' } } }],
    ]) {
      if (!win.Document.prototype[name]) win.Document.prototype[name] = nativize(fn, name)
    }
    if (!('featurePolicy' in win.Document.prototype)) {
      defGetter(win.Document.prototype, 'featurePolicy', () => ({ allowedFeatures: function () { return [] }, allowsAttribute: function () { return false }, getAllowlistForAttribute: function () { return [] } }))
    }
    if (!('pictureInPictureEnabled' in win.Document.prototype)) defGetter(win.Document.prototype, 'pictureInPictureEnabled', () => false)
    if (!('fullscreenElement' in win.Document.prototype)) defGetter(win.Document.prototype, 'fullscreenElement', () => null)
    if (!('pointerLockElement' in win.Document.prototype)) defGetter(win.Document.prototype, 'pointerLockElement', () => null)
  }
  if (win.CSSStyleSheet && win.CSSStyleSheet.prototype && !win.CSSStyleSheet.prototype.replaceSync) {
    win.CSSStyleSheet.prototype.replaceSync = nativize(function replaceSync() {}, 'replaceSync')
  }
  win.scrollTo = nativize(function scrollTo() {}, 'scrollTo')
  win.print = nativize(function print() {}, 'print')
  win.stop = nativize(function stop() {}, 'stop')
  win.speechSynthesis = { paused: false, pending: false, speaking: false, onvoiceschanged: null, getVoices: nativize(function () { return [ { name: 'Microsoft David - English (United States)', lang: 'en-US', localService: true, default: true, voiceURI: 'Microsoft David - English (United States)' }, { name: 'Microsoft Zira - English (United States)', lang: 'en-US', localService: true, default: false, voiceURI: 'Microsoft Zira - English (United States)' }, { name: 'Google UK English Female', lang: 'en-GB', localService: false, default: false, voiceURI: 'Google UK English Female' } ] }, 'getVoices'), speak: nativize(function () {}, 'speak'), cancel: nativize(function () {}, 'cancel'), pause: nativize(function () {}, 'pause'), resume: nativize(function () {}, 'resume'), addEventListener: function () {}, removeEventListener: function () {} }
  win.WebSocket = nativize(class WebSocket {
    constructor(url, protocols) {
      this.url = String(url)
      this.readyState = 0
      this.bufferedAmount = 0
      this.extensions = ''
      this.protocol = ''
      this.onopen = null; this.onclose = null; this.onerror = null; this.onmessage = null
      this._ls = {}
      try { win.__cfzApiStats['WebSocket.construct'] = (win.__cfzApiStats['WebSocket.construct'] || 0) + 1 } catch (e) {}
      ctx.log('warn', 'WebSocket construct url=' + this.url.slice(0, 160) + ' protocols=' + String(protocols || ''))
      setTimeout(() => {
        if (this._closed) return
        this.readyState = 3
        const errEv = { type: 'error', message: 'WebSocket connection failed (shim transport has no WS channel)', target: this }
        if (this.onerror) try { this.onerror(errEv) } catch (e) {}
        ;(this._ls.error || []).forEach((f) => { try { f(errEv) } catch (e) {} })
        const closeEv = { type: 'close', code: 1006, reason: 'connection failed', wasClean: false, target: this }
        this.readyState = 3
        if (this.onclose) try { this.onclose(closeEv) } catch (e) {}
        ;(this._ls.close || []).forEach((f) => { try { f(closeEv) } catch (e) {} })
      }, 120)
    }
    send(data) { ctx.log('warn', 'WebSocket send ' + (this.url || '').slice(0, 80) + ' len=' + (data && data.length !== undefined ? data.length : typeof data)) }
    close(code, reason) { this._closed = true; this.readyState = 3 }
    addEventListener(t, f) { (this._ls[t] = this._ls[t] || []).push(f) }
    removeEventListener() {}
    dispatchEvent() { return false }
  }, 'WebSocket')
  win.RTCPeerConnection = class RTCPeerConnection {
    constructor() { this.iceConnectionState = 'new'; this.iceGatheringState = 'new'; this.connectionState = 'new'; this.onicecandidate = null; this.oniceconnectionstatechange = null; this.onconnectionstatechange = null; this.onsignalingstatechange = null; this.ontrack = null; this.signalingState = 'stable' }
    createDataChannel() { return { send: function () {}, close: function () {}, onopen: null, onclose: null, onerror: null, onmessage: null, bufferedAmount: 0, readyState: 'connecting', binaryType: 'blob', label: 'data' } }
    createOffer() { return Promise.resolve({ type: 'offer', sdp: 'v=0\r\no=- 12345 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n' }) }
    createAnswer() { return Promise.resolve({ type: 'answer', sdp: 'v=0\r\no=- 12345 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n' }) }
    setLocalDescription() { return Promise.resolve() }
    setRemoteDescription() { return Promise.resolve() }
    close() {}
    addIceCandidate() { return Promise.resolve() }
    addEventListener(t, f) {}
    removeEventListener() {}
  }
  def(win, 'IntersectionObserver', class IntersectionObserver { constructor(cb) { this.cb = cb } observe() {} unobserve() {} disconnect() {} takeRecords() { return [] } })
  def(win, 'ResizeObserver', class ResizeObserver { constructor(cb) { this.cb = cb } observe() {} unobserve() {} disconnect() {} })
  win.requestIdleCallback = nativize(function requestIdleCallback(cb) { return setTimeout(() => cb({ didTimeout: false, timeRemaining: () => 50 }), 30) }, 'requestIdleCallback')
  win.open = nativize(function open() { return null }, 'open')
  def(win, 'crypto', nodeCrypto.webcrypto)
  win.WebAssembly = WebAssembly
  for (const g of ['Response', 'Headers', 'Request', 'FormData', 'TextEncoder', 'TextDecoder', 'TextEncoderStream', 'TextDecoderStream', 'ReadableStream', 'WritableStream', 'TransformStream', 'AbortController', 'AbortSignal', 'Blob', 'File', 'URL', 'URLSearchParams', 'queueMicrotask', 'structuredClone', 'reportError', 'performance', 'crypto', 'MessageChannel', 'MessagePort', 'MessageEvent', 'BroadcastChannel', 'performance', 'Crypto', 'SubtleCrypto', 'AlgorithmIdentifier']) {
    try { if (win[g] === undefined && globalThis[g] !== undefined) def(win, g, globalThis[g]) } catch (e) {}
  }
  if (nav && nav.serviceWorker === undefined) {
    try { Object.defineProperty(nav, 'serviceWorker', { value: { register: nativize(function () { return Promise.reject(new Error('unsupported')) }, 'register'), getRegistrations: nativize(function () { return Promise.resolve([]) }, 'getRegistrations'), addEventListener: function () {}, removeEventListener: function () {}, controller: null, ready: Promise.resolve({}) }, configurable: true }) } catch (e) {}
  }
  win.fetch = nativize(async function fetch(input, init) {
    init = init || {}
    let url = typeof input === 'string' ? input : (input && input.url)
    const fetchMethod = (init.method || (input && input.method) || 'GET').toUpperCase()
    url = new URL(url, win.location.href).href
    ctx.log('info', 'fetch ' + fetchMethod + ' url=' + String(url).slice(0, 140) + ' childloc=' + String(win.location.href).slice(0, 150))
    const method = fetchMethod
    const headers = {}
    const collectHeaders = (h) => {
      if (!h) return
      if (typeof h.forEach === 'function') { h.forEach((v, k) => { headers[k.toLowerCase()] = v }) } else if (typeof h === 'object') { for (const [k, v] of Object.entries(h)) headers[k.toLowerCase()] = v }
    }
    collectHeaders(input && input.headers)
    collectHeaders(init.headers)
    let bodyText = null
    if (init.body != null) {
      const b = init.body
      if (typeof b === 'string') bodyText = b
      else if (b instanceof win.URLSearchParams || (globalThis.URLSearchParams && b instanceof globalThis.URLSearchParams)) { bodyText = b.toString(); headers['content-type'] = headers['content-type'] || 'application/x-www-form-urlencoded;charset=UTF-8' }
      else if (typeof b === 'object' && b !== null && b.byteLength !== undefined) bodyText = Buffer.from(b).toString('utf8')
      else if (typeof b === 'object' && b !== null && typeof b.text === 'function') bodyText = await b.text()
      else if (typeof b === 'object' && b !== null) bodyText = JSON.stringify(b)
      else bodyText = String(b)
    }
    if (!headers['accept']) headers['accept'] = '*/*'
    if (!headers['content-type'] && typeof bodyText === 'string' && bodyText.length >= 0 && init.body != null) headers['content-type'] = 'text/plain;charset=UTF-8'
    const hasRef2 = Object.keys(headers).some((k) => k.toLowerCase() === 'referer')
    const hasOrg2 = Object.keys(headers).some((k) => k.toLowerCase() === 'origin')
    if (hasRef2) ctx.log('info', 'fetch caller-set referer=' + String(headers[Object.keys(headers).find((k) => k.toLowerCase() === 'referer')]).slice(0, 160))
    try {
      if (!hasRef2) headers['referer'] = win.location.href
      const ro = originOf(win.location.href)
      if (ro && ro !== 'null' && !hasOrg2) headers['origin'] = ro
    } catch (e) {}
    const r = await ctx.rpc('http', { url, method, kind: 'fetch', headers, body_text: bodyText })
    ctx.syncCookies(r)
    try { if (ctx.captureRequestBody) ctx.captureRequestBody(url, bodyText) } catch (e) {}
    try {
      if (/\/verify\/|proverka|siteverify/.test(String(url))) {
        const rb = Buffer.from(r.body_b64 || '', 'base64').toString('utf8')
        ctx.log('info', 'verify response ' + r.status + ' url=' + String(url).slice(0, 90) + ' body=' + rb.slice(0, 220))
      }
    } catch (e) {}
    const h = {}
    for (const [k, v] of (r.headers || [])) if (k.toLowerCase() !== 'set-cookie' && k.toLowerCase() !== 'content-encoding') h[k] = v
    const buf = Buffer.from(r.body_b64 || '', 'base64')
    const resp = new Response(buf, { status: r.status, headers: h })
    try { Object.defineProperty(resp, 'url', { value: r.final_url || url }) } catch (e) {}
    return resp
  }, 'fetch')
  const FORBIDDEN_XHR_HEADERS = new Set(['accept-charset', 'accept-encoding', 'access-control-request-headers', 'access-control-request-method', 'connection', 'content-length', 'cookie', 'cookie2', 'date', 'dnt', 'expect', 'host', 'keep-alive', 'origin', 'referer', 'set-cookie', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'via'])
  class FakeXMLHttpRequest {
    constructor() {
      this.readyState = 0; this.status = 0; this.statusText = ''; this.responseText = ''; this.response = ''; this.responseType = ''; this.responseURL = ''; this.responseXML = null
      this.withCredentials = false; this.timeout = 0; this.ontimeout = null; this.onload = null; this.onerror = null; this.onabort = null; this.onprogress = null; this.onreadystatechange = null
      this.upload = { addEventListener: function () {}, removeEventListener: function () {}, onload: null, onerror: null }
      this._ls = {}; this._headers = {}; this._respHeaders = ''; this._url = null; this._method = null; this._aborted = false
    }
    addEventListener(t, f) { (this._ls[t] = this._ls[t] || []).push(f) }
    removeEventListener() {}
    dispatchEvent() { return false }
    open(method, url, async) {
      if (async === false) throw new win.DOMException('synchronous XHR is not supported', 'NotSupportedError')
      this._method = String(method || 'GET').toUpperCase()
      this._url = new URL(String(url), win.location.href).href
      this._readyStateChange(1)
    }
    setRequestHeader(k, v) {
      const kk = String(k).toLowerCase()
      if (FORBIDDEN_XHR_HEADERS.has(kk)) return
      this._headers[String(k)] = String(v)
    }
    getAllResponseHeaders() { return this._respHeaders }
    getResponseHeader(k) {
      const line = this._respHeaders.split('\r\n').find((l) => l.toLowerCase().startsWith(String(k).toLowerCase() + ':'))
      return line ? line.slice(line.indexOf(':') + 2) : null
    }
    abort() { this._aborted = true }
    overrideMimeType() {}
    _readyStateChange(s) { this.readyState = s; if (this.onreadystatechange) try { this.onreadystatechange(new win.Event('readystatechange')) } catch (e) {} (this._ls.readystatechange || []).forEach((f) => { try { f(new win.Event('readystatechange')) } catch (e) {} }) }
    _fire(name, payload) {
      const ev = new win.Event(name)
      Object.defineProperty(ev, 'type', { value: name })
      if (this['on' + name]) try { this['on' + name](payload || ev) } catch (e) {}
      (this._ls[name] || []).forEach((f) => { try { f(payload || ev) } catch (e) {} })
    }
    send(body) {
      const url = this._url
      if (!url) return
      let bodyText = null
      if (body != null) {
        if (typeof body === 'string') bodyText = body
        else if (typeof body === 'object' && body.byteLength !== undefined) bodyText = Buffer.from(body).toString('utf8')
        else bodyText = String(body)
      }
      ctx.log('info', 'XHR send ' + this._method + ' url=' + String(url).slice(0, 140) + ' childloc=' + String(win.location.href).slice(0, 150) + ' bodylen=' + (bodyText ? bodyText.length : 0) + ' hdrs=' + (function () { try { return JSON.stringify(this._headers).slice(0, 160) } catch (e) { return '?' } }).call(this))
      const headers = Object.assign({}, this._headers)
      if (!Object.keys(headers).some((k) => k.toLowerCase() === 'accept')) headers['accept'] = '*/*'
      if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type') && bodyText != null && typeof bodyText === 'string') headers['content-type'] = 'text/plain;charset=UTF-8'
      const hasReferer = Object.keys(headers).some((k) => k.toLowerCase() === 'referer')
      const hasOrigin = Object.keys(headers).some((k) => k.toLowerCase() === 'origin')
      if (hasReferer) ctx.log('info', 'XHR caller-set referer=' + String(headers[Object.keys(headers).find((k) => k.toLowerCase() === 'referer')]).slice(0, 160))
      try {
        if (!hasReferer) headers['referer'] = win.location.href
        const ro = originOf(win.location.href)
        if (ro && ro !== 'null' && !hasOrigin) headers['origin'] = ro
      } catch (e) {}
      ctx.rpc('http', { url, method: this._method, kind: 'xhr', headers, body_text: bodyText }).then((r) => {
        if (this._aborted) return
        try { if (ctx.captureRequestBody) ctx.captureRequestBody(url, bodyText) } catch (e) {}
        ctx.syncCookies(r)
        this.status = r.status
        this.statusText = r.http_status_text || ''
        this.responseURL = r.final_url || url
        this._respHeaders = (r.headers || []).filter(([k]) => k.toLowerCase() !== 'set-cookie' && k.toLowerCase() !== 'content-encoding').map(([k, v]) => `${k}: ${v}`).join('\r\n')
        const buf = Buffer.from(r.body_b64 || '', 'base64')
        this.responseText = buf.toString('utf8')
        if (this.responseType === 'json') { try { this.response = JSON.parse(this.responseText) } catch (e) { this.response = null } }
        else if (this.responseType === 'arraybuffer') this.response = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
        else if (this.responseType === 'blob') this.response = new win.Blob([buf])
        else this.response = this.responseText
        this._readyStateChange(2); this._readyStateChange(3); this._readyStateChange(4)
        this._fire('load')
        this._fire('loadend')
      }).catch(() => {
        if (this._aborted) return
        this._fire('error'); this._fire('loadend')
      })
      this._readyStateChange(2)
    }
  }
  win.XMLHttpRequest = FakeXMLHttpRequest
  class CfzBlob {
    constructor(parts, options) {
      const pts = []
      let size = 0
      for (const p of (parts || [])) {
        if (p === undefined || p === null) continue
        if (typeof p === 'string') { pts.push({ t: 's', v: p }); size += p.length }
        else if (p instanceof CfzBlob) { pts.push({ t: 'b', v: p }); size += p.size }
        else if (p instanceof ArrayBuffer) { const u8 = new Uint8Array(p); pts.push({ t: 'u', v: u8 }); size += u8.length }
        else if (ArrayBuffer.isView(p)) { const u8 = new Uint8Array(p.buffer, p.byteOffset, p.byteLength); pts.push({ t: 'u', v: u8 }); size += u8.length }
        else if (typeof Buffer !== 'undefined' && p instanceof Buffer) { const u8 = new Uint8Array(p); pts.push({ t: 'u', v: u8 }); size += u8.length }
        else { const s = String(p); pts.push({ t: 's', v: s }); size += s.length }
      }
      this.__cfzParts = pts
      this.size = size
      this.type = (options && options.type) ? String(options.type) : ''
    }
    text() { return Promise.resolve(CfzBlob.concatText(this.__cfzParts)) }
    arrayBuffer() { const u8 = CfzBlob.concatBytes(this.__cfzParts); const ab = u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength); return Promise.resolve(ab) }
    stream() { return null }
    slice(start, end, contentType) {
      const all = CfzBlob.concatBytes(this.__cfzParts)
      const s = Math.max(0, start === undefined ? 0 : (start | 0))
      const e = Math.min(all.length, end === undefined ? all.length : (end | 0))
      const sub = all.slice(s, Math.max(s, e))
      return new CfzBlob([sub], { type: contentType || this.type })
    }
    toString() { return '[object Blob]' }
  }
  CfzBlob.concatText = (pts) => pts.map((p) => p.t === 's' ? p.v : (p.t === 'b' ? CfzBlob.concatText(p.v.__cfzParts) : Buffer.from(p.v).toString('utf8'))).join('')
  CfzBlob.concatBytes = (pts) => {
    const chunks = []
    for (const p of pts) {
      if (p.t === 's') chunks.push(Buffer.from(p.v, 'utf8'))
      else if (p.t === 'b') chunks.push(CfzBlob.concatBytes(p.v.__cfzParts))
      else chunks.push(Buffer.from(p.v))
    }
    return Buffer.concat(chunks)
  }
  const blobSourceSync = (blob) => {
    if (!blob) return null
    if (blob.__cfzParts) return CfzBlob.concatText(blob.__cfzParts)
    return null
  }
  win.Blob = CfzBlob
  const origCreateObjectURL = win.URL && win.URL.createObjectURL
  win.URL.createObjectURL = nativize(function createObjectURL(blob) {
    const u = 'blob:' + originOf(win.location.href) + '/' + (ctx.blobSeq++)
    ctx.blobUrls.set(u, blob)
    let srcLen = null
    try { const s = blobSourceSync(blob); if (s != null) { ctx.blobSrc.set(u, s); srcLen = s.length } } catch (e) {}
    ctx.log('info', 'createObjectURL ' + u.slice(0, 60) + ' size=' + (blob && blob.size !== undefined ? blob.size : '?') + ' srcLen=' + srcLen + ' registryKeys=' + ctx.blobSrc.size)
    return u
  }, 'createObjectURL')
  win.URL.revokeObjectURL = nativize(function revokeObjectURL(u) { ctx.blobUrls.delete(u); ctx.blobSrc.delete(u) }, 'revokeObjectURL')
  const deepClone = (d) => {
    if (d === null || typeof d !== 'object') return d
    try { return structuredClone(d) } catch (e) {}
    try { return JSON.parse(JSON.stringify(d)) } catch (e) {}
    ctx.log('warn', 'Worker payload not cloneable, passing by reference')
    return d
  }
  class FakeWorker {
    constructor(url) {
      this.onmessage = null; this.onerror = null; this._ls = {}; this._q = []; this._inner = null; this._terminated = false
      this._born = Date.now(); this._loaded = false; this._outq = []; this._outScheduled = false; this._inq = []; this._inScheduled = false
      const u0 = String(url)
      const wtag = u0.slice(0, 80)
      ctx.log('info', 'Worker construct: ' + wtag + ' blobSrcKeys=' + (u0.startsWith('blob:') ? ctx.blobSrc.size : 'n/a'))
      const fail = (msg) => {
        ctx.log('warn', 'Worker error: ' + String(msg).slice(0, 220) + ' :: ' + wtag)
        if (this.onerror) { try { this.onerror({ message: String(msg), type: 'error', target: this }) } catch (e) {} }
      }
      const watchdog = setTimeout(() => {
        if (!this._loaded && !this._terminated) fail('worker-load-timeout after 6s; blobSrcKeys=' + ctx.blobSrc.size + ' keys=[' + [...ctx.blobSrc.keys()].slice(0, 4).join(',') + ']')
      }, 6000)
      if (watchdog.unref) watchdog.unref()
      Promise.resolve().then(async () => {
        if (this._terminated) { ctx.log('info', 'Worker terminated before init (age ' + (Date.now() - this._born) + 'ms): ' + wtag); return }
        let src = null
        const u = String(url)
        try {
          ctx.log('info', 'Worker init step0 u=' + u.slice(0, 70))
          if (u.startsWith('blob:')) {
            src = ctx.blobSrc.get(u) || null
            if (src != null) ctx.log('info', 'Worker init step-sync srcLen=' + src.length)
            else {
              const b = ctx.blobUrls.get(u)
              ctx.log('info', 'Worker init step-fallback blob=' + (b ? b.constructor && b.constructor.name : 'MISSING'))
              if (b && typeof b.text === 'function') src = await Promise.race([b.text(), new Promise((res) => setTimeout(() => res(null), 2000))])
              else if (b) src = String(b)
              ctx.log('info', 'Worker init step-fallback len=' + (src ? src.length : 'NULL'))
            }
          } else if (u.startsWith('data:')) src = Buffer.from((u.split(',')[1] || ''), 'base64').toString('utf8')
          else if (/^https?:/.test(u)) { const r = await ctx.rpc('http', { url: u, method: 'GET', kind: 'script', headers: {} }); src = Buffer.from(r.body_b64 || '', 'base64').toString('utf8') }
        } catch (e) { src = null; ctx.log('warn', 'Worker init threw: ' + String((e && e.message) || e) + ' :: ' + wtag) }
        if (this._terminated) { ctx.log('info', 'Worker terminated during init (age ' + (Date.now() - this._born) + 'ms): ' + wtag); return }
        if (!src) { fail('worker src missing: ' + wtag); return }
        this._loaded = true
        clearTimeout(watchdog)
        ctx.log('info', 'Worker src loaded len=' + src.length + ' :: ' + wtag)
        try { require('node:fs').mkdirSync('/tmp/cfz_probe', { recursive: true }); require('node:fs').writeFileSync('/tmp/cfz_probe/worker_' + Date.now() + '_' + Math.floor(Math.random() * 999) + '.js', src) } catch (e) {}
        const workerObj = this
        let navCopy = {}
        try {
          const navSrc = win.navigator
          for (const k of Object.getOwnPropertyNames(navSrc).concat(Object.getOwnPropertyNames(Object.getPrototypeOf(navSrc) || {}))) {
            try { const v = navSrc[k]; if (v !== undefined && typeof v !== 'function') navCopy[k] = v } catch (e) {}
          }
          for (const k of ['userAgent', 'platform', 'hardwareConcurrency', 'deviceMemory', 'language', 'languages', 'userAgentData', 'onLine', 'cookieEnabled', 'product', 'appVersion', 'vendor', 'webdriver']) {
            try { if (navCopy[k] === undefined && navSrc[k] !== undefined) navCopy[k] = navSrc[k] } catch (e) {}
          }
        } catch (e) { navCopy = { userAgent: profile.ua, hardwareConcurrency: profile.hardwareConcurrency, language: profile.languages[0], languages: profile.languages, platform: profile.platform } }
        let workerPerf = null
        let workerPerfClasses = null
        try {
          const hrStart = process.hrtime.bigint()
          const rawNow = () => Number(process.hrtime.bigint() - hrStart) / 1e6
          const perfWin = { performance: { now: rawNow }, Error }
          buildPerformance(perfWin, profile)
          workerPerf = perfWin.performance
          workerPerfClasses = { PerformanceEntry: perfWin.PerformanceEntry, PerformanceMark: perfWin.PerformanceMark, PerformanceMeasure: perfWin.PerformanceMeasure, PerformanceObserver: perfWin.PerformanceObserver }
          ctx.log('info', 'Worker own performance surface built timeOrigin=' + (workerPerf && workerPerf.timeOrigin))
        } catch (e) { ctx.log('warn', 'worker performance build failed: ' + String(e && e.message)); workerPerf = win.performance }
        const flushOut = () => {
          this._outScheduled = false
          const q = this._outq.splice(0)
          for (const item of q) {
            const ev = { data: item.clone, type: 'message', ports: null, target: workerObj, lastEventId: '', source: null, origin: originOf(win.location.href), isTrusted: true }
            ctx.log('info', 'Worker outer receipt: ' + item.head)
            if (workerObj.onmessage) { try { workerObj.onmessage(ev) } catch (e) { ctx.log('warn', 'Worker outer onmessage threw: ' + String((e && e.message) || e)) } }
            ;(workerObj._ls.message || []).forEach((f) => { try { f(ev) } catch (e) {} })
          }
        }
        const flushIn = () => {
          this._inScheduled = false
          const inner = this._inner
          if (!inner) return
          const q = this._inq.splice(0)
          for (const item of q) {
            const ev = { data: item.clone, type: 'message', ports: null, target: inner, lastEventId: '', source: null, origin: '', isTrusted: true }
            ctx.log('info', 'Worker incoming data: ' + item.head)
            let handled = false
            if (inner.onmessage) { handled = true; try { inner.onmessage(ev) } catch (e) { ctx.log('warn', 'Worker inner onmessage threw: ' + String((e && e.message) || e)) } }
            ;(inner._selfLs.message || []).forEach((f) => { handled = true; try { f(ev) } catch (e) {} })
            if (!handled) ctx.log('warn', 'Worker had no message handler (bare onmessage assignment missed self)')
          }
        }
        this._flushInRef = flushIn
        const self = {
          onmessage: null, onerror: null,
          _selfLs: {},
          postMessage: (d) => {
            const head = (function () { try { return JSON.stringify(d).slice(0, 140) } catch (e) { return String(d).slice(0, 140) } })()
            ctx.log('info', 'Worker self.postMessage: ' + head)
            workerObj._outq.push({ clone: deepClone(d), head })
            if (!workerObj._outScheduled) { workerObj._outScheduled = true; queueMicrotask(flushOut) }
          },
          addEventListener: (t, f) => { (self._selfLs[t] = self._selfLs[t] || []).push(f) },
          removeEventListener: () => {},
          close: () => {}, terminate: () => {}, importScripts: () => {},
          location: { href: u, origin: originOf(win.location.href), protocol: u.startsWith('blob:') ? 'blob:' : originOf(u) + ':', toString: () => u },
          navigator: navCopy,
          crypto: nodeCrypto.webcrypto,
          performance: workerPerf || win.performance,
          setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask,
          TextEncoder, TextDecoder, atob, btoa, WebAssembly,
          Blob: CfzBlob, URL, URLSearchParams,
          fetch: nativize(async function workerFetch(input, init) {
            init = init || {}
            let furl = typeof input === 'string' ? input : (input && input.url)
            furl = new URL(furl, u.startsWith('blob:') ? win.location.href : u).href
            const method = (init.method || 'GET').toUpperCase()
            const headers = {}
            const collect = (h) => { if (!h) return; if (typeof h.forEach === 'function') { h.forEach((v, k) => { headers[k.toLowerCase()] = v }) } else if (typeof h === 'object') { for (const [k, v] of Object.entries(h)) headers[k.toLowerCase()] = v } }
            collect(input && input.headers)
            collect(init.headers)
            let bodyText = null
            if (init.body != null) {
              const b = init.body
              if (typeof b === 'string') { bodyText = b; if (!headers['content-type']) headers['content-type'] = 'text/plain;charset=UTF-8' }
              else if (b instanceof win.URLSearchParams) { bodyText = b.toString(); if (!headers['content-type']) headers['content-type'] = 'application/x-www-form-urlencoded;charset=UTF-8' }
              else if (typeof b === 'object' && b !== null && typeof b.text === 'function') bodyText = await b.text()
              else bodyText = String(b)
            }
            if (!headers['accept']) headers['accept'] = '*/*'
            const r = await ctx.rpc('http', { url: furl, method, kind: 'fetch', headers, body_text: bodyText })
            ctx.syncCookies(r)
            const h = {}
            for (const [k, v] of (r.headers || [])) if (k.toLowerCase() !== 'set-cookie' && k.toLowerCase() !== 'content-encoding') h[k] = v
            return new Response(Buffer.from(r.body_b64 || '', 'base64'), { status: r.status, headers: h })
          }, 'fetch'),
        }
        if (workerPerfClasses) {
          try { self.PerformanceEntry = workerPerfClasses.PerformanceEntry; self.PerformanceMark = workerPerfClasses.PerformanceMark; self.PerformanceMeasure = workerPerfClasses.PerformanceMeasure; self.PerformanceObserver = workerPerfClasses.PerformanceObserver } catch (e) {}
        }
        this._inner = self
        this._flushInRef = flushIn
        let ran = false
        try { const fn = new Function('self', 'window', 'globalThis', 'with(self){\n' + src + '\n}'); fn(self, self, self); ran = true } catch (e) {
          if (!(e instanceof SyntaxError)) {
            ctx.log('error', 'Worker eval failed: ' + String((e && e.message) || e) + ' :: ' + wtag + ' stack=' + String((e && e.stack) || '').split('\n').slice(0, 4).join(' | '))
            if (this.onerror) { try { this.onerror({ message: String((e && e.message) || e), type: 'error', target: this }) } catch (e2) {} }
            ran = true
          }
        }
        if (!ran) {
          try { const fn2 = new Function('self', 'window', 'globalThis', src); fn2(self, self, self) } catch (e) {
            ctx.log('error', 'Worker eval failed: ' + String((e && e.message) || e) + ' :: ' + wtag + ' stack=' + String((e && e.stack) || '').split('\n').slice(0, 4).join(' | '))
            if (this.onerror) { try { this.onerror({ message: String((e && e.message) || e), type: 'error', target: this }) } catch (e2) {} }
          }
        }
        this._outScheduled = true
        queueMicrotask(flushOut)
        const q = this._q.splice(0)
        for (const d of q) workerObj.postMessageFromHost(d)
      })
    }
    postMessage(d) {
      const head = (function () { try { return JSON.stringify(d).slice(0, 100) } catch (e) { return String(d).slice(0, 100) } })()
      if (!this._inner || !this._loaded) {
        ctx.log('info', 'Worker postMessage queued (worker not ready): ' + head)
        this._q.push(d)
        return
      }
      this.postMessageFromHost(d)
    }
    postMessageFromHost(d) {
      const head = (function () { try { return JSON.stringify(d).slice(0, 100) } catch (e) { return String(d).slice(0, 100) } })()
      this._inq.push({ clone: deepClone(d), head })
      if (!this._inScheduled) {
        this._inScheduled = true
        const fin = this._flushInRef
        queueMicrotask(() => { if (fin) fin() })
      }
    }
    _deliver(d) { this.postMessageFromHost(d) }
    terminate() {
      const age = Date.now() - this._born
      const stack = String((new Error()).stack || '').split('\n').slice(1, 4).join(' | ')
      ctx.log('info', 'Worker terminate() age=' + age + 'ms loaded=' + this._loaded + ' caller=' + stack.slice(0, 200))
      this._terminated = true
    }
    addEventListener(t, f) { (this._ls[t] = this._ls[t] || []).push(f) }
    removeEventListener() {}
  }
  win.Worker = FakeWorker
  const origGBR = win.Element.prototype.getBoundingClientRect
  win.Element.prototype.getBoundingClientRect = nativize(function getBoundingClientRect() {
    const r = origGBR.call(this)
    if (r && (r.width || r.height)) return r
    const tag = this.tagName
    let w = 0, h = 0
    if (tag === 'IFRAME') { w = this.width || 300; h = this.height || 65 }
    else if (tag === 'INPUT' || tag === 'BUTTON' || tag === 'SELECT') { w = 24; h = 24 }
    else if (tag === 'TEXTAREA') { w = 250; h = 40 }
    const x = 8, y = 8
    return { x, y, left: x, top: y, right: x + w, bottom: y + h, width: w, height: h, toJSON: function () { return this } }
  }, 'getBoundingClientRect')
  const doc = win.document
  win.__cfzShadowRoots = []
  if (win.Element && win.Element.prototype.attachShadow) {
    const origAttachShadow = win.Element.prototype.attachShadow
    win.Element.prototype.attachShadow = nativize(function attachShadow(init) {
      let root
      try {
        root = origAttachShadow.call(this, init)
      } catch (e) {
        root = win.document.createElement('div')
        Object.defineProperty(root, 'host', { value: this, configurable: true })
        Object.defineProperty(root, 'mode', { value: (init && init.mode) || 'open', configurable: true })
        Object.defineProperty(root, 'delegatesFocus', { value: !!(init && init.delegatesFocus), configurable: true })
      }
      this.__cfzShadowRoot = root
      try { win.__cfzShadowRoots.push(root) } catch (e) {}
      ctx.log('info', 'attachShadow on <' + (this.tagName || '?') + ' class=' + (this.className || '') + ' id=' + (this.id || '') + '> mode=' + ((init && init.mode) || 'open'))
      return root
    }, 'attachShadow')
    try {
      Object.defineProperty(win.Element.prototype, 'shadowRoot', {
        get: nativize(function shadowRoot() { return (this.__cfzShadowRoot && this.__cfzShadowRoot.mode === 'open') ? this.__cfzShadowRoot : null }, 'get shadowRoot'),
        configurable: true,
      })
    } catch (e) {}
  } else if (win.Element) {
    win.Element.prototype.attachShadow = nativize(function attachShadow(init) {
      const root = win.document.createElement('div')
      Object.defineProperty(root, 'host', { value: this, configurable: true })
      Object.defineProperty(root, 'mode', { value: (init && init.mode) || 'open', configurable: true })
      Object.defineProperty(root, 'delegatesFocus', { value: !!(init && init.delegatesFocus), configurable: true })
      this.__cfzShadowRoot = root
      win.__cfzShadowRoots.push(root)
      return root
    }, 'attachShadow')
  }
  defGetter(doc, 'visibilityState', () => 'visible')
  defGetter(doc, 'hidden', () => false)
  doc.hasFocus = nativize(function hasFocus() { return true }, 'hasFocus')
  doc.elementFromPoint = nativize(function elementFromPoint() { return null }, 'elementFromPoint')
  if (win.Element && win.Element.prototype) {
    if (!win.Element.prototype.animate) win.Element.prototype.animate = nativize(function animate() { return { finished: Promise.resolve(), cancel: function () {}, finish: function () {}, pause: function () {}, play: function () {}, addEventListener: function () {}, removeEventListener: function () {} } }, 'animate')
    if (!win.Element.prototype.scrollIntoView) win.Element.prototype.scrollIntoView = nativize(function scrollIntoView() {}, 'scrollIntoView')
    if (!win.Element.prototype.scrollBy) win.Element.prototype.scrollBy = nativize(function scrollBy() {}, 'scrollBy')
    if (!win.Element.prototype.scroll) win.Element.prototype.scroll = nativize(function scroll() {}, 'scroll')
  }
  if (win.HTMLElement && win.HTMLElement.prototype) {
    if (!win.HTMLElement.prototype.scrollIntoView) win.HTMLElement.prototype.scrollIntoView = nativize(function scrollIntoView() {}, 'scrollIntoView')
    if (!win.HTMLElement.prototype.click) win.HTMLElement.prototype.click = nativize(function click() {}, 'click')
  }
  win.focus = nativize(function focus() {}, 'focus')
  win.blur = nativize(function blur() {}, 'blur')
  if (win.performance) {
    if (!win.performance.getEntries) win.performance.getEntries = nativize(function getEntries() { return [] }, 'getEntries')
    if (!win.performance.getEntriesByType) win.performance.getEntriesByType = nativize(function getEntriesByType() { return [] }, 'getEntriesByType')
    if (!win.performance.getEntriesByName) win.performance.getEntriesByName = nativize(function getEntriesByName() { return [] }, 'getEntriesByName')
    if (!win.performance.timeOrigin) { try { win.performance.timeOrigin = Date.now() } catch (e) {} }
  }
  defGetter(doc, 'fonts', () => ({ check: nativize(function check() { return true }, 'check'), ready: Promise.resolve({}), status: 'loaded', add: function () {}, delete: function () {}, forEach: function () {}, size: 0, onloadingdone: null }))
  try {
    const HIDE_RE = /env\.js$|shim\.js$|rpc\.js$|node_modules|\/shim\/|internal\/|\/home\/|\.venv/
    win.Error.prepareStackTrace = function (error, frames) {
      const lines = [String((error && error.name) || 'Error') + ((error && error.message) ? ': ' + error.message : '')]
      for (const f of frames) {
        let fn = '', file = '', line = 0, col = 0
        try { fn = f.getFunctionName() || f.getMethodName() || '' } catch (e) {}
        try { file = f.getFileName() || '' } catch (e) {}
        try { line = f.getLineNumber() || 0 } catch (e) {}
        try { col = f.getColumnNumber() || 0 } catch (e) {}
        if (HIDE_RE.test(file)) continue
        lines.push(fn ? ('    at ' + fn + ' (' + file + ':' + line + ':' + col + ')') : ('    at ' + file + ':' + line + ':' + col))
      }
      return lines.join('\n')
    }
    win.Error.captureStackTrace = nativize(function captureStackTrace(target, ctor) {
      const e = new win.Error()
      Object.defineProperty(target, 'stack', { value: e.stack, writable: true, configurable: true })
    }, 'captureStackTrace')
  } catch (e) {}
  try {
    const DT = win.Date
    const tzName = profile.tzDisplayName || 'Hong Kong Standard Time'
    const off = -profile.tzOffsetMinutes
    const sign = off >= 0 ? '+' : '-'
    const abs = Math.abs(off)
    const tzLabel = 'GMT' + sign + String(Math.floor(abs / 60)).padStart(2, '0') + String(abs % 60).padStart(2, '0')
    const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
    const p2 = (n) => String(n).padStart(2, '0')
    DT.prototype.getTimezoneOffset = nativize(function getTimezoneOffset() { return profile.tzOffsetMinutes }, 'getTimezoneOffset')
    const origToDateString = DT.prototype.toDateString
    DT.prototype.toString = nativize(function toString() {
      const t = this.getTime() + off * 60000
      const d = new DT(t)
      return DAYS[d.getUTCDay()] + ' ' + MONTHS[d.getUTCMonth()] + ' ' + p2(d.getUTCDate()) + ' ' + d.getUTCFullYear() + ' ' + p2(d.getUTCHours()) + ':' + p2(d.getUTCMinutes()) + ':' + p2(d.getUTCSeconds()) + ' ' + tzLabel + ' (' + tzName + ')'
    }, 'toString')
    DT.prototype.toTimeString = nativize(function toTimeString() {
      const t = this.getTime() + off * 60000
      const d = new DT(t)
      return p2(d.getUTCHours()) + ':' + p2(d.getUTCMinutes()) + ':' + p2(d.getUTCSeconds()) + ' ' + tzLabel + ' (' + tzName + ')'
    }, 'toTimeString')
    if (win.Intl && win.Intl.DateTimeFormat) {
      const Orig = win.Intl.DateTimeFormat
      const Patched = new Proxy(Orig, {
        construct(Target, args) {
          const inst = new Target(...args)
          Object.defineProperty(inst, 'resolvedOptions', { value: function () { const o = Target.prototype.resolvedOptions.call(this); o.timeZone = profile.timezone; return o } })
          return inst
        },
        apply(Target, thisArg, args) {
          return new Patched(...args)
        },
      })
      win.Intl.DateTimeFormat = Patched
    }
  } catch (e) {}
  if (win.HTMLCanvasElement) {
    const proto = win.HTMLCanvasElement.prototype
    const origGetCtx = proto.getContext
    const ctxCache = new WeakMap()
    const bridgeProto = (target, klass) => {
      try {
        if (!target || !klass) return target
        const oldProto = Object.getPrototypeOf(target)
        const bridge = Object.create(klass.prototype)
        let p = oldProto
        const seen = new Set()
        while (p && p !== Object.prototype && !seen.has(p)) {
          seen.add(p)
          for (const k of Object.getOwnPropertyNames(p)) {
            if (k === 'constructor') continue
            try { if (!(k in bridge)) Object.defineProperty(bridge, k, Object.getOwnPropertyDescriptor(p, k)) } catch (e) {}
          }
          p = Object.getPrototypeOf(p)
        }
        Object.setPrototypeOf(target, bridge)
      } catch (e) {}
      return target
    }
    const wrapImageData = (img) => {
      try {
        if (img && win.ImageData && !(img instanceof win.ImageData)) {
          const bridge = Object.create(win.ImageData.prototype)
          Object.setPrototypeOf(img, bridge)
          const op = Object.getPrototypeOf(bridge)
          for (const k of ['width', 'height', 'colorSpace']) {
            try { if (!(k in bridge)) Object.defineProperty(bridge, k, Object.getOwnPropertyDescriptor(win.ImageData.prototype, k) || { value: img[k], writable: true, configurable: true }) } catch (e) {}
          }
        }
      } catch (e) {}
      return img
    }
    proto.getContext = nativize(function getContext(type, attrs) {
      const t = String(type || '').toLowerCase()
      if (t === '2d') {
        const c = ctxCache.get(this) || {}
        if (c['2d']) return c['2d']
        let ctx = null
        try { ctx = origGetCtx.call(this, '2d', attrs) } catch (e) { ctx = null }
        if (!ctx) {
          try { ctx = createCanvas(this.width || 300, this.height || 150).getContext('2d') } catch (e) { ctx = null }
        }
        if (ctx) {
          bridgeProto(ctx, win.CanvasRenderingContext2D)
          try {
            const origGID = ctx.getImageData
            ctx.getImageData = nativize(function getImageData() { return wrapImageData(origGID.apply(ctx, arguments)) }, 'getImageData')
          } catch (e) {}
          c['2d'] = ctx
          ctxCache.set(this, c)
        }
        return ctx
      }
      if (t === 'webgl' || t === 'experimental-webgl' || t === 'webgl2') {
        const c = ctxCache.get(this) || {}
        if (c[t]) return c[t]
        const gl = makeWebGLContext(win, this, profile)
        c[t] = gl
        ctxCache.set(this, c)
        return gl
      }
      return null
    }, 'getContext')
  }
  const loc = win.location
  const navTarget = { _url: loc.href }
  try { ctx.log('info', 'loc override initial url=' + String(navTarget._url).slice(0, 170)) } catch (e) {}
  const locObj = {}
  const syncLoc = () => {
    const u = new URL(navTarget._url)
    Object.defineProperty(locObj, 'href', { get: () => navTarget._url, set: (v) => { try { ctx.log('warn', 'location.href set -> ' + String(v).slice(0, 170)) } catch (e) {}; if (navTarget._url !== String(v)) { navTarget._url = String(v); syncLoc() } ; if (ctx.onNavigate) ctx.onNavigate(String(v), 'href', win); return true }, configurable: true })
    Object.defineProperty(locObj, 'protocol', { get: () => u.protocol, configurable: true })
    Object.defineProperty(locObj, 'host', { get: () => u.host, configurable: true })
    Object.defineProperty(locObj, 'hostname', { get: () => u.hostname, configurable: true })
    Object.defineProperty(locObj, 'port', { get: () => u.port, configurable: true })
    Object.defineProperty(locObj, 'pathname', { get: () => u.pathname, configurable: true })
    Object.defineProperty(locObj, 'search', { get: () => u.search, configurable: true })
    Object.defineProperty(locObj, 'hash', { get: () => u.hash, set: (v) => { const nu = new URL(String(v), navTarget._url); navTarget._url = nu.href; syncLoc() }, configurable: true })
    Object.defineProperty(locObj, 'origin', { get: () => u.origin, configurable: true })
    locObj.assign = nativize(function assign(u) { if (ctx.onNavigate) ctx.onNavigate(String(u), 'assign', win) }, 'assign')
    locObj.replace = nativize(function replace(u) { if (ctx.onNavigate) ctx.onNavigate(String(u), 'replace', win) }, 'replace')
    locObj.reload = nativize(function reload() { if (ctx.onNavigate) ctx.onNavigate(navTarget._url, 'reload', win) }, 'reload')
    locObj.toString = nativize(function toString() { return navTarget._url }, 'toString')
  }
  syncLoc()
  try { Object.defineProperty(win, 'location', { configurable: true, get: () => locObj }) } catch (e) {}
  try { Object.defineProperty(doc, 'location', { configurable: true, get: () => locObj }) } catch (e) {}
  win.addEventListener('error', (ev) => {
    const msg = (ev && (ev.message || (ev.error && ev.error.message))) || 'error'
    ctx.log('warn', 'window error: ' + msg)
    try {
      const m = /Error:\s*(\d{6})/.test(String(msg)) ? String(msg).match(/Error:\s*(\d{6})/) : null
      if (m && !ctx.widgetFails) ctx.widgetFails = []
      if (m) ctx.widgetFails.push({ code: m[1], event: 'hung_error', at: Date.now(), from: originOf(win.location.href) })
    } catch (e) {}
  })
  try {
    const OrigPromise = win.Promise
    class TracedPromise extends OrigPromise {
      constructor(executor) {
        super((resolve, reject) => {
          try {
            executor(resolve, (err) => {
              try {
                if (err && err.message) ctx.log('warn', 'promise rejected: ' + String(err.message).slice(0, 180) + ' ||| ' + String(err.stack || '').split('\n').slice(0, 5).join(' | '))
              } catch (e) {}
              reject(err)
            })
          } catch (e) { throw e }
        })
      }
      static get [Symbol.species]() { return OrigPromise }
    }
    for (const m of ['all', 'allSettled', 'race', 'any', 'resolve', 'reject', 'withResolvers']) {
      try { TracedPromise[m] = OrigPromise[m] } catch (e) {}
    }
    win.Promise = TracedPromise
  } catch (e) {}
  try {
    if (win.HTMLFormElement && win.HTMLFormElement.prototype.submit) {
      const origSubmit = win.HTMLFormElement.prototype.submit
      win.HTMLFormElement.prototype.submit = nativize(function submit() {
        if (ctx.onFormSubmit) { try { ctx.onFormSubmit(this, win) } catch (e) {} ; return }
        return origSubmit.call(this)
      }, 'submit')
      if (win.HTMLFormElement.prototype.requestSubmit) {
        const origRS = win.HTMLFormElement.prototype.requestSubmit
        win.HTMLFormElement.prototype.requestSubmit = nativize(function requestSubmit() {
          if (ctx.onFormSubmit) { try { ctx.onFormSubmit(this, win) } catch (e) {} ; return }
          return origRS.apply(this, arguments)
        }, 'requestSubmit')
      }
    }
  } catch (e) {}
  try {
    win.document.addEventListener('submit', (ev) => {
      const form = ev && ev.target
      if (form && form.tagName === 'FORM' && ctx.onFormSubmit) {
        ev.preventDefault()
        try { ctx.onFormSubmit(form, win) } catch (e) {}
      }
    }, true)
  } catch (e) {}
  try {
    ctx.captureRequestBody = (url, bodyText) => {
      try {
        if (!bodyText || typeof bodyText !== 'string' || bodyText.length < 30 || bodyText.length > 100000) return
        const tm = bodyText.match(/"token"\s*:\s*"([^"]{30,})"/)
        if (tm && tm[1] && tm[1] !== 'XXXX.DUMMY.TOKEN.XXXX') {
          if (!ctx.completeTokens) ctx.completeTokens = []
          if (!ctx.completeTokens.some((x) => x.token === tm[1])) {
            ctx.completeTokens.push({ token: tm[1], event: 'request_body', origin: String(url || '').slice(0, 60), at: Date.now() })
            ctx.log('info', 'token captured from request body: len=' + tm[1].length + ' url=' + String(url).slice(0, 90))
          }
        }
      } catch (e) {}
    }
  } catch (e) {}
  try {
    ctx.captureRequestBody = ctx.captureRequestBody || (() => {})
  } catch (e) {}
  try {
    const origST = win.setTimeout
    const wrapCb = (label, fn) => function (...a) {
      try { return fn.apply(this, a) } catch (e) {
        const stack = String((e && e.stack) || '').split('\n').slice(0, 6).join(' | ')
        ctx.log('error', label + ' threw: ' + String((e && e.message) || e).slice(0, 200) + ' ||| ' + stack)
        throw e
      }
    }
    win.setTimeout = nativize(function setTimeout(fn, ms) {
      if (typeof fn === 'function') return origST.call(win, wrapCb('setTimeout', fn), ms, ...Array.from(arguments).slice(2))
      return origST.call(win, fn, ms, ...Array.from(arguments).slice(2))
    }, 'setTimeout')
    if (win.setInterval) {
      const origIV = win.setInterval
      win.setInterval = nativize(function setInterval(fn, ms) {
        if (typeof fn === 'function') return origIV.call(win, wrapCb('setInterval', fn), ms, ...Array.from(arguments).slice(2))
        return origIV.call(win, fn, ms, ...Array.from(arguments).slice(2))
      }, 'setInterval')
    }
  } catch (e) {}
  try {
    win.addEventListener('message', (ev) => {
      let data = ''
      try { data = JSON.stringify(ev.data) } catch (e) { data = String(ev.data) }
      const src = ev.source ? (ev.source === win.parent ? 'parent' : (ev.source === win ? 'self' : 'other')) : 'null'
      ctx.log('info', 'winmsg[' + originOf(win.location.href) + '] origin=' + ev.origin + ' src=' + src + ' data=' + (data || '').slice(0, 3600))
      try {
        const d = ev.data
        if (d && typeof d === 'object' && (d.event === 'fail' || d.event === 'timeout') && d.code !== undefined) {
          if (!ctx.widgetFails) ctx.widgetFails = []
          ctx.widgetFails.push({ code: String(d.code), event: String(d.event), at: Date.now(), from: originOf(win.location.href) })
        }
      } catch (e) {}
    })
  } catch (e) {}
  if (process.env.CFZ_PROBE) {
    try {
      const fsx = require('node:fs')
      const HEXNAME = /^_[0-9a-f]{20,32}$/
      const wrapped = new WeakSet()
      const dumpDir = '/tmp/cfz_probe'
      fsx.mkdirSync(dumpDir, { recursive: true })
      const dumpOnce = (tag, content) => {
        try {
          const n = fsx.readdirSync(dumpDir).length
          fsx.writeFileSync(dumpDir + '/' + String(n).padStart(4, '0') + '_' + tag + '.txt', content)
        } catch (e) {}
      }
      win.__cfzProbe = () => {
        for (const k of Object.getOwnPropertyNames(win)) {
          if (!HEXNAME.test(k)) continue
          let v
          try { v = win[k] } catch (e) { continue }
          if (typeof v !== 'function' || wrapped.has(v) || v.__cfzWrapped) continue
          try { v.__cfzWrapped = true } catch (e) {}
          wrapped.add(v)
          const orig = v
          const wv = function (...args) {
            const r = orig.apply(this, args)
            try {
              if (typeof r === 'function') {
                const src = Function.prototype.toString.call(r)
                if (src.length > 150) {
                  dumpOnce('fn_' + k + '_' + src.length, '=== ' + k + ' args=' + args.length + ' argshead=' + args.slice(0, 3).map((a) => typeof a + ':' + String(a).slice(0, 60)).join(' , ') + '\n' + src)
                  ctx.log('info', 'probe fn ' + k + ' args=' + args.length + ' srclen=' + src.length)
                }
              } else if (r && typeof r === 'string' && r.length > 300) {
                dumpOnce('str_' + k + '_' + r.length, r)
              } else if (r && typeof r === 'object' && r) {
                try {
                  const j = JSON.stringify(r)
                  if (j && j.length > 200) dumpOnce('obj_' + k + '_' + j.length, j)
                } catch (e) {}
              }
            } catch (e) {}
            return r
          }
          try { Object.defineProperty(wv, 'name', { value: k, configurable: true }) } catch (e) {}
          try { Object.defineProperty(win, k, { value: wv, writable: true, configurable: true }) } catch (e) { try { win[k] = wv } catch (e2) {} }
        }
      }
      const piv = setInterval(() => { try { win.__cfzProbe() } catch (e) {} }, 100)
      setTimeout(() => { try { clearInterval(piv) } catch (e) {} }, 20000)
    } catch (e) {}
  }
  try {
    let current = win._cf_chl_opt
    Object.defineProperty(win, '_cf_chl_opt', {
      configurable: true,
      get() { return current },
      set(v) {
        if (v && typeof v === 'object' && ctx.log) {
          const px = new Proxy(v, {
            get(t, prop) {
              const val = t[prop]
              if (typeof val === 'undefined' && typeof prop === 'string' && prop.startsWith('_')) {
                ctx.log('warn', '_cf_chl_opt MISSING prop read: ' + prop)
              }
              return val
            },
            set(t, prop, val) {
              if (typeof prop === 'string' && prop.startsWith('_')) {
                ctx.log('info', '_cf_chl_opt set: ' + prop + ' = ' + (typeof val === 'object' ? (val && val.constructor && val.constructor.name) || 'obj' : String(val).slice(0, 60)))
              }
              t[prop] = val
              return true
            },
          })
          current = px
          return
        }
        current = v
      },
    })
  } catch (e) {}
  return { trustedClickSequence, win }
}

module.exports = { buildEnv, nativize, makeBridgeRegistry, trustedClickSequence, originOf, patchToStringRealm }
