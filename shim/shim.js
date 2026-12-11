'use strict'
const fs = require('node:fs')
const path = require('node:path')
const notImplModule = require('jsdom/lib/jsdom/browser/not-implemented.js')
const origNotImpl = notImplModule.notImplemented
const NAV_RE = /navigation|reload|javascript/
notImplModule.notImplemented = function (window, message) {
  try {
    if (window && NAV_RE.test(String(message || ''))) {
      const href = String((window.location && window.location.href) || '')
      if (ctx.onNavigate) { ctx.onNavigate(href, 'notimplemented', window); return }
      const el = ctx.iframeByWin && ctx.iframeByWin.get(window)
      if (el && typeof ctx.revirtualize === 'function') { ctx.revirtualize(el, el.__cfzSrc || href); return }
    }
  } catch (e) {}
  return origNotImpl(window, message)
}
const { JSDOM, VirtualConsole, CookieJar, requestInterceptor } = require('jsdom')
const { buildEnv, makeBridgeRegistry, nativize } = require('./env.js')
const rpc = require('./rpc.js')

const DUMMY_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX'
const CHALLENGE_MARKERS = ['Just a moment', '_cf_chl_opt', 'cf-mitigated', 'cf-browser-verification', 'challenges.cloudflare.com']
const CHECKBOX_SELECTORS = ['input[type=checkbox]', '[role=checkbox]', 'label', 'button']
const IFRAME_SRC_RE = /(<iframe\b[^>]*?)\ssrc=/gi

const ctx = {
  profile: null, jar: new CookieJar(), blobUrls: new Map(), blobSrc: new Map(), blobSeq: 1,
  frames: [], windows: [], completeTokens: [],
  mainWin: null, mainHtml: '', mainUrl: '', onNavigate: null, navBusy: false, navCount: 0,
  interceptor: null, vc: null,
}
ctx.bridge = makeBridgeRegistry(ctx)

function log(level, msg, data) { rpc.log(level, msg, data) }

ctx.log = log
ctx.syncCookies = function (r) {
  for (const sc of (r && r.set_cookies) || []) {
    try { ctx.jar.setCookieSync(sc, r.final_url || r.url || ctx.mainUrl, { ignoreError: true }) } catch (e) {}
  }
}
ctx.rpc = rpc.call
ctx.revirtualize = function (el, src) {
  try {
    if (!el) return
    el.__cfzLoaded = false
    el.__cfzChild = null
    const url = String(src || el.__cfzSrc || '')
    if (!url) return
    setTimeout(() => { try { virtualLoad(el, url, el.__cfzParent) } catch (e) { log('warn', 'revirtualize failed: ' + String(e && e.message)) } }, 150)
  } catch (e) { log('warn', 'revirtualize error: ' + String(e && e.message)) }
}

function makeInterceptor() {
  return requestInterceptor(async (request, context) => {
    const url = request.url
    try {
      if (url.startsWith('data:')) {
        const m = /^data:([^,]*),(.*)$/.exec(url)
        const isB64 = m && m[1].endsWith(';base64')
        const raw = m ? m[2] : ''
        const body = isB64 ? Buffer.from(raw, 'base64') : Buffer.from(decodeURIComponent(raw), 'utf8')
        return new Response(body, { status: 200, headers: { 'content-type': (m && m[1].split(';')[0]) || 'text/plain' } })
      }
      if (url.startsWith('blob:')) {
        const s = ctx.blobSrc.get(url)
        if (s != null) return new Response(s, { status: 200, headers: { 'content-type': 'text/javascript' } })
        const b = ctx.blobUrls.get(url)
        const t = b ? await b.text() : ''
        return new Response(t, { status: 200, headers: { 'content-type': 'text/plain' } })
      }
      if (!/^https?:/i.test(url)) return new Response('', { status: 200 })
      const method = request.method
      const headers = {}
      if (request.headers && typeof request.headers.forEach === 'function') {
        request.headers.forEach((v, k) => { const kk = k.toLowerCase(); if (kk !== 'cookie') headers[kk] = v })
      }
      let body = null
      if (method !== 'GET' && method !== 'HEAD') { try { body = await request.text() } catch (e) { body = null } }
      const local = (context && context.element && context.element.localName) || ''
      let kind = 'fetch'
      if (local === 'script' || local === 'link') kind = 'script'
      else if (local === 'iframe' || local === 'frame' || local === 'embed' || local === 'object') kind = 'navigate'
      else if (local) kind = 'xhr'
      let vw = null
      try {
        vw = context && context.element && context.element.ownerDocument && context.element.ownerDocument.defaultView
      } catch (e) { vw = null }
      try {
        const refUrl = vw ? String(vw.location.href) : ctx.mainUrl
        if (refUrl && !headers['referer']) headers['referer'] = refUrl
      } catch (e) {}
      const t0r = Date.now()
      const r = await rpc.call('http', { url, method, kind, headers, body_text: body })
      const dtr = Date.now() - t0r
      try {
        if (process.env.CFZ_RESOURCE_TIMING === '1' && vw && typeof vw.__cfzPerfAddResource === 'function') {
          vw.__cfzPerfAddResource(String(url), local === 'script' ? 'script' : local === 'link' ? 'link' : (local || 'other'), vw.performance ? vw.performance.now() - dtr : dtr, dtr, Math.round((r.body_b64 || '').length * 0.75))
        }
      } catch (e) {}
      ctx.syncCookies(r)
      try {
        if (body && body.length > 30 && body.length < 100000) {
          const tm = body.match(/"token"\s*:\s*"([^"]{30,})"/)
          if (tm && tm[1] && tm[1] !== 'XXXX.DUMMY.TOKEN.XXXX') {
            if (!ctx.completeTokens.some((x) => x.token === tm[1])) {
              ctx.completeTokens.push({ token: tm[1], event: 'request_body', origin: originOf(url), at: Date.now() })
              log('info', 'token captured from request body: len=' + tm[1].length + ' url=' + String(url).slice(0, 90))
            }
          }
        }
      } catch (e) {}
      if (local === 'script') {
        try {
          const bodyText = Buffer.from(r.body_b64 || '', 'base64').toString('utf8')
          if (bodyText.length > 0 && bodyText.length < 600000 && /turnstile|challenges\.cloudflare\.com/.test(bodyText)) {
            const ms = bodyText.match(/0x[0-9A-Za-z_-]{20,28}/g) || []
            if (ms.length) {
              if (!ctx.harvestedSitekeys) ctx.harvestedSitekeys = []
              for (const k of ms) if (!ctx.harvestedSitekeys.includes(k)) ctx.harvestedSitekeys.push(k)
              log('info', 'sitekey harvested from script body: ' + ctx.harvestedSitekeys.slice(0, 4).join(','))
            }
          }
        } catch (e) {}
      }
      if (/challenges\.cloudflare\.com/.test(url) || url.includes('/cdn-cgi/challenge-platform')) {
        try {
          const fsx = require('node:fs')
          const dir = '/tmp/cfz_dump'
          fsx.mkdirSync(dir, { recursive: true })
          const n = fsx.readdirSync(dir).length
          fsx.writeFileSync(dir + '/body_' + n + '_' + String(url).split('/').slice(3, 8).join('_').slice(0, 60) + '.txt', Buffer.from(r.body_b64 || '', 'base64'))
          fsx.writeFileSync(dir + '/url_' + n + '.txt', url)
        } catch (e) {}
      }
      const h = {}
      for (const [k, v] of (r.headers || [])) {
        const kk = k.toLowerCase()
        if (kk !== 'set-cookie' && kk !== 'content-encoding' && kk !== 'content-length') h[k] = v
      }
      return new Response(Buffer.from(r.body_b64 || '', 'base64'), { status: r.status, headers: h })
    } catch (e) {
      log('warn', 'interceptor error ' + String(url).slice(0, 140) + ' : ' + String(e && e.message))
      return new Response('', { status: 502 })
    }
  })
}

async function virtualLoad(el, src, parentWin) {
  if (el.__cfzLoaded) return
  el.__cfzLoaded = true
  ctx.virtualLoadCount = (ctx.virtualLoadCount || 0) + 1
  try {
    log('info', 'virtual iframe load: ' + String(src).slice(0, 170))
    const hdrs = {}
    if (process.env.CFZ_SIMPLE_IFRAME_HEADERS !== '1') {
      try {
        const refUrl = parentWin ? String(parentWin.location.href) : ctx.mainUrl
        const pu = new URL(refUrl)
        hdrs['referer'] = pu.origin + '/'
        hdrs['sec-fetch-dest'] = 'iframe'
        hdrs['sec-fetch-mode'] = 'navigate'
        hdrs['sec-fetch-site'] = pu.host === new URL(String(src)).host ? 'same-origin' : 'cross-site'
        hdrs['accept-language'] = (ctx.profile && ctx.profile.languages && ctx.profile.languages[0] || 'en-US') + ',en;q=0.9'
        const cu = ctx.profile && ctx.profile.brands ? ctx.profile.brands.map((b) => '"' + b.brand + '";v="' + b.version + '"').join(', ') : '"Chromium";v="152", "Not?A_Brand";v="24", "Google Chrome";v="152"'
        hdrs['sec-ch-ua'] = cu
        hdrs['sec-ch-ua-mobile'] = '?0'
        hdrs['sec-ch-ua-platform'] = '"Windows"'
        hdrs['accept'] = 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7'
        hdrs['upgrade-insecure-requests'] = '1'
      } catch (e) {}
    }
    const r = await rpc.call('http', { url: String(src), method: 'GET', kind: 'navigate', headers: hdrs })
    ctx.syncCookies(r)
    try {
      const fsx = require('node:fs')
      const dir = '/tmp/cfz_dump'
      fsx.mkdirSync(dir, { recursive: true })
      const n = fsx.readdirSync(dir).length
      fsx.writeFileSync(dir + '/body_' + n + '_' + String(src).split('/').slice(3, 8).join('_').slice(0, 60) + '.txt', Buffer.from(r.body_b64 || '', 'base64'))
      fsx.writeFileSync(dir + '/url_' + n + '.txt', src)
    } catch (e) {}
    const html = Buffer.from(r.body_b64 || '', 'base64').toString('utf8')
    const childUrl = r.final_url || String(src)
    const child = buildWindow(html, childUrl, parentWin)
    el.__cfzChild = child.window
    el.__cfzParent = parentWin
    try { if (!ctx.iframeByWin) ctx.iframeByWin = new WeakMap(); ctx.iframeByWin.set(child.window, el) } catch (e) {}
    ctx.frames.push(child.window)
    try {
      Object.defineProperty(el, 'contentWindow', { configurable: true, get: () => ctx.bridge.getProxy(child.window, parentWin) })
      Object.defineProperty(el, 'contentDocument', { configurable: true, get: () => child.window.document })
    } catch (e) {}
    setTimeout(() => { try { el.dispatchEvent(new parentWin.Event('load')) } catch (e) {} }, 30)
  } catch (e) {
    log('error', 'virtual iframe failed: ' + String(e && e.message))
    try { el.dispatchEvent(new parentWin.Event('error')) } catch (e2) {}
  }
}

function installFrameVirtualization(win) {
  const proto = win.HTMLIFrameElement.prototype
  const d = Object.getOwnPropertyDescriptor(proto, 'src')
  if (d && d.set) {
    Object.defineProperty(proto, 'src', {
      get() { return this.__cfzSrc != null ? this.__cfzSrc : (d.get ? d.get.call(this) : '') },
      set(v) {
        this.__cfzSrc = String(v)
        if (!this.isConnected) { try { d.set.call(this, '') } catch (e) {} }
        else virtualLoad(this, String(v), win)
      },
      configurable: true,
    })
  }
  const origSetAttr = win.Element.prototype.setAttribute
  win.Element.prototype.setAttribute = nativize(function setAttribute(name, value) {
    if (this.tagName === 'IFRAME' && String(name).toLowerCase() === 'src') {
      this.__cfzSrc = String(value)
      try { origSetAttr.call(this, 'data-cfz-src', String(value)) } catch (e) {}
      if (this.isConnected) virtualLoad(this, String(value), win)
      return
    }
    return origSetAttr.call(this, name, value)
  }, 'setAttribute')
  const origGetAttr = win.Element.prototype.getAttribute
  win.Element.prototype.getAttribute = nativize(function getAttribute(name) {
    if (this.tagName === 'IFRAME' && String(name).toLowerCase() === 'src' && this.__cfzSrc != null) return this.__cfzSrc
    return origGetAttr.call(this, name)
  }, 'getAttribute')
  const scanTree = (node) => {
    try {
      if (!node) return
      const ifr = node.nodeType === 1 && node.tagName === 'IFRAME' ? [node] : (node.querySelectorAll ? Array.from(node.querySelectorAll('iframe')) : [])
      for (const f of ifr) {
        const src = f.__cfzSrc != null ? f.__cfzSrc : (f.getAttribute && (f.getAttribute('data-cfz-src') || f.getAttribute('src')))
        if (src && !/^about:blank/i.test(String(src))) virtualLoad(f, String(src), win)
      }
    } catch (e) {}
  }
  for (const m of ['appendChild', 'insertBefore', 'append', 'prepend', 'after', 'before', 'replaceChildren']) {
    const orig = win.Node.prototype[m] || (win.Element && win.Element.prototype[m])
    if (!orig) continue
    const holder = win.Node.prototype[m] ? win.Node.prototype : win.Element.prototype
    holder[m] = nativize(function () {
      const r = orig.apply(this, arguments)
      try { for (const a of arguments) scanTree(a && a.nodeType ? a : null); scanTree(this) } catch (e) {}
      return r
    }, m)
  }
  try {
    const ihd = Object.getOwnPropertyDescriptor(win.Element.prototype, 'innerHTML')
    if (ihd && ihd.set) {
      Object.defineProperty(win.Element.prototype, 'innerHTML', {
        get: ihd.get,
        set(v) { const r = ihd.set.call(this, v); try { scanTree(this) } catch (e) {} ; return r },
        configurable: true,
      })
    }
  } catch (e) {}
  try {
    const ohd = Object.getOwnPropertyDescriptor(win.Element.prototype, 'outerHTML')
    if (ohd && ohd.set) {
      Object.defineProperty(win.Element.prototype, 'outerHTML', {
        get: ohd.get,
        set(v) { const parent = this.parentElement; const r = ohd.set.call(this, v); try { if (parent) scanTree(parent) } catch (e) {} ; return r },
        configurable: true,
      })
    }
  } catch (e) {}
  try {
    const origIAH = win.Element.prototype.insertAdjacentHTML
    if (origIAH) {
      win.Element.prototype.insertAdjacentHTML = nativize(function insertAdjacentHTML(pos, text) {
        const r = origIAH.call(this, pos, text)
        try { scanTree(this.parentElement || this) } catch (e) {}
        return r
      }, 'insertAdjacentHTML')
    }
  } catch (e) {}
  try {
    const origIAE = win.Element.prototype.insertAdjacentElement
    if (origIAE) {
      win.Element.prototype.insertAdjacentElement = nativize(function insertAdjacentElement(pos, el) {
        const r = origIAE.call(this, pos, el)
        try { scanTree(el) } catch (e) {}
        return r
      }, 'insertAdjacentElement')
    }
  } catch (e) {}
}

function patchCookieWrites(win) {
  try {
    const d = Object.getOwnPropertyDescriptor(win.Document.prototype, 'cookie')
    if (!d || !d.set) return
    Object.defineProperty(win.Document.prototype, 'cookie', {
      get: d.get,
      set(v) {
        try { rpc.call('cookie_write', { url: win.location.href, cookie: String(v) }).catch(() => {}) } catch (e) {}
        return d.set.call(this, v)
      },
      configurable: true,
    })
  } catch (e) {}
}

function buildWindow(html, url, parentWin) {
  const safeHtml = String(html || '').replace(IFRAME_SRC_RE, '$1 data-cfz-src=')
  const dom = new JSDOM(safeHtml, {
    url,
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole: ctx.vc,
    cookieJar: ctx.jar,
    resources: { userAgent: ctx.profile.ua, interceptors: [ctx.interceptor] },
    beforeParse: (w) => {
      try { buildEnv(w, ctx) } catch (e) { log('error', 'buildEnv failed: ' + String(e && e.message)) }
      try { installFrameVirtualization(w) } catch (e) { log('error', 'installFrameVirtualization failed: ' + String(e && e.message)) }
      try { patchCookieWrites(w) } catch (e) { log('error', 'patchCookieWrites failed: ' + String(e && e.message)) }
      try {
        if (parentWin) {
          try { w._parent = ctx.bridge.getProxy(parentWin, w) } catch (e) { log('warn', 'cannot set _parent: ' + String(e && e.message)) }
          try { w._top = ctx.bridge.getProxy(parentWin, w) } catch (e) { log('warn', 'cannot set _top: ' + String(e && e.message)) }
          try { w._frameElement = null } catch (e) {}
          try { ctx.bridge.registerParent(w, parentWin) } catch (e) { log('warn', 'registerParent failed: ' + String(e && e.message)) }
          try { Object.defineProperty(w, 'parent', { get: () => ctx.bridge.getProxy(parentWin, w), configurable: true }) } catch (e) { log('warn', 'parent wiring failed: ' + String(e && e.message)) }
          try { Object.defineProperty(w, 'top', { get: () => ctx.bridge.getProxy(parentWin, w), configurable: true }) } catch (e) { log('info', 'top stays self (jsdom LegacyUnforgeable): ' + String(e && e.message).slice(0, 60)) }
          try { Object.defineProperty(w, 'frameElement', { get: () => null, configurable: true }) } catch (e) {}
          const self = w.self
          if (self === undefined || self === null) log('warn', 'child window self undefined')
        }
      } catch (e) { log('error', 'parent wiring failed: ' + String(e && e.message)) }
      try {
        w.addEventListener('error', (ev) => {
          const stack = ev && ev.error && ev.error.stack ? String(ev.error.stack).split('\n').slice(0, 6).join(' | ') : ''
          log('warn', 'script error: ' + String(ev.message || '').slice(0, 300) + (stack ? ' ||| ' + stack : ''))
        })
      } catch (e) {}
    },
  })
  ctx.windows.push(dom)
  const w = dom.window
  try {
    w.addEventListener('message', (ev) => {
      const d = ev && ev.data
      if (d && typeof d === 'object' && typeof d.token === 'string' && d.token.length > 10) {
        if (!ctx.completeTokens.some((x) => x.token === d.token)) {
          ctx.completeTokens.push({ token: d.token, event: String(d.event || ''), origin: String(ev.origin || ''), at: Date.now() })
          log('info', 'postMessage token captured: event=' + String(d.event || '') + ' origin=' + String(ev.origin || '').slice(0, 44) + ' len=' + d.token.length + ' head=' + d.token.slice(0, 12))
        }
      }
    })
  } catch (e) {}
  setTimeout(() => {
    try {
      for (const el of w.document.querySelectorAll('iframe[data-cfz-src]')) {
        const src = el.getAttribute('data-cfz-src')
        if (src && !/^about:blank/i.test(src)) virtualLoad(el, src, w)
      }
    } catch (e) {}
  }, 40)
  return dom
}

function rebuildMain() {
  const dom = buildWindow(ctx.mainHtml, ctx.mainUrl, null)
  ctx.mainWin = dom.window
  return dom
}

function harvestTokens(win, found, allowGetResponse) {
  try {
    const doc = win.document
    const roots = [doc, ...((win.__cfzShadowRoots) || [])]
    for (const root of roots) {
      if (!root || typeof root.querySelectorAll !== 'function') continue
      for (const sel of ['[name=cf-turnstile-response]', 'textarea[id^=f_textarea_]']) {
        for (const el of root.querySelectorAll(sel)) {
          const v = el.value || ''
          if (v && v.length > 10 && v !== DUMMY_TOKEN && !found.has(v)) found.set(v, { token: v, source: sel })
        }
      }
    }
    if (allowGetResponse && win.turnstile && typeof win.turnstile.getResponse === 'function') {
      try { const t = win.turnstile.getResponse(); if (t && t.length > 10 && t !== DUMMY_TOKEN && !found.has(t)) found.set(t, { token: t, source: 'getResponse' }) } catch (e) {}
    }
    if (win.__cfzInjectedToken && !found.has(win.__cfzInjectedToken)) found.set(win.__cfzInjectedToken, { token: win.__cfzInjectedToken, source: 'injected_callback' })
  } catch (e) {}
}

const lastClick = new WeakMap()

function maybeClickFrames() {
  for (const w of ctx.frames) {
    try {
      const roots = [w.document, ...((w.__cfzShadowRoots) || [])]
      let target = null
      for (const root of roots) {
        for (const sel of CHECKBOX_SELECTORS) {
          const el = root.querySelector(sel)
          if (el) { target = el; break }
        }
        if (target) break
      }
      if (!target) continue
      const now = Date.now()
      const last = lastClick.get(w) || 0
      if (now - last < 1900) continue
      lastClick.set(w, now)
      log('info', 'auto-clicking challenge target: <' + target.tagName + '> in shadow=' + (roots.indexOf(target.ownerDocument ? target.getRootNode && target.getRootNode() !== w.document : false)) + ' id=' + String(target.id || '').slice(0, 40))
      trustedClick(w, target)
    } catch (e) {}
  }
}

function trustedClick(w, el) {
  try {
    buildEnvTrustedClick(w, el)
  } catch (e) {}
}

function buildEnvTrustedClick(w, el) {
  const { trustedClickSequence } = require('./env.js')
  trustedClickSequence(w, el)
}

function findCheckboxDeep(w, depth) {
  try {
    for (const sel of CHECKBOX_SELECTORS) {
      const el = w.document.querySelector(sel)
      if (el) return el
    }
  } catch (e) {}
  return null
}

async function sleep(ms) { return new Promise((r) => setTimeout(r, ms)) }

async function injectRender(job) {
  const w = ctx.mainWin
  const doc = w.document
  await sleep(600)
  if (!w.turnstile) {
    await new Promise((resolve) => {
      const s = doc.createElement('script')
      s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
      s.addEventListener('load', () => resolve())
      s.addEventListener('error', () => resolve())
      doc.head.appendChild(s)
      setTimeout(resolve, 12000)
    })
  }
  let tries = 0
  while (!w.turnstile && tries++ < 50) await sleep(250)
  if (!w.turnstile) { log('error', 'turnstile api unavailable for inject'); return }
  const sitekey = job.sitekey || (ctx.harvestedSitekeys && ctx.harvestedSitekeys[0]) || null
  if (!sitekey || typeof sitekey !== 'string') { log('warn', 'no usable sitekey for inject render (found=' + JSON.stringify(job.sitekey || null) + ')'); return }
  const container = doc.createElement('div')
  container.className = 'cf-turnstile'
  container.setAttribute('data-sitekey', sitekey)
  doc.body.appendChild(container)
  w.__cfzInjectedToken = null
  try {
    const widgetId = w.turnstile.render(container, {
      sitekey: sitekey,
      'error-callback': () => {},
      'expired-callback': () => {},
      callback: (t) => { w.__cfzInjectedToken = t },
    })
    log('info', 'injected widget rendered id=' + widgetId + ' sitekey=' + sitekey)
  } catch (e) {
    log('error', 'turnstile.render failed: ' + String(e && e.message))
  }
}

function isRetryableFailCode(code) {
  const c = String(code || '')
  return /^(30|60)/.test(c) || c === '110600' || c === '110620' || c === '200500'
}

async function resetWidgetViaApi() {
  try {
    const tw = ctx.mainWin && ctx.mainWin.turnstile
    if (tw && typeof tw.reset === 'function') {
      try { tw.reset() } catch (e) { try { tw.reset(undefined, true) } catch (e2) { log('warn', 'turnstile.reset threw: ' + String(e2 && e2.message)) } }
      log('info', 'turnstile.reset() invoked (sanctioned retry)')
      return true
    }
  } catch (e) { log('warn', 'reset path failed: ' + String(e && e.message)) }
  return false
}

async function retryVirtualIframes() {
  const targets = []
  try {
    const roots = (ctx.mainWin && ctx.mainWin.__cfzShadowRoots) || []
    for (const r of roots) for (const el of r.querySelectorAll('iframe')) targets.push({ el, win: ctx.mainWin })
    for (const el of (ctx.mainWin.document.querySelectorAll('iframe') || [])) targets.push({ el, win: ctx.mainWin })
  } catch (e) {}
  let n = 0
  for (const t of targets) {
    try {
      const src = t.el.__cfzSrc != null ? t.el.__cfzSrc : (t.el.getAttribute && t.el.getAttribute('src')) || ''
      if (!/challenges\.cloudflare\.com/.test(String(src))) continue
      const retryUrl = String(src).replace('/new/', '/failure_retry/')
      log('info', 're-virtualize challenge iframe -> ' + retryUrl.slice(0, 130))
      t.el.__cfzLoaded = false
      t.el.__cfzChild = null
      n++
      setTimeout(() => { try { virtualLoad(t.el, retryUrl, t.win) } catch (e) { log('warn', 're-virtualize failed: ' + String(e && e.message)) } }, 220)
    } catch (e) {}
  }
  return n
}

async function fullRebuild(job) {
  try {
    ctx.frames = []
    ctx.widgetFails = []
    ctx.mainHtml = job.html || ctx.mainHtml
    rebuildMain()
    if (job.inject_render) injectRender(job)
    log('info', 'full page rebuild for a fresh challenge round')
  } catch (e) { log('warn', 'full rebuild failed: ' + String(e && e.message)) }
}

async function solveWidget(job) {
  rebuildMain()
  if (job.inject_render) injectRender(job)
  const need = job.need_tokens || 1
  const found = new Map()
  const t0 = Date.now()
  const deadline = t0 + (job.timeout_ms || 90000)
  let lastReport = 0
  let shadowDumped = false
  let statsDumped = false
  let processedFails = 0
  let inFlowRetries = 0
  const maxInFlowRetries = 6
  while (Date.now() < deadline) {
    harvestTokens(ctx.mainWin, found, false)
    for (const w of ctx.frames) harvestTokens(w, found, false)
    for (const ct of ctx.completeTokens) {
      if (ct.token && ct.token !== DUMMY_TOKEN && !found.has(ct.token)) found.set(ct.token, { token: ct.token, source: 'complete_message:' + ct.event })
    }
    if (found.size >= need) break
    const fails = ctx.widgetFails || []
    while (processedFails < fails.length && found.size < need) {
      const f = fails[processedFails++]
      if (!isRetryableFailCode(f.code)) { log('warn', 'widget fail code=' + f.code + ' (terminal, no retry)'); continue }
      if (inFlowRetries >= maxInFlowRetries) { log('warn', 'widget fail code=' + f.code + ' retry budget exhausted'); continue }
      inFlowRetries++
      log('info', 'widget fail code=' + f.code + ' (retryable per CF 300*/600* family) -> in-flow retry #' + inFlowRetries)
      const before = ctx.virtualLoadCount || 0
      await sleep(1300)
      const after = ctx.virtualLoadCount || 0
      if (after > before) { log('info', 'api.js already reloaded the challenge iframe on its own'); continue }
      const didReset = await resetWidgetViaApi()
      if (didReset) {
        await sleep(2000)
        if ((ctx.virtualLoadCount || 0) > before) { log('info', 'turnstile.reset() re-rendered the widget'); continue }
        log('warn', 'turnstile.reset() produced no re-render -> full page rebuild')
      }
      await fullRebuild(job)
      processedFails = 0
      await sleep(400 + Math.floor(Math.random() * 400))
    }
    maybeClickFrames()
    if (!shadowDumped && Date.now() - t0 > 5000) {
      shadowDumped = true
      try {
        const roots = ctx.mainWin.__cfzShadowRoots || []
        log('info', 'MAIN shadow roots: ' + roots.length)
        for (const r of roots) {
          const ifr = r.querySelectorAll('iframe')
          log('info', 'shadow tree iframes=' + ifr.length + ' html=' + String(r.innerHTML).slice(0, 300))
        }
        const docIfr = ctx.mainWin.document.querySelectorAll('iframe')
        log('info', 'doc iframes=' + docIfr.length + ' ids=' + [...docIfr].map((e) => e.id || e.getAttribute('data-cfz-src') || '?').join(',').slice(0, 200))
        for (const r of roots) {
          for (const e of r.querySelectorAll('iframe')) {
            log('info', 'shadow iframe: idProp=' + JSON.stringify(e.id) + ' titleProp=' + JSON.stringify(String(e.title).slice(0, 40)) + ' getAttrId=' + JSON.stringify(e.getAttribute('id')))
          }
        }
      } catch (e) { log('warn', 'shadow dump failed: ' + String(e && e.message)) }
    }
    if (Date.now() - t0 > 20000 && !statsDumped) {
      statsDumped = true
      try {
        for (const w of [ctx.mainWin, ...ctx.frames]) {
          let stats = ''
          try { stats = JSON.stringify(w.__cfzApiStats || {}) } catch (e) { stats = '{}' }
          log('info', 'api stats win=' + String(w.location.href).slice(0, 60) + ' :: ' + stats.slice(0, 500))
        }
      } catch (e) {}
    }
    if (Date.now() - lastReport > 4000) {
      lastReport = Date.now()
      log('info', `widget solving... tokens=${found.size}/${need} frames=${ctx.frames.length} t=${Math.round((Date.now() - t0) / 1000)}s`)
    }
    await sleep(280)
  }
  harvestTokens(ctx.mainWin, found, true)
  for (const w of ctx.frames) harvestTokens(w, found, true)
  return {
    mode: 'widget',
    ok: found.size >= need,
    tokens: [...found.values()],
    tokens_found: found.size,
    tokens_needed: need,
    complete_events: ctx.completeTokens.slice(0, 10),
    elapsed_ms: Date.now() - t0,
    frames: ctx.frames.length,
  }
}

async function solveInterstitial(job) {
  ctx.mainHtml = job.html
  ctx.mainUrl = job.final_url
  ctx.onFormSubmit = async (form, win) => {
    try {
      const action = form.getAttribute('action') || ctx.mainUrl
      const url = new URL(action, ctx.mainUrl).href
      const method = (form.getAttribute('method') || 'POST').toUpperCase()
      const fields = []
      for (const el of form.elements || []) {
        if (el.name) fields.push([encodeURIComponent(el.name), encodeURIComponent(el.value || '')])
      }
      const body = fields.map(([k, v]) => k + '=' + v).join('&')
      log('info', 'form submit: ' + method + ' ' + url.slice(0, 120) + ' fields=' + fields.length + ' len=' + body.length)
      const r = await rpc.call('http', { url, method, kind: 'navigate', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body_text: body })
      ctx.syncCookies(r)
      ctx.mainHtml = Buffer.from(r.body_b64 || '', 'base64').toString('utf8')
      ctx.mainUrl = r.final_url || url
      ctx.frames = []
      ctx.navCount++
      rebuildMain()
    } catch (e) {
      log('warn', 'form submit failed: ' + String(e && e.message))
    }
  }
  ctx.onNavigate = async (url, kind) => {
    if (ctx.navBusy) return
    ctx.navBusy = true
    ctx.navCount++
    try {
      log('info', 'navigation #' + ctx.navCount + ' (' + kind + '): ' + String(url).slice(0, 160))
      if (ctx.navCount > 10) { log('warn', 'too many navigations'); return }
      const r = await rpc.call('http', { url: String(url), method: 'GET', kind: 'navigate', headers: {} })
      ctx.syncCookies(r)
      ctx.mainHtml = Buffer.from(r.body_b64 || '', 'base64').toString('utf8')
      ctx.mainUrl = r.final_url || String(url)
      ctx.frames = []
      rebuildMain()
    } catch (e) {
      log('warn', 'navigation failed: ' + String(e && e.message))
    } finally {
      ctx.navBusy = false
    }
  }
  rebuildMain()
  const t0 = Date.now()
  const deadline = t0 + (job.timeout_ms || 90000)
  let clearanceCookie = null
  while (Date.now() < deadline) {
    try {
      const cookies = ctx.jar.getCookiesSync(job.target_url || ctx.mainUrl) || []
      for (const c of cookies) if (c.key === 'cf_clearance') clearanceCookie = { name: c.key, value: c.value, expires: c.expires === 'Infinity' ? null : c.expires, path: c.path }
    } catch (e) {}
    const looksPassed = !CHALLENGE_MARKERS.some((m) => ctx.mainHtml && ctx.mainHtml.includes(m)) && ctx.navCount > 0
    if (clearanceCookie || looksPassed) break
    await sleep(400)
  }
  const stillChallenged = CHALLENGE_MARKERS.some((m) => ctx.mainHtml && ctx.mainHtml.includes(m))
  return {
    mode: 'interstitial',
    ok: !!(clearanceCookie || (!stillChallenged && ctx.navCount > 0)),
    cf_clearance: clearanceCookie,
    navigations: ctx.navCount,
    final_url: ctx.mainUrl,
    elapsed_ms: Date.now() - t0,
  }
}

async function main() {
  process.on('unhandledRejection', (reason) => {
    const stack = String((reason && reason.stack) || reason || '').split('\n').slice(0, 8).join(' | ')
    log('error', 'unhandledRejection: ' + String((reason && reason.message) || reason).slice(0, 200) + ' ||| ' + stack)
  })
  process.on('uncaughtException', (err) => {
    const stack = String((err && err.stack) || '').split('\n').slice(0, 8).join(' | ')
    log('error', 'uncaughtException: ' + String((err && err.message) || err).slice(0, 200) + ' ||| ' + stack)
  })
  const args = process.argv.slice(2)
  let jobPath = null
  for (let i = 0; i < args.length; i++) { if (args[i] === '--job') jobPath = args[i + 1] }
  if (!jobPath) { log('error', 'no --job argument'); process.exit(2) }
  rpc.start()
  const job = JSON.parse(fs.readFileSync(jobPath, 'utf8'))
  ctx.profile = job.profile
  for (const sc of job.initial_set_cookies || []) {
    try { ctx.jar.setCookieSync(sc, job.final_url || job.url, { ignoreError: true }) } catch (e) {}
  }
  ctx.vc = new VirtualConsole()
  for (const m of ['log', 'error', 'warn', 'info', 'debug', 'dir', 'trace']) {
    ctx.vc.on(m, (...a) => log('console', '[' + m + '] ' + a.map((x) => { try { return typeof x === 'string' ? x : JSON.stringify(x) } catch (e) { return String(x) } }).join(' ').slice(0, 500)))
  }
  ctx.vc.on('jsdomError', (e) => {
    const cause = e && e.cause
    let stack = ''
    try { stack = String((cause && cause.stack) || (e && e.stack) || '') } catch (err) {}
    log('warn', 'jsdomError: ' + String(e && e.message).slice(0, 240) + (stack ? ' ||| ' + stack.split('\n').slice(0, 8).join(' | ') : ''))
  })
  ctx.interceptor = makeInterceptor()
  ctx.mainHtml = job.html || '<!doctype html><html><head></head><body></body></html>'
  ctx.mainUrl = job.final_url || job.url
  let result
  try {
    result = job.mode === 'interstitial' ? await solveInterstitial(job) : await solveWidget(job)
  } catch (e) {
    log('error', 'solver crashed: ' + String(e && e.message))
    result = { mode: job.mode, ok: false, error: String(e && e.message) }
  }
  rpc.emit('done', result)
  await sleep(250)
  process.exit(0)
}

main().catch((e) => { log('fatal', String(e && e.stack || e)); process.exit(1) })
