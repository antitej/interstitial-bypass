'use strict'
const readline = require('node:readline')

let nextId = 1
const pending = new Map()
let started = false

function writeLine(obj) {
  try { process.stdout.write(JSON.stringify(obj) + '\n') } catch (e) {}
}

function start() {
  if (started) return
  started = true
  const rl = readline.createInterface({ input: process.stdin, terminal: false })
  rl.on('line', (line) => {
    line = (line || '').trim()
    if (!line) return
    let msg = null
    try { msg = JSON.parse(line) } catch (e) { return }
    if (!msg || msg.t !== 'res') return
    const p = pending.get(msg.id)
    if (!p) return
    pending.delete(msg.id)
    if (msg.ok) p.resolve(msg.d)
    else p.reject(new Error(String(msg.e || 'rpc error')))
  })
  rl.on('close', () => {
    for (const p of pending.values()) p.reject(new Error('stdin closed'))
    pending.clear()
  })
}

function call(op, a) {
  return new Promise((resolve, reject) => {
    const id = nextId++
    pending.set(id, { resolve, reject })
    writeLine({ t: 'rpc', id, op, a: a || {} })
    setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id)
        reject(new Error('rpc timeout: ' + op))
      }
    }, 90000).unref()
  })
}

function emit(name, data) {
  writeLine({ t: 'ev', name, data: data || {} })
}

function log(level, msg, data) {
  writeLine({ t: 'log', level, msg: String(msg).slice(0, 2000), data: data === undefined ? null : data })
  try { process.stderr.write('[' + level + '] ' + String(msg).slice(0, 400) + '\n') } catch (e) {}
}

module.exports = { start, call, emit, log }
