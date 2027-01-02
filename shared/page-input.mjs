// nomad.input: game controllers, TV remotes and the keyboard as one set of buttons for a drive page
// (ADR-0062). Chromium gives a page controllers on desktop and in the phone's WebView through the
// Gamepad API, and a TV remote's direction pad as arrow keys and Enter; this turns all of it into
// the same presses.
//
// Desktop calls createInput in the webview preload (app/bg/web-apis/fg/external.ts). The phone's pages
// get it as text (mobile/lib/inputShim.ts, committed), which `npm run build:page-input` writes from
// this file, so createInput must stay self-contained: nothing outside the function, no imports.
//
// Tests: tests/unit/page-input.test.js.

/**
 * @param {any} win        the page's window
 * @param {() => void} [onUse]  called once, when the page first uses it
 * @param {{ pads: any[], used?: boolean, wake?: () => void }} [extra]  controllers the browser doesn't
 *   know of, in the Gamepad API's shape but with an `id` of their own for an index: the user's phone
 *   (fg/webview-preload/phone-remote.ts). `wake()` after changing one reads it at once.
 */
export function createInput (win, onUse, extra) {
  const doc = win.document
  // The standard layout (w3.org/TR/gamepad): index -> button.
  const PAD = ['ok', 'back', 'x', 'y', 'l1', 'r1', 'l2', 'r2', 'view', 'menu', 'l3', 'r3', 'up', 'down', 'left', 'right', 'home']
  const KEYS = {
    ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
    Enter: 'ok', ' ': 'ok', Escape: 'back', GoBack: 'back', BrowserBack: 'back', MediaPlayPause: 'play', ContextMenu: 'menu'
  }
  const LETTERS = { KeyW: 'up', KeyS: 'down', KeyA: 'left', KeyD: 'right' }
  const DIRS = ['up', 'down', 'left', 'right']
  // How far a stick moves to count as a direction, and how far back to let go of it, so one held
  // near the line doesn't flicker. Under DEAD a stick reads 0.
  const STICK_ON = 0.55
  const STICK_OFF = 0.4
  const DEAD = 0.15
  // A held direction repeats, as a held key does.
  const REPEAT_AFTER = 400
  const REPEAT_EVERY = 110

  const listeners = { press: [], release: [], connect: [], disconnect: [] }
  const navs = []
  const keys = new Map() // key code -> button, held now
  const pads = new Map() // player -> { name, held: Map(button -> next repeat), sticks: Set(dir) }
  let frame = 0
  let used = false

  const typing = (el) => !!el && (el.isContentEditable || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' ||
    (el.tagName === 'INPUT' && !/^(button|submit|reset|checkbox|radio|image|color|file)$/i.test(el.type || 'text')))
  // The focused element, inside open shadow roots too.
  const focused = () => {
    let el = doc.activeElement
    while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement
    return el
  }

  function emit (type, detail) {
    for (const fn of listeners[type].slice()) {
      try { fn(detail) } catch (err) { win.console.error(err) }
    }
  }

  function use () {
    if (used) return
    used = true
    win.addEventListener('keydown', onKeyDown)
    win.addEventListener('keyup', onKeyUp)
    win.addEventListener('blur', releaseAll)
    doc.addEventListener('visibilitychange', () => { if (doc.hidden) releaseAll() })
    // Chromium shows a page a controller once one of its buttons is pressed there.
    win.addEventListener('gamepadconnected', poll)
    win.addEventListener('gamepaddisconnected', poll)
    if (extra) extra.used = true
    poll()
    if (onUse) try { onUse() } catch (err) { win.console.error(err) }
  }

  // Keyboard and TV remote
  // =

  function buttonOf (e) {
    if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return null
    return KEYS[e.key] || LETTERS[e.code] || null
  }

  function onKeyDown (e) {
    const button = buttonOf(e)
    if (!button || e.defaultPrevented) return
    const el = focused()
    // Typing stays typing. Up and Down may still leave a one-line field.
    if (typing(el) && !(navs.length && el.tagName === 'INPUT' && el.type !== 'number' && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) && button !== 'back') return
    keys.set(e.code || e.key, button)
    // Enter and Space press the focused control by themselves.
    if (navs.length && !LETTERS[e.code] && navigate(button, true)) e.preventDefault()
    emit('press', { button, player: 0, repeat: !!e.repeat, source: 'keys' })
  }

  function onKeyUp (e) {
    const code = e.code || e.key
    const button = keys.get(code)
    if (!button) return
    keys.delete(code)
    emit('release', { button, player: 0, source: 'keys' })
  }

  // Keys and buttons let go while the page wasn't looking never say so.
  function releaseAll () {
    for (const button of keys.values()) emit('release', { button, player: 0, source: 'keys' })
    keys.clear()
    for (const [player, pad] of pads) {
      for (const button of pad.held.keys()) emit('release', { button, player, source: 'gamepad' })
      pad.held.clear()
      pad.sticks.clear()
      pad.wait = true // what is still held counts again only once it is let go
    }
  }

  // Controllers
  // =

  function gamepads () {
    let list = []
    try { list = Array.from(win.navigator.getGamepads() || []).filter((g) => g && g.connected !== false) } catch {} // the page's frame may not be allowed them
    return extra && extra.pads.length ? list.concat(extraPads(list)) : list
  }

  // Each of the extra ones takes the first free place and keeps it, until a controller comes that has it.
  const places = new Map() // id -> player
  function extraPads (list) {
    const taken = new Set(list.map((g) => g.index))
    for (const [id, player] of Array.from(places)) {
      if (taken.has(player) || !extra.pads.some((p) => p.id === id)) places.delete(id)
      else taken.add(player)
    }
    return extra.pads.map((p) => {
      let player = places.get(p.id)
      if (player === undefined) {
        for (player = 0; taken.has(player);) player++
        taken.add(player)
        places.set(p.id, player)
      }
      return { ...p, id: p.name, index: player }
    })
  }
  if (extra) extra.wake = () => { if (used) poll() }

  const stick = (v) => (Math.abs(v || 0) < DEAD ? 0 : Math.max(-1, Math.min(1, v)))

  function buttonsOf (g, sticks) {
    const down = new Set()
    for (let i = 0; i < PAD.length; i++) {
      const b = g.buttons[i]
      if (b && (b.pressed || b.value > 0.5)) down.add(PAD[i])
    }
    // A phone's Play (a controller has none: some have their touchpad at 17).
    if (g.remote && g.buttons[PAD.length] && g.buttons[PAD.length].pressed) down.add('play')
    const x = (g.axes && g.axes[0]) || 0
    const y = (g.axes && g.axes[1]) || 0
    for (const [dir, v] of [['left', -x], ['right', x], ['up', -y], ['down', y]]) {
      if (v > (sticks.has(dir) ? STICK_OFF : STICK_ON)) sticks.add(dir)
      else sticks.delete(dir)
      if (sticks.has(dir)) down.add(dir)
    }
    return down
  }

  function poll () {
    if (frame) win.cancelAnimationFrame(frame)
    frame = 0
    const now = win.performance.now()
    const seen = new Set()
    for (const g of gamepads()) {
      const player = g.index
      seen.add(player)
      let pad = pads.get(player)
      if (!pad) {
        pads.set(player, pad = { name: g.id || 'Controller', held: new Map(), sticks: new Set(), wait: false })
        emit('connect', { player, name: pad.name })
      }
      const down = buttonsOf(g, pad.sticks)
      if (pad.wait) {
        if (down.size || doc.hidden) continue
        pad.wait = false
      }
      for (const button of Array.from(pad.held.keys())) {
        if (down.has(button)) continue
        pad.held.delete(button)
        emit('release', { button, player, source: 'gamepad' })
      }
      for (const button of down) {
        const next = pad.held.get(button)
        if (next === undefined) pad.held.set(button, now + REPEAT_AFTER)
        else if (DIRS.includes(button) && now >= next) pad.held.set(button, now + REPEAT_EVERY)
        else continue
        if (navs.length) navigate(button, false)
        emit('press', { button, player, repeat: next !== undefined, source: 'gamepad' })
      }
    }
    for (const [player, pad] of Array.from(pads)) {
      if (seen.has(player)) continue
      pads.delete(player)
      for (const button of pad.held.keys()) emit('release', { button, player, source: 'gamepad' })
      emit('disconnect', { player, name: pad.name })
    }
    // Once a frame while there is a controller and somebody listening; 'gamepadconnected' starts it again.
    if (pads.size && (navs.length || Object.values(listeners).some((l) => l.length))) frame = win.requestAnimationFrame(poll)
  }

  // Moving between a page's controls
  // =

  const FOCUSABLE = 'a[href], button, input, select, textarea, summary, video[controls], audio[controls], [tabindex], [contenteditable=""], [contenteditable="true"]'

  function controlsIn (root, out = []) {
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) controlsIn(el.shadowRoot, out)
      if (!el.matches(FOCUSABLE) || el.disabled || el.tabIndex < 0 || el.closest('[inert]')) continue
      const r = el.getBoundingClientRect()
      if (r.width < 1 || r.height < 1 || win.getComputedStyle(el).visibility !== 'visible') continue
      out.push({ el, r })
    }
    return out
  }

  // The control nearest in that direction. One off to the side counts as further away: a little going
  // up and down, a lot going sideways, so Right stays in its row while the row has more.
  function nearest (from, controls, dir) {
    const across = dir === 'left' || dir === 'right'
    let best = null
    let bestScore = Infinity
    const cx = (r) => r.left + r.width / 2
    const cy = (r) => r.top + r.height / 2
    for (const c of controls) {
      if (c.el === from.el) continue
      const ahead = (across ? cx(c.r) - cx(from.r) : cy(c.r) - cy(from.r)) * (dir === 'left' || dir === 'up' ? -1 : 1)
      // Two in one row, their middles a little apart, aren't above one another.
      if (ahead < Math.max(1, 0.4 * (across ? Math.min(c.r.width, from.r.width) : Math.min(c.r.height, from.r.height)))) continue
      const gap = across
        ? Math.max(0, c.r.top - from.r.bottom, from.r.top - c.r.bottom)
        : Math.max(0, c.r.left - from.r.right, from.r.left - c.r.right)
      const side = gap ? gap + 20 : 0
      const score = ahead + (across ? 30 : 2) * side + 0.2 * Math.abs(across ? cy(c.r) - cy(from.r) : cx(c.r) - cx(from.r))
      if (score < bestScore) { best = c; bestScore = score }
    }
    return best
  }

  // -> whether this took the press. `native`: the browser presses the focused control itself.
  function navigate (button, native) {
    const nav = navs[navs.length - 1]
    if (button === 'back') {
      if (!nav.onBack) return false
      try { nav.onBack() } catch (err) { win.console.error(err) }
      return true
    }
    if (button === 'ok') {
      const el = focused()
      if (!native && el && el !== doc.body) el.click()
      return false
    }
    if (!DIRS.includes(button)) return false
    const root = typeof nav.root === 'string' ? doc.querySelector(nav.root) : nav.root || doc
    if (!root) return false
    const el = focused()
    if (el && el.tagName === 'INPUT' && el.type === 'range' && (button === 'left' || button === 'right')) {
      if (native) return false
      el[button === 'right' ? 'stepUp' : 'stepDown']()
      el.dispatchEvent(new win.Event('input', { bubbles: true }))
      el.dispatchEvent(new win.Event('change', { bubbles: true }))
      return true
    }
    const controls = controlsIn(root)
    const from = controls.find((c) => c.el === el)
    const to = from ? nearest(from, controls, button) : controls[0]
    if (!to) return false // nothing that way: an arrow key scrolls
    to.el.focus({ focusVisible: true, preventScroll: true })
    to.el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    return true
  }

  return {
    // on('press' | 'release' | 'connect' | 'disconnect', fn) -> a function that stops it.
    on (type, fn) {
      if (!listeners[type]) throw new Error("nomad.input.on takes 'press', 'release', 'connect' or 'disconnect'")
      if (typeof fn !== 'function') throw new Error('nomad.input.on needs a function')
      const mine = (e) => fn(e)
      listeners[type].push(mine)
      use()
      poll()
      return () => {
        const i = listeners[type].indexOf(mine)
        if (i !== -1) listeners[type].splice(i, 1)
      }
    },

    // What a player holds now, for a game loop. Player 0 is the first controller and the keyboard.
    read (player = 0) {
      use()
      const g = gamepads().find((p) => p.index === player)
      const held = new Set(player === 0 ? keys.values() : [])
      if (g) for (const b of buttonsOf(g, new Set())) held.add(b)
      const axes = (g && g.axes) || []
      const key = (neg, pos) => (held.has(pos) ? 1 : 0) - (held.has(neg) ? 1 : 0)
      const left = { x: stick(axes[0]), y: stick(axes[1]) }
      const out = { connected: !!g, stick: { x: left.x || key('left', 'right'), y: left.y || key('up', 'down') }, stick2: { x: stick(axes[2]), y: stick(axes[3]) } }
      for (const b of PAD.concat('play')) out[b] = held.has(b)
      return out
    },

    // The controllers connected now.
    players () {
      use()
      return gamepads().map((g) => ({ player: g.index, name: g.id || 'Controller' }))
    },

    // Shake a player's controller, where it can. -> whether it did.
    async rumble (player = 0, opts = {}) {
      const g = gamepads().find((p) => p.index === player)
      const motor = g && g.vibrationActuator
      if (!motor || !motor.playEffect) return false
      const level = (v, d) => Math.max(0, Math.min(1, Number(v === undefined ? d : v) || 0))
      try {
        await motor.playEffect('dual-rumble', {
          duration: Math.max(0, Math.min(5000, Number(opts.ms) || 200)),
          strongMagnitude: level(opts.strong, 0.6),
          weakMagnitude: level(opts.weak, 0.6)
        })
        return true
      } catch { return false }
    },

    // Directions move the focus between the page's controls and OK presses one, until the function
    // it returns is called. The newest call is the one in charge (a menu over a page).
    // opts: root (an element or a selector), onBack.
    navigate (opts = {}) {
      const nav = { root: opts.root || null, onBack: typeof opts.onBack === 'function' ? () => opts.onBack() : null }
      navs.push(nav)
      use()
      poll()
      return () => {
        const i = navs.indexOf(nav)
        if (i !== -1) navs.splice(i, 1)
      }
    }
  }
}
