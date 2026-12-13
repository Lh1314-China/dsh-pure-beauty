// dsh-pure-beauty · Client half.
//
// 纯美 · 桌面端美化。Everything here is a CSS layer plus one panel: no host
// component is replaced, no slot is hijacked, no other plugin's DOM is read.
// The shopper anchors (`_frame`, `_sidebarCol`, `_centerCol`) are matched by
// their stable class suffix; a build that renames them makes this layer do
// nothing, which is the correct failure — the shipped look, not a half-applied
// one.
//
// State lives in localStorage only. `resetSettings()` removes every trace: the
// style tag, the root attribute and the stored key.
window.__ModuleLoader__.load({
  id: 'dsh-pure-beauty',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React

    const NS = 'dsh-pure-beauty'
    // WHY: parameters and image payloads live in two keys. A slider tick used to
    // re-serialize the whole wallpaper data URL; splitting them keeps the
    // per-tick write at a few KB and leaves the megabytes untouched.
    const STORE_KEY = 'dsh-pure-beauty/v3'
    const IMAGE_STORE_KEY = 'dsh-pure-beauty/img/v3'
    /** v2 held everything in one key; it is read once and split on upgrade. */
    const LEGACY_STORE_KEY = 'dsh-pure-beauty/v2'
    /** The v1 key is read once so an existing wallpaper survives the upgrade. */
    const LEGACY_V1_KEY = 'dsh-pure-beauty/v1'
    /** How many image-changing steps the undo stack keeps, by reference. */
    const UNDO_LIMIT = 10
    const ROOT_ATTR = 'data-dsh-pure-beauty'
    const STYLE_ATTR = 'data-dsh-pure-beauty-css'
    const MAX_WALLPAPER_WIDTH = 2560
    const FALLBACK_WALLPAPER_WIDTH = 1600
    const STORE_BUDGET = 4 * 1024 * 1024

    // ---------------------------------------------------------------- 纯函数
    /** Clamp a number into [min, max]; a non-finite value falls back. */
    function clampNumber(value, min, max, fallback) {
      const number = typeof value === 'number' ? value : Number(value)
      if (!Number.isFinite(number)) return fallback
      return Math.min(max, Math.max(min, number))
    }

    /** The factory default: decor off, no wallpaper, shipped spacing. */
    function defaultSettings() {
      return {
        v: 3,
        on: false,
        wallpaper: { src: '', blur: 0, dim: 0.38, sideAlpha: 0.72, panelAlpha: 0.86, width: 0, height: 0 },
        order: { enabled: false, rows: [] },
        icons: {},
        pageIcons: {},
        // The original one-figure design stays exactly as it was; `left*` is an
        // OPTIONAL second figure so the panel can hold a pair without forcing
        // anyone to give up the single look they already tuned. `dx`/`dy` nudge
        // the figure around its corner in percent of the centre column.
        // `rawSrc` keeps the untouched image so a cutout is always reversible.
        figure: {
          src: '',
          alpha: 0.92,
          size: 34,
          side: 'right',
          dx: 0,
          dy: 0,
          leftSrc: '',
          leftAlpha: 0.86,
          leftSize: 30,
          leftDx: 0,
          leftDy: 0,
          rawSrc: '',
          rawLeftSrc: '',
          cutout: 0,
          tolerance: 28,
        },
        sidebarTone: 'light',
        frame: 'none',
        theme: { accent: '', radius: 0, density: 100 },
        // Whole-UI glass: 0 = off (only the centre column follows the wallpaper),
        // 100 = every DSH surface turns transparent enough to read the photo
        // through. Defaults to 60 so a fresh install SHOWS the effect instead of
        // looking broken at 0.
        glass: 60,
      }
    }

    const DEFAULT_THEME = { accent: '', radius: 0, density: 100 }

    const MAX_ORDER_ROWS = 120
    const MAX_ICONS = 60
    const MAX_LABEL = 80

    /** One row identity: a label is what the sidebar actually renders. */
    function normalizeRowRow(item) {
      if (!item || typeof item !== 'object') return null
      const label = typeof item.label === 'string' ? item.label.trim() : ''
      if (!label || label.length > MAX_LABEL) return null
      const key = typeof item.key === 'string' && item.key.trim() ? item.key.trim().slice(0, 160) : '~' + label
      return { key, label }
    }

    /**
     * Normalize an arbitrary parsed value into a settings object.
     *
     * Every field is defended separately: one corrupted number must not discard
     * the rest of the user's decoration.
     */
    function normalizeSettings(raw) {
      const base = defaultSettings()
      if (!raw || typeof raw !== 'object') return base
      const wall = raw.wallpaper && typeof raw.wallpaper === 'object' ? raw.wallpaper : {}
      const src = typeof wall.src === 'string' && wall.src.startsWith('data:image/') ? wall.src : ''

      const rawOrder = raw.order && typeof raw.order === 'object' ? raw.order : {}
      const candidateRows = Array.isArray(rawOrder.rows) ? rawOrder.rows : []
      // Stable keys win over label fallbacks for the same row: an old `~纯美`
      // record must never sort ahead of the panel's real id. When the shell's
      // fiber chain yields no id at all, the `~` record is the only identity
      // available, so it is kept instead of dropping the whole plan.
      //
      // WHY `f:` counts as stable: footer rows are saved as `f:p:<id>` and
      // `f:~<label>`. Treating only `p:` as stable filed every footer row under
      // labelRows and then appended the whole group, so a reload silently moved
      // the footer seat to the end of the plan.
      const idRows = []
      const labelRows = []
      for (const item of candidateRows) {
        const row = normalizeRowRow(item)
        if (row === null) continue
        if (row.key.startsWith('p:') || row.key.startsWith('f:')) idRows.push(row)
        else labelRows.push(row)
      }
      // WHY label dedupe is scoped to the seat: two seats may legitimately hold
      // a row with the same visible label (面板区一个「插件」、底部一个「插件」),
      // and a global label set would drop one of them forever. Inside one seat,
      // two stable keys sharing a label are the same rendered row seen twice
      // (a re-registered entry), so the first one wins.
      const stableLabels = new Set(idRows.map((row) => row.label).filter((label) => Boolean(label)))
      const seenKeys = new Set()
      const seenSeatLabel = new Set()
      const rows = []
      for (const row of idRows.concat(labelRows)) {
        if (seenKeys.has(row.key)) continue
        const isStable = row.key.startsWith('p:') || row.key.startsWith('f:')
        const seat = row.key.startsWith('f:') ? 'f' : 'p'
        const seatLabel = seat + ':' + row.label
        if (row.label && seenSeatLabel.has(seatLabel)) continue
        if (!isStable && stableLabels.has(row.label)) continue
        seenKeys.add(row.key)
        if (row.label) seenSeatLabel.add(seatLabel)
        rows.push(row)
        if (rows.length >= MAX_ORDER_ROWS) break
      }

      const icons = {}
      const rawIcons = raw.icons && typeof raw.icons === 'object' ? raw.icons : {}
      for (const [key, value] of Object.entries(rawIcons)) {
        if (Object.keys(icons).length >= MAX_ICONS) break
        const name = String(key).trim().slice(0, MAX_LABEL)
        if (!name) continue
        if (typeof value !== 'string' || !value.startsWith('data:image/')) continue
        icons[name] = value
      }

      // The plugin page names its cards differently from the rail (package name
      // vs label), so its overrides are keyed by the card title itself.
      const pageIcons = {}
      const rawPageIcons = raw.pageIcons && typeof raw.pageIcons === 'object' ? raw.pageIcons : {}
      for (const [key, value] of Object.entries(rawPageIcons)) {
        if (Object.keys(pageIcons).length >= MAX_ICONS) break
        const name = String(key).trim().slice(0, MAX_LABEL)
        if (!name) continue
        if (typeof value !== 'string' || !value.startsWith('data:image/')) continue
        pageIcons[name] = value
      }

      const rawFigure = raw.figure && typeof raw.figure === 'object' ? raw.figure : {}
      const figureSrc = typeof rawFigure.src === 'string' && rawFigure.src.startsWith('data:image/') ? rawFigure.src : ''

      const rawTheme = raw.theme && typeof raw.theme === 'object' ? raw.theme : {}
      const accent = typeof rawTheme.accent === 'string' && /^#[0-9a-fA-F]{6}$/.test(rawTheme.accent) ? rawTheme.accent : ''

      return {
        v: 3,
        on: raw.on === true,
        wallpaper: {
          src,
          blur: clampNumber(wall.blur, 0, 40, base.wallpaper.blur),
          dim: clampNumber(wall.dim, 0, 0.9, base.wallpaper.dim),
          sideAlpha: clampNumber(wall.sideAlpha, 0.2, 1, base.wallpaper.sideAlpha),
          panelAlpha: clampNumber(wall.panelAlpha, 0, 1, base.wallpaper.panelAlpha),
          width: clampNumber(wall.width, 0, 10000, 0),
          height: clampNumber(wall.height, 0, 10000, 0),
        },
        order: { enabled: rawOrder.enabled === true, rows },
        icons,
        pageIcons,
        figure: {
          src: figureSrc,
          alpha: clampNumber(rawFigure.alpha, 0.2, 1, base.figure.alpha),
          size: clampNumber(rawFigure.size, 12, 70, base.figure.size),
          side: rawFigure.side === 'left' ? 'left' : 'right',
          dx: clampNumber(rawFigure.dx, -50, 50, 0),
          dy: clampNumber(rawFigure.dy, -50, 50, 0),
          leftSrc:
            typeof rawFigure.leftSrc === 'string' && rawFigure.leftSrc.startsWith('data:image/')
              ? rawFigure.leftSrc
              : '',
          leftAlpha: clampNumber(rawFigure.leftAlpha, 0.2, 1, base.figure.leftAlpha),
          leftSize: clampNumber(rawFigure.leftSize, 12, 70, base.figure.leftSize),
          leftDx: clampNumber(rawFigure.leftDx, -50, 50, 0),
          leftDy: clampNumber(rawFigure.leftDy, -50, 50, 0),
          // WHY: `rawSrc` is the reversible copy the cutout wrote over; a value
          // that is not an image is dropped rather than kept as a broken URL.
          rawSrc:
            typeof rawFigure.rawSrc === 'string' && rawFigure.rawSrc.startsWith('data:image/')
              ? rawFigure.rawSrc
              : '',
          rawLeftSrc:
            typeof rawFigure.rawLeftSrc === 'string' && rawFigure.rawLeftSrc.startsWith('data:image/')
              ? rawFigure.rawLeftSrc
              : '',
          // 0 none · 1 border flood fill · 2 picked colour · 3 luminance
          cutout: clampNumber(rawFigure.cutout, 0, 3, 0),
          tolerance: clampNumber(rawFigure.tolerance, 0, 80, 28),
        },
        sidebarTone: raw.sidebarTone === 'dark' ? 'dark' : 'light',
        frame: raw.frame === 'gold' ? 'gold' : 'none',
        theme: {
          accent,
          radius: clampNumber(rawTheme.radius, 0, 24, DEFAULT_THEME.radius),
          density: clampNumber(rawTheme.density, 70, 140, DEFAULT_THEME.density),
        },
        // Keep this last: `defaultSettings()` lists `theme` before `glass`, and
        // the round-trip test compares key order through JSON.
        glass: clampNumber(raw.glass, 0, 100, 60),
      }
    }

    /** Whether the wallpaper layer should be active at all. */
    function isActive(settings) {
      return settings.on === true && typeof settings.wallpaper.src === 'string' && settings.wallpaper.src.length > 0
    }

    /** Whether any decoration is on — the root attribute gates every rule. */
    function hasAnyDecor(settings) {
      const theme = settings.theme || DEFAULT_THEME
      const themeOn = theme.accent !== '' || theme.radius > 0 || theme.density !== DEFAULT_THEME.density
      // WHY order counts: `applyOrder` is only reached when this returns true.
      // Without this term, turning on the sidebar order alone saved the plan and
      // said "已固定" in the panel while the page took the early-return branch
      // and never wrote a single CSS `order` — the feature looked dead.
      const orderOn = Boolean(settings.order && settings.order.enabled === true)
      return (
        isActive(settings) ||
        Object.keys(settings.icons || {}).length > 0 ||
        Object.keys(settings.pageIcons || {}).length > 0 ||
        (settings.figure &&
          ((typeof settings.figure.src === 'string' && settings.figure.src.length > 0) ||
            (typeof settings.figure.leftSrc === 'string' && settings.figure.leftSrc.length > 0))) ||
        settings.sidebarTone === 'dark' ||
        settings.frame === 'gold' ||
        // Glass only counts when it will actually paint: it needs a photo
        // behind it, otherwise the layer is a no-op and must not keep the
        // stylesheet alive.
        (isActive(settings) && clampNumber(settings.glass, 0, 100, 0) > 0) ||
        themeOn ||
        orderOn
      )
    }

    /** Scale a source box down to fit a maximum width; never upscales. */
    function fitWithin(width, height, maxWidth) {
      if (!(width > 0) || !(height > 0)) return { width: 1, height: 1 }
      if (width <= maxWidth) return { width: Math.round(width), height: Math.round(height) }
      const scale = maxWidth / width
      return { width: Math.round(width * scale), height: Math.round(height * scale) }
    }

    /** Approximate rendered byte size of a data URL payload. */
    function dataUrlBytes(dataUrl) {
      if (typeof dataUrl !== 'string') return 0
      const comma = dataUrl.indexOf(',')
      if (comma < 0) return 0
      return Math.floor((dataUrl.length - comma - 1) * 0.75)
    }

    /**
     * The stylesheet for one settings object.
     *
     * Pure: no DOM, no globals needed beyond the passed object, so the tests
     * exercise the exact string that ships. An inactive plan returns `''` and
     * the caller then removes the tag — an empty rule block would keep a dead
     * stylesheet around.
     */
    function buildCss(settings, darkTheme) {
      const rules = []
      if (isActive(settings)) {
        const wall = settings.wallpaper
        const blur = clampNumber(wall.blur, 0, 40, 0)
        const dim = clampNumber(wall.dim, 0, 0.9, 0.38)
        const sidePct = Math.round(clampNumber(wall.sideAlpha, 0.2, 1, 0.72) * 100)
        // 0 is intentional: "let the wallpaper show through completely" is the
        // advertised point of the mode, and clamping here silently removed it.
        const panelPct = Math.round(clampNumber(wall.panelAlpha, 0, 1, 0.86) * 100)
        const veil = 'rgba(8,10,18,' + dim + ')'
        rules.push(
          // WHY: `body::before` sits at `z-index:-1`, so any opaque fill on
          // `body` itself paints straight over the photograph. The host started
          // shipping a white body; clearing it is what lets the wallpaper
          // through. `html` stays untouched (it is already transparent).
          'html[' + ROOT_ATTR + '] body {',
          '  background-color: transparent !important;',
          '}',
          'html[' + ROOT_ATTR + '] body::before {',
          '  content: "";',
          '  position: fixed;',
          '  inset: -6%;',
          '  z-index: -1;',
          '  pointer-events: none;',
          '  background-image: linear-gradient(' + veil + ', ' + veil + '), url("' + wall.src + '");',
          '  background-size: cover;',
          '  background-position: center;',
          '  filter: blur(' + blur + 'px);',
          '}',
          'html[' + ROOT_ATTR + '] [class*="_frame"] {',
          '  background-color: transparent !important;',
          '}',
          'html[' + ROOT_ATTR + '] [class*="_centerCol"] {',
          // Two declarations on purpose: the first is a readable fallback for an
          // engine without color-mix, the second is the translucent layer.
          '  background-color: var(--dsw-alias-bg-base) !important;',
          '  background-color: color-mix(in srgb, var(--dsw-alias-bg-base) ' + panelPct + '%, transparent) !important;',
          '}',
          // The centre's own fill is the ONE shared ancestor of every panel page,
          // so the page wrappers go clear and every plugin — whatever its internal
          // class names are — shows the same translucent base.
          'html[' + ROOT_ATTR + '] [class*="_centerCol"] [class*="_root"],',
          'html[' + ROOT_ATTR + '] [class*="_centerCol"] [class*="_mainPanel"] {',
          '  background-color: transparent !important;',
          '}',
          'html[' + ROOT_ATTR + '] [class*="_sidebarCol"] {',
          '  background: color-mix(in srgb,',
          '    var(--dsw-specific-sidebar-fill, var(--dsw-alias-bg-layer-1)) ' + sidePct + '%,',
          '    transparent) !important;',
          '}',
          // The column is only the outermost box: the sidebar's own root inside it
          // still paints an opaque fill, so the column's translucency would sit
          // behind a white panel. Both inner roots go transparent, the column
          // keeps the one translucent fill above.
          'html[' + ROOT_ATTR + '] [class*="_sidebarCol"] [class*="_root"] {',
          '  background-color: transparent !important;',
          '}',
          // The centre's root keeps a translucent fill instead of going clear:
          // the chat text sits directly on it, and a fully transparent panel puts
          // dark ink on a dark photograph.
          'html[' + ROOT_ATTR + '] [class*="_centerCol"] [class*="_root"] {',
          '  background-color: transparent !important;',
          '}',
        )
      }

      // Icon overrides: the painter (applyIcons) stamps data-pb-icon and puts the
      // image on the glyph box; these rules hide the contributor's own glyph.
      if (Object.keys(settings.icons || {}).length > 0) {
        rules.push(
          'html[' + ROOT_ATTR + '] [data-pb-icon] > svg,',
          'html[' + ROOT_ATTR + '] [data-pb-icon] > img {',
          '  display: none !important;',
          '}',
          'html[' + ROOT_ATTR + '] [data-pb-icon] {',
          '  background-size: contain !important;',
          '  background-repeat: no-repeat !important;',
          '  background-position: center !important;',
          '}',
        )
      }

      // Figure layer: one image floating in a bottom corner of the centre column.
      const figure = settings.figure || {}
      if (typeof figure.src === 'string' && figure.src.length > 0) {
        const size = clampNumber(figure.size, 12, 70, 34)
        const alpha = clampNumber(figure.alpha, 0.2, 1, 0.92)
        const side = figure.side === 'left' ? 'left' : 'right'
        const dx = clampNumber(figure.dx, -50, 50, 0)
        const dy = clampNumber(figure.dy, -50, 50, 0)
        rules.push(
          'html[' + ROOT_ATTR + '] [class*="_centerCol"] {',
          '  position: relative;',
          '}',
          'html[' + ROOT_ATTR + '] [class*="_centerCol"]::after {',
          '  content: "";',
          '  position: absolute;',
          '  bottom: ' + dy + '%;',
          '  ' + side + ': ' + dx + '%;',
          '  width: ' + size + '%;',
          '  height: ' + Math.round(size * 1.6) + '%;',
          '  max-height: 68vh;',
          '  background-image: url("' + figure.src + '");',
          '  background-size: contain;',
          '  background-repeat: no-repeat;',
          '  background-position: bottom ' + side + ';',
          '  pointer-events: none;',
          '  opacity: ' + alpha + ';',
          '  z-index: 200;',
          '}',
        )
      }
      // Optional second figure on the LEFT. The original corner figure above is
      // untouched — this is the "pair" the reference skins wear, kept opt-in so
      // the single-look board stays exactly as it was tuned.
      if (typeof figure.leftSrc === 'string' && figure.leftSrc.length > 0) {
        const leftSize = clampNumber(figure.leftSize, 12, 70, 30)
        const leftAlpha = clampNumber(figure.leftAlpha, 0.2, 1, 0.86)
        const leftDx = clampNumber(figure.leftDx, -50, 50, 0)
        const leftDy = clampNumber(figure.leftDy, -50, 50, 0)
        rules.push(
          'html[' + ROOT_ATTR + '] [class*="_centerCol"] {',
          '  position: relative;',
          '}',
          'html[' + ROOT_ATTR + '] [class*="_centerCol"]::before {',
          '  content: "";',
          '  position: absolute;',
          '  bottom: ' + leftDy + '%;',
          '  left: ' + leftDx + '%;',
          '  width: ' + leftSize + '%;',
          '  height: ' + Math.round(leftSize * 1.6) + '%;',
          '  max-height: 68vh;',
          '  background-image: url("' + figure.leftSrc + '");',
          '  background-size: contain;',
          '  background-repeat: no-repeat;',
          '  background-position: bottom left;',
          '  pointer-events: none;',
          '  opacity: ' + leftAlpha + ';',
          '  z-index: 200;',
          '}',
        )
      }
      // Dark rail: deep indigo glass with warm text, the way the reference
      // skins read. Off by default so the clean light rail stays the norm.
      // Plain rgba instead of color-mix: the older Electron some test builds
      // ship does not parse color-mix and drops the whole declaration.
      if (settings.sidebarTone === 'dark') {
        rules.push(
          'html[' + ROOT_ATTR + '] [class*="_sidebarCol"] {',
          '  background-color: rgba(20, 26, 51, 0.82) !important;',
          '}',
          // The rail paints its own opaque panel inside the column; clearing
          // `background` (not just background-color) is what lets the dark fill
          // above show through — the same trap the centre column had.
          'html[' + ROOT_ATTR + '] [class*="_sidebarCol"] [class*="_root"] {',
          '  background: transparent !important;',
          '}',
          'html[' + ROOT_ATTR + '] [class*="_sidebarCol"] [class*="_panelList"] {',
          '  background: transparent !important;',
          '}',
          'html[' + ROOT_ATTR + '] [class*="_panelRow"] {',
          '  color: #f3e9d8 !important;',
          '}',
        )
      }
      // Warm frame. `outline` is the probe that actually shows on the shell:
      // its own `_frame` rules win over a plain border (tested), but outline is
      // a separate property that nothing else in the shell writes.
      if (settings.frame === 'gold') {
        rules.push(
          'html[' + ROOT_ATTR + '] [class*="_frame"] {',
          '  position: relative;',
          '  outline: 3px solid rgba(200, 160, 100, 1) !important;',
          '  outline-offset: -2px !important;',
          '  box-shadow: inset 0 0 0 2px rgba(212, 175, 122, 0.7), inset 0 0 40px rgba(212, 175, 122, 0.1) !important;',
          '}',
          'html[' + ROOT_ATTR + '] [class*="_frame"]::after {',
          '  content: "";',
          '  position: absolute;',
          '  inset: 6px;',
          '  border: 1px solid rgba(212, 175, 122, 0.35);',
          '  border-radius: 8px;',
          '  pointer-events: none;',
          '  z-index: 1;',
          '}',
        )
      }
      // When the centre goes nearly clear the wallpaper shows through; a soft
      // light text shadow keeps thin labels legible on busy art.
      if (clampNumber(settings.wallpaper.panelAlpha, 0, 1, 0.86) < 0.5) {
        rules.push(
          'html[' + ROOT_ATTR + '] [class*="_centerCol"] [class*="_root"] {',
          '  text-shadow: 0 1px 2px rgba(255, 255, 255, 0.55);',
          '}',
        )
      }
      const theme = settings.theme || DEFAULT_THEME
      if (theme.accent !== '') {
        rules.push('html[' + ROOT_ATTR + '] {', '  --dsw-alias-brand-primary: ' + theme.accent + ';', '}')
      }
      if (theme.radius > 0) {
        rules.push(
          'html[' + ROOT_ATTR + '] {',
          '  --dsw-radius-sm: ' + Math.max(2, Math.round(theme.radius / 2)) + 'px;',
          '  --dsw-radius-md: ' + theme.radius + 'px;',
          '  --dsw-radius-lg: ' + (theme.radius + 4) + 'px;',
          '}',
        )
      }
      if (theme.density !== DEFAULT_THEME.density) {
        const padding = Math.round((12 * theme.density) / 100)
        const gap = Math.max(2, Math.round((6 * theme.density) / 100))
        rules.push(
          'html[' + ROOT_ATTR + '] [class*="_sidebarCol"] [class*="_root"] {',
          '  --dsh-sidebar-row-padding: ' + padding + 'px;',
          '  --dsh-sidebar-label-gap: ' + gap + 'px;',
          '}',
        )
      }
      // Whole-UI glass. DSH paints every surface (this shell, plugin pages,
      // settings, dialogs) from `--dsw-alias-*` variables, so overriding those
      // ONCE makes all of them translucent — including plugins installed later,
      // whose own CSS only ever reads the same variables. One rule set, no
      // per-plugin work, and no class names to chase.
      //
      // WHY `effGlass`: with no wallpaper there is nothing behind the shell but
      // flat colour, so a white veil only washes the UI out. Glass only earns
      // its keep when a photo is behind it.
      const glass = clampNumber(settings.glass, 0, 100, 0)
      const effGlass = isActive(settings) ? glass : 0
      if (effGlass > 0) {
        const strength = effGlass / 100
        // 0% keeps the untouched solid surface, 100% leaves a 2% veil so pure
        // white never fully disappears (a 0-alpha surface looks broken).
        const base = (1 - strength) * 0.92 + 0.02
        // WHY ascending: higher layers sit closer to the reader, so they must be
        // MORE solid than the page behind them, not less. The old 0.9/0.8/0.7
        // made cards the *most* transparent surface on screen.
        const layer1 = base
        const layer2 = Math.min(0.95, base * 1.06 + 0.01)
        const layer3 = Math.min(0.95, base * 1.12 + 0.02)
        const fixed = (value) => value.toFixed(3)
        // WHY two palettes: every surface used to be hardcoded white, so a dark
        // host theme got a white veil over light text — inverted contrast and
        // unreadable. The caller passes the live theme, and the veil flips with
        // it; the alpha maths stay identical.
        const tint = darkTheme === true ? 'rgba(18, 20, 28, ' : 'rgba(255, 255, 255, '
        const white = (alpha) => tint + fixed(alpha) + ')'
        rules.push(
          // The top bar goes transparent together with the wallpaper; only a
          // divider stays (no dark slab).
          // The divider uses the host token so it stays visible on a pale photo
          // (a white hairline disappeared there).
          // WHY no backdrop-filter here: a blur pass turns the strip into pale
          // frosted glass on a light wallpaper, which reads as a white band and
          // was exactly what had to go. Plain transparent only.
          'html[' + ROOT_ATTR + '] [class*="_header"],',
          'html[' + ROOT_ATTR + '] [class*="_titleRow"],',
          'html[' + ROOT_ATTR + '] [class*="_titleCluster"] {',
          '  background: transparent !important;',
          '  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.12)) !important;',
          '  box-shadow: none !important;',
          '  backdrop-filter: none !important;',
          '}',
          // The composer: a barely-there fill plus one hairline, no hard box.
          // The composer: the square outlines go, but the rounded
          // pill inside stays. So the composer containers go fully flat (no
          // background, no border, no shadow, no radius) and only the inner
          // elements that already carry a round shape stay as they are.
          'html[' + ROOT_ATTR + '] textarea,',
          'html[' + ROOT_ATTR + '] [contenteditable="true"],',
          'html[' + ROOT_ATTR + '] [class*="_input"],',
          'html[' + ROOT_ATTR + '] [class*="_inputWrap"],',
          'html[' + ROOT_ATTR + '] [class*="_composer"] {',
          '  background: transparent !important;',
          '  border: 0 !important;',
          '  box-shadow: none !important;',
          '  outline: 0 !important;',
          '}',
          // The composer's outer shell: the square outlines go, but
          // the rounded pill keeps a little white so you can still find where to
          // type. A trace of fill plus a hairline gives that without a box.
          'html[' + ROOT_ATTR + '] [class*="_card"] {',
          '  background-color: ' + white(layer1 * 0.42) + ' !important;',
          '  border: 0 !important;',
          '  box-shadow: none !important;',
          '}',
          // Primary buttons ("新会话" and friends). The host may spell the suffix
          // `_button` rather than `_btn`, so both are matched. The hairline uses
          // the host border token: a white one read as a stray white box on a
          // pale wallpaper.
          'html[' + ROOT_ATTR + '] button[class*="_btn"],',
          'html[' + ROOT_ATTR + '] button[class*="_button"],',
          'html[' + ROOT_ATTR + '] [class*="_newSession"],',
          'html[' + ROOT_ATTR + '] [class*="_primaryButton"] {',
          '  background-color: ' + white(layer1 * 0.42) + ' !important;',
          '  border: 1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.10)) !important;',
          '  box-shadow: none !important;',
          '}',
          // The status strip at the bottom (tok/s, cache, mic, zoom) is the last
          // pale band. It is a footer-ish container, so match the common
          // suffixes instead of guessing one.
          'html[' + ROOT_ATTR + '] [class*="_statusBar"],',
          'html[' + ROOT_ATTR + '] [class*="_statusbar"],',
          'html[' + ROOT_ATTR + '] [class*="_footer"],',
          'html[' + ROOT_ATTR + '] [class*="_bottomBar"],',
          'html[' + ROOT_ATTR + '] [class*="_composerBar"],',
          'html[' + ROOT_ATTR + '] [class*="_sessionTabs"] {',
          '  background: transparent !important;',
          '  border-top: 1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.08)) !important;',
          '  box-shadow: none !important;',
          '  backdrop-filter: none !important;',
          '}',
          // The actual glass: every surface variable, inherited by the shell
          // and by any plugin page that reads them.
          'html[' + ROOT_ATTR + '] [class*="_frame"],',
          'html[' + ROOT_ATTR + '] [class*="_frame"] * {',
          '  --dsw-alias-bg-base: ' + white(base) + ' !important;',
          '  --dsw-alias-bg-layer-1: ' + white(layer1) + ' !important;',
          '  --dsw-alias-bg-layer-2: ' + white(layer2) + ' !important;',
          '  --dsw-alias-bg-layer-3: ' + white(layer3) + ' !important;',
          '  --dsw-alias-card-tile-fill: ' + white(layer1) + ' !important;',
          '  --dsw-alias-settings-card-fill: ' + white(layer1) + ' !important;',
          '  --dsw-alias-interactive-bg-hover-accent: ' + white(layer1 + 0.04) + ' !important;',
          '  --dsw-alias-button-floating-fill: ' + white(layer1) + ' !important;',
          '}',
          // Pure Beauty's own cards follow the same glass: the panel keeps a
          // hairline so the cards still read as cards, but no white box.
          'html[' + ROOT_ATTR + '] .pb-card {',
          '  background: ' + white(layer1) + ' !important;',
          '  border-color: var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.10)) !important;',
          '}',
          // Catch-all for plugin pages that paint their own containers in raw
          // rgb instead of reading the tokens above.
          //
          // WHY `:where()` and no `!important`: at full specificity this rule
          // outranked everything else in the file — including `.pb-card`, which
          // it silently erased. `:where()` contributes zero specificity, so the
          // catch-all only fills in where nothing else painted, and every
          // deliberate rule above keeps winning.
          // WHY the exclusion list: menus, dialogs, popovers, overlays and
          // selected rows depend on having a fill; clearing those puts text
          // straight onto the photograph. The sidebar column is excluded too:
          // with `sidebarTone: 'dark'` its warm-white labels need their dark
          // rail, and they cannot both be transparent.
          'html[' + ROOT_ATTR + '] [class*="_frame"] :where(div):not(',
          '  [class*="_btn"], [class*="_button"], [class*="_tab"],',
          '  [class*="_input"], [class*="_card"], [class*="_badge"],',
          '  [class*="_chip"], [class*="_menu"], [class*="_popover"],',
          '  [class*="_dialog"], [class*="_modal"], [class*="_overlay"],',
          '  [class*="_selected"], [class*="_sidebarCol"], [class*="_toast"],',
          '  [role="menu"], [role="dialog"], [role="listbox"], [aria-selected="true"]',
          ') {',
          '  background-color: transparent;',
          '}',
        )
      }
      return rules.join('\n')
    }

    // ---------------------------------------------------------------- 存储

    /** Slider writes are coalesced for this long before they hit the disk. */
    const THROTTLE_MS = 150

    /**
     * Split one settings object into the small parameter half and the image half.
     *
     * WHY: the images are hundreds of KB of base64 and never change while a
     * slider moves. Keeping them in their own key is what makes a throttled
     * parameter write cheap instead of a full re-serialization.
     */
    function splitSettings(settings) {
      const figure = settings.figure || {}
      const params = {
        v: settings.v,
        on: settings.on,
        wallpaper: { ...settings.wallpaper, src: '' },
        order: settings.order,
        icons: {},
        pageIcons: {},
        figure: { ...figure, src: '', leftSrc: '', rawSrc: '', rawLeftSrc: '' },
        sidebarTone: settings.sidebarTone,
        frame: settings.frame,
        theme: settings.theme,
        // WHY: omitting this is what made the glass value die on reload — the
        // panel wrote it, `splitSettings` dropped it, and every restart read 0.
        glass: settings.glass,
      }
      const images = {
        wallpaper: settings.wallpaper.src,
        figure: { src: figure.src, leftSrc: figure.leftSrc, rawSrc: figure.rawSrc, rawLeftSrc: figure.rawLeftSrc },
        icons: settings.icons,
        pageIcons: settings.pageIcons,
      }
      return { params, images }
    }

    /** Put the two halves back together; `normalizeSettings` defends the result. */
    function joinSettings(params, images) {
      const base = params && typeof params === 'object' ? params : {}
      const img = images && typeof images === 'object' ? images : {}
      const figure = base.figure && typeof base.figure === 'object' ? base.figure : {}
      const imgFigure = img.figure && typeof img.figure === 'object' ? img.figure : {}
      return {
        ...base,
        wallpaper: {
          ...(base.wallpaper && typeof base.wallpaper === 'object' ? base.wallpaper : {}),
          src: typeof img.wallpaper === 'string' ? img.wallpaper : '',
        },
        icons: img.icons && typeof img.icons === 'object' ? img.icons : {},
        pageIcons: img.pageIcons && typeof img.pageIcons === 'object' ? img.pageIcons : {},
        figure: {
          ...figure,
          src: typeof imgFigure.src === 'string' ? imgFigure.src : '',
          leftSrc: typeof imgFigure.leftSrc === 'string' ? imgFigure.leftSrc : '',
          rawSrc: typeof imgFigure.rawSrc === 'string' ? imgFigure.rawSrc : '',
          rawLeftSrc: typeof imgFigure.rawLeftSrc === 'string' ? imgFigure.rawLeftSrc : '',
        },
      }
    }

    /**
     * A cheap fingerprint of everything in the image half.
     *
     * WHY: comparing the serialized payload would cost exactly the
     * re-serialization the split was meant to avoid. Lengths plus counts change
     * for every possible image edit and cost O(1) for the four big fields.
     */
    function imageSignature(settings) {
      const figure = settings.figure || {}
      const icons = settings.icons || {}
      const pageIcons = settings.pageIcons || {}
      let iconBytes = 0
      for (const value of Object.values(icons)) iconBytes += typeof value === 'string' ? value.length : 0
      for (const value of Object.values(pageIcons)) iconBytes += typeof value === 'string' ? value.length : 0
      return [
        String((settings.wallpaper.src || '').length),
        String((figure.src || '').length),
        String((figure.leftSrc || '').length),
        String((figure.rawSrc || '').length),
        String((figure.rawLeftSrc || '').length),
        String(Object.keys(icons).length),
        String(Object.keys(pageIcons).length),
        String(iconBytes),
      ].join(':')
    }

    /** Parse one stored key; a corrupted or missing key reads as null. */
    function readStored(key) {
      try {
        if (typeof localStorage === 'undefined' || localStorage === null) return null
        const raw = localStorage.getItem(key)
        if (raw === null) return null
        const parsed = JSON.parse(raw)
        return parsed && typeof parsed === 'object' ? parsed : null
      } catch (error) {
        return null
      }
    }

    let lastImageSig = null
    let persistPending = null
    let persistTimer = 0

    /** Write both halves now; returns the failure name or null. */
    function persistNow(settings, forceImages) {
      let error = null
      const { params, images } = splitSettings(settings)
      try {
        if (typeof localStorage !== 'undefined' && localStorage !== null) {
          localStorage.setItem(STORE_KEY, JSON.stringify(params))
          const signature = imageSignature(settings)
          // WHY: skip the big write when nothing in it changed. Forcing it is
          // only needed when an undo restores an older image payload.
          if (forceImages === true || signature !== lastImageSig) {
            localStorage.setItem(IMAGE_STORE_KEY, JSON.stringify(images))
            lastImageSig = signature
          }
        }
      } catch (failure) {
        error = String((failure && failure.name) || (failure && failure.message) || failure)
      }
      return error
    }

    /** Write whatever the throttle is still holding. */
    function flushPersist() {
      if (persistTimer !== 0) {
        if (typeof window !== 'undefined') window.clearTimeout(persistTimer)
        persistTimer = 0
      }
      const pending = persistPending
      persistPending = null
      if (pending !== null) return persistNow(pending, false)
      return null
    }

    function readSettings() {
      try {
        if (typeof localStorage === 'undefined' || localStorage === null) return defaultSettings()
        const params = readStored(STORE_KEY)
        if (params !== null) {
          lastImageSig = null
          return normalizeSettings(joinSettings(params, readStored(IMAGE_STORE_KEY)))
        }
        // One-shot upgrade: v2 held everything in one key, v1 held wallpaper only.
        for (const legacyKey of [LEGACY_STORE_KEY, LEGACY_V1_KEY]) {
          const legacy = readStored(legacyKey)
          if (legacy === null) continue
          const migrated = normalizeSettings(legacy)
          // WHY: the old key is removed only after the split write succeeded —
          // a full quota must not leave the user with no settings at all.
          if (persistNow(migrated, true) === null) {
            try {
              localStorage.removeItem(legacyKey)
            } catch (error) {
              // Keep the legacy key: harmless, and the next read still works.
            }
          }
          return migrated
        }
        return defaultSettings()
      } catch (error) {
        return defaultSettings()
      }
    }

    const listeners = new Set()

    /** Subscribe to settings writes; returns the unsubscribe function. */
    function subscribeSettings(listener) {
      listeners.add(listener)
      return function () {
        listeners.delete(listener)
      }
    }

    /**
     * Persist one settings object and notify the layer.
     *
     * `options.delay` coalesces the disk write (sliders); the in-memory notify
     * still happens immediately, so the page reacts at input speed. Anything
     * that changes an image must not be delayed — the user just picked a file.
     */
    function writeSettings(next, options) {
      const opts = options || {}
      const normalized = normalizeSettings(next)
      let error = null
      if (opts.delay === true) {
        persistPending = normalized
        if (persistTimer === 0 && typeof window !== 'undefined') {
          persistTimer = window.setTimeout(() => {
            persistTimer = 0
            flushPersist()
          }, THROTTLE_MS)
        }
      } else {
        // A pending throttled write is stale the moment a full write happens.
        if (persistTimer !== 0) {
          if (typeof window !== 'undefined') window.clearTimeout(persistTimer)
          persistTimer = 0
        }
        persistPending = null
        error = persistNow(normalized, opts.images === true)
      }
      for (const listener of listeners) listener(normalized)
      return error
    }

    // --- undo stack -----------------------------------------------------------
    // WHY: cutout, crop and file-pick all overwrite an image the user may want
    // back. The stack stores settings objects whose image fields are the SAME
    // strings (JS strings are shared by reference), so ten steps cost ten small
    // objects, not ten copies of the artwork.
    const undoStack = []
    const undoListeners = new Set()

    function emitUndo() {
      for (const listener of undoListeners) listener(undoStack.length)
    }

    function pushUndo(settings) {
      undoStack.unshift(settings)
      while (undoStack.length > UNDO_LIMIT) undoStack.pop()
      emitUndo()
    }

    function undoDepth() {
      return undoStack.length
    }

    function undoLast() {
      if (undoStack.length === 0) return null
      const previous = undoStack.shift()
      emitUndo()
      writeSettings(previous, { images: true })
      return previous
    }

    function subscribeUndo(listener) {
      undoListeners.add(listener)
      return function () {
        undoListeners.delete(listener)
      }
    }

    function clearUndo() {
      undoStack.length = 0
      emitUndo()
    }

    /** Remove every trace this plugin wrote to the page. */
    function resetSettings() {
      flushPersist()
      try {
        if (typeof localStorage !== 'undefined' && localStorage !== null) {
          localStorage.removeItem(STORE_KEY)
          localStorage.removeItem(IMAGE_STORE_KEY)
          localStorage.removeItem(LEGACY_STORE_KEY)
          // The v1 key is a fallback read, so leaving it behind would make an
          // old wallpaper reappear right after a "reset to default".
          localStorage.removeItem(LEGACY_V1_KEY)
        }
      } catch (error) {
        // Nothing to clear.
      }
      lastImageSig = null
      persistPending = null
      clearUndo()
      const next = defaultSettings()
      for (const listener of listeners) listener(next)
      return next
    }

    // ---------------------------------------------------------------- 应用

    let styleTag = null
    let appliedPlan = null
    // The sidebar observer and its pending frame: `observeSidebar` reassigns
    // these, `detachLayer` clears them. Both were dropped in the v3 rewrite and
    // every decoration pass then died with "sidebarObserver is not defined".
    let sidebarObserver = null
    let sidebarRaf = 0

    function ensureStyle() {
      if (typeof document === 'undefined') return null
      if (styleTag !== null && styleTag.isConnected) return styleTag
      styleTag = document.querySelector('style[' + STYLE_ATTR + ']')
      if (styleTag !== null) return styleTag
      styleTag = document.createElement('style')
      styleTag.setAttribute(STYLE_ATTR, '')
      styleTag.dataset.plugin = NS
      document.head.appendChild(styleTag)
      return styleTag
    }

    /**
     * Apply one plan to the live page.
     *
     * The stylesheet is cached per CSS string, but the row pass runs every time:
     * the sidebar re-renders on its own schedule and replaces row elements, so a
     * plan that never changed still has to be re-stamped onto the new nodes.
     */
    /**
     * Is the host running a dark theme right now?
     *
     * DSH paints from `--dsw-alias-bg-base`; reading its computed value is more
     * reliable than `prefers-color-scheme`, which follows the OS rather than the
     * app. A missing or unparseable value reads as light (the shipped default).
     */
    function isDarkTheme() {
      try {
        if (typeof document === 'undefined') return false
        const raw = getComputedStyle(document.documentElement).getPropertyValue('--dsw-alias-bg-base').trim()
        if (!raw) return false
        const match = raw.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i)
        if (match === null) return false
        const luma = 0.299 * Number(match[1]) + 0.587 * Number(match[2]) + 0.114 * Number(match[3])
        return luma < 128
      } catch (error) {
        return false
      }
    }

    function applySettings(settings) {
      if (typeof document === 'undefined') return
      // WHY read the theme here instead of inside buildCss: `buildCss` stays a
      // pure string builder (the tests depend on that), so the one DOM read
      // lives in the caller and is passed in.
      const css = buildCss(settings, isDarkTheme())
      const root = document.documentElement
      if (!hasAnyDecor(settings)) {
        if (styleTag !== null && styleTag.parentNode !== null) styleTag.parentNode.removeChild(styleTag)
        styleTag = null
        appliedPlan = null
        root.removeAttribute(ROOT_ATTR)
        clearRows()
        return
      }
      root.setAttribute(ROOT_ATTR, '')
      // Rewrite the stylesheet on every settings change. Comparing against the
      // last CSS string was rational, but a figure replaced with the exact same
      // length lands as the same string and the stale image stayed on screen —
      // the write is cheap and correctness wins.
      appliedPlan = css
      const tag = ensureStyle()
      if (tag !== null) tag.textContent = css
      applyOrder(settings)
      applyIcons(settings)
      applyPluginPageIcons(settings)
    }

    /** Take the layer off the page without touching the stored settings. */
    function detachLayer() {
      if (sidebarObserver !== null) {
        sidebarObserver.disconnect()
        sidebarObserver = null
      }
      if (sidebarRaf !== 0) {
        window.cancelAnimationFrame(sidebarRaf)
        sidebarRaf = 0
      }
      // Anything the throttle still holds would be lost with the page otherwise.
      flushPersist()
      appliedPlan = null
      const root = document.documentElement
      root.removeAttribute(ROOT_ATTR)
      if (styleTag !== null && styleTag.parentNode !== null) styleTag.parentNode.removeChild(styleTag)
      styleTag = null
      clearRows()
      clearPluginPageIcons()
    }

    /**
     * Momentary "show me the shipped look", used by the panel's hold key.
     *
     * WHY it is not detachLayer(): the observer and the stored plan have to stay
     * alive, because letting go must put the exact same look back.
     */
    function previewOff() {
      if (typeof document === 'undefined') return
      document.documentElement.removeAttribute(ROOT_ATTR)
      if (styleTag !== null) styleTag.textContent = ''
      clearRows()
      clearPluginPageIcons()
    }

    function previewOn(settings) {
      applySettings(settings)
    }

    // ---------------------------------------------------------------- 侧栏
    const ROW_ORDER_ATTR = 'data-pb-order'
    const ICON_ATTR = 'data-pb-icon'

    /**
     * The host context and the entries it registered, both optional.
     *
     * WHY: `entriesOfSlot` and `layout.selectPanel` are the documented doors.
     * They are probed once and remembered; every use is guarded, because a host
     * without them must simply fall back to the DOM instead of throwing.
     */
    let ctxRef = null
    let slotEntries = []

    function readSlotEntries(ctx) {
      slotEntries = []
      try {
        const slots = ctx && ctx.slots
        if (!slots || typeof slots.entriesOfSlot !== 'function') return
        const list = slots.entriesOfSlot('sidebar.panellist')
        if (!Array.isArray(list)) return
        for (const entry of list) {
          const options = entry && entry.options && typeof entry.options === 'object' ? entry.options : entry
          const id = options && typeof options.id === 'string' ? options.id : ''
          if (!id) continue
          let label = ''
          if (typeof options.label === 'string') label = options.label
          else if (typeof options.label === 'function') {
            try {
              const shown = options.label()
              if (typeof shown === 'string') label = shown
            } catch (error) {
              // A label function that throws is simply an unnamed entry.
            }
          }
          slotEntries.push({ id, label: label.slice(0, MAX_LABEL) })
        }
      } catch (error) {
        slotEntries = []
      }
    }

    /** The registered panel id whose label matches the row's text, or ''. */
    function slotIdForLabel(label) {
      if (!label) return ''
      for (const entry of slotEntries) {
        if (entry.label && entry.label === label) return entry.id
      }
      return ''
    }

    /** Open one panel through the shell's own layout service. */
    function openPanel(id) {
      try {
        const layout = (ctxRef && ctxRef.layout) || null
        if (layout && typeof layout.selectPanel === 'function') {
          layout.selectPanel(id)
          return true
        }
      } catch (error) {
        // No layout service: the caller tells the user instead.
      }
      return false
    }

    /**
     * Other plugins that own the rail order.
     *
     * WHY: dsh-railist hides the host rows and re-registers its own, and
     * dsh-entry-organizer writes `style.order` on the same nodes. Three writers
     * on one property is a re-stamp war the user sees as rows jumping. When
     * either is present this layer yields the order and keeps only its icons.
     */
    const RAILIST_BRAND = '__dshRailistActiveMount'
    const ENTRY_ORDER_KEY = 'dsh.entry-organizer.v1'
    let conflictCache = null

    function orderConflicts() {
      if (conflictCache !== null) return conflictCache
      const found = []
      try {
        if (typeof window !== 'undefined' && window[RAILIST_BRAND] !== undefined) found.push('dsh-railist')
      } catch (error) {
        // A locked-down window object simply reports no conflict.
      }
      try {
        if (
          typeof localStorage !== 'undefined' &&
          localStorage !== null &&
          localStorage.getItem(ENTRY_ORDER_KEY) !== null
        ) {
          found.push('入口编排')
        }
      } catch (error) {
        // Same: no storage, no conflict to report.
      }
      conflictCache = found
      return found
    }

    /** Re-read the marker on demand (the sidebar tab re-checks when opened). */
    function refreshConflicts() {
      conflictCache = null
      return orderConflicts()
    }

    /**
     * The two seats of the left column.
     *
     * WHY: the rail is not one list. The panel rows and the footer action row
     * live in two different flex containers, and CSS `order` is scoped to its
     * own container — so a single index across both would silently do nothing
     * for whichever seat came second. Each seat is therefore ordered inside
     * itself, using one shared plan so the two never contradict each other.
     */
    const SEAT_LISTS = [
      { id: 'panel', selector: '[class*="_panelList"]' },
      { id: 'footer', selector: '[class$="_footerActions"]' },
    ]

    /** The panel rows inside the sidebar's panel list, in document order. */
    function panelRows() {
      // The shell has rendered this list as a `<nav>` in some builds and a plain
      // div in others, so only the class suffix is required.
      const list = document.querySelector('[class*="_panelList"]')
      if (list === null) return []
      return Array.from(list.children).filter(
        (node) =>
          node instanceof HTMLElement &&
          (node.tagName === 'BUTTON' || node.querySelector('[data-slot="sidebar.panellist"]') !== null),
      )
    }

    /** The rows inside the footer action container, in document order. */
    function footerRows() {
      const list = document.querySelector('[class$="_footerActions"]')
      if (list === null) return []
      return Array.from(list.children).filter((node) => node instanceof HTMLElement)
    }

    /** The row's visible name: the identity the shell stamps on the DOM. */
    function rowLabel(row) {
      const text = (row.textContent || '').replace(/\s+/g, ' ').trim()
      return text.slice(0, MAX_LABEL)
    }

    /**
     * The row's stable identity.
     *
     * WHY the order changed: the host now exposes the registered entries
     * (`slots.entriesOfSlot`), which is the documented identity and does not
     * depend on React's internal fiber shape. The fiber walk stays as the
     * fallback for hosts without that API, and the label stays as the last
     * resort — a plan written by an older build still resolves.
     */
    function rowKey(row) {
      if (row === null || typeof row !== 'object') return ''
      const label = rowLabel(row)
      const fromSlot = slotIdForLabel(label)
      if (fromSlot !== '') return 'p:' + fromSlot
      const fromFiber = fiberPanelId(row)
      if (fromFiber !== '') return 'p:' + fromFiber
      return '~' + label
    }

    /** Every identity one row answers to, so an older plan still matches. */
    function rowKeyAliases(row) {
      const label = rowLabel(row)
      const keys = []
      const fromSlot = slotIdForLabel(label)
      const fromFiber = fiberPanelId(row)
      if (fromSlot !== '') keys.push('p:' + fromSlot)
      if (fromFiber !== '' && fromFiber !== fromSlot) keys.push('p:' + fromFiber)
      if (label) keys.push('~' + label)
      return keys
    }

    /** The panel id the shell registered, read out of the React fiber chain. */
    function fiberPanelId(row) {
      if (row === null || typeof row !== 'object') return ''
      const fiberName = Object.keys(row).find(
        (name) => name.startsWith('__reactFiber$') || name.startsWith('__reactInternalInstance$'),
      )
      if (fiberName === undefined) return ''
      let fiber = row[fiberName]
      let depth = 0
      while (fiber && depth < 40) {
        const props = fiber.memoizedProps
        if (props && typeof props === 'object') {
          if (typeof props.id === 'string' && props.id.length > 0) return props.id
          const entry = props.entry
          if (entry && typeof entry === 'object' && entry.options && typeof entry.options.id === 'string') {
            if (entry.options.id.length > 0) return entry.options.id
          }
        }
        fiber = fiber.return
        depth += 1
      }
      return ''
    }

    /** The stored position of one row, or -1 when the plan has never seen it. */
    function storedIndex(rows, key, label) {
      for (let index = 0; index < rows.length; index += 1) {
        const item = rows[index]
        if (item.key === key) return index
        // v1 records had no key; their label is the only identity they carry.
        if (item.key === '~' + item.label && item.label === label) return index
      }
      return -1
    }

    /**
     * Put the stored order onto the rows; `order` only works inside the flex list.
     *
     * Rows the plan does not mention (the shell's More launcher, a plugin that
     * arrived after the plan was saved) are pushed behind the listed rows with a
     * large order instead of keeping `order: 0`, which would interleave them.
     */
    /**
     * Put the stored order onto the rows; `order` only works inside the flex list.
     *
     * The position comes from `liveRows` — the same function the panel lists —
     * so the sidebar and the editor can never disagree about a row's place.
     * Rows that are not panel rows (the shell's More launcher, a row from
     * another slot) get a large order and keep their DOM order behind the rest.
     */
    function applyOrder(settings) {
      const seats = SEAT_LISTS.map((seat) => ({ seat, list: document.querySelector(seat.selector) })).filter(
        (item) => item.list !== null,
      )
      if (seats.length === 0) return
      // WHY yield first: another plugin owns this property right now, so the
      // only correct move is to take our own stamps off and leave the rest.
      const conflicts = orderConflicts()
      if (conflicts.length > 0) {
        for (const { list } of seats) {
          for (const child of Array.from(list.children)) {
            if (child instanceof HTMLElement && child.hasAttribute(ROW_ORDER_ATTR)) {
              child.style.removeProperty('order')
              child.removeAttribute(ROW_ORDER_ATTR)
            }
          }
        }
        if (typeof window !== 'undefined') {
          window.__pureBeautyOrder = {
            enabled: false,
            ordered: 0,
            matched: 0,
            unmatched: [],
            yielded: conflicts.slice(),
          }
        }
        return
      }
      const enabled = settings.order && settings.order.enabled === true
      const ordered = enabled ? liveRows(settings) : []
      // Two identities per row: the stored key (p:id or ~label) AND the label
      // alias. Whichever one the fiber chain yields this render still resolves
      // to the same position, which is what stops a whole plan from missing.
      const position = new Map()
      ordered.forEach((item, index) => {
        position.set(item.key, index)
        if (item.label) position.set('~' + item.label, index)
      })
      let matched = 0
      const unmatchedKeys = []
      for (const { seat, list } of seats) {
        const isFooter = seat.id === 'footer'
        Array.from(list.children).forEach((child, domIndex) => {
          if (!(child instanceof HTMLElement)) return
          if (!enabled) {
            // The shell puts a newly registered row at the TOP of the rail. With
            // no user order in force, only our own row is pushed to the bottom;
            // every other row is left exactly as the shell drew it. The label is
            // the fallback identity: when the fiber chain yields no panel id the
            // key is `~纯美`, and matching only `p:pure-beauty` would miss it.
            const isSelf = rowKey(child) === 'p:pure-beauty' || rowLabel(child) === '纯美'
            if (isSelf) {
              if (child.style.getPropertyValue('order') !== '9999') {
                child.style.setProperty('order', '9999', 'important')
              }
            } else if (child.hasAttribute(ROW_ORDER_ATTR)) {
              // Only the row this layer stamped is cleared: an inline `order`
              // written by another plugin is not ours to remove.
              child.style.removeProperty('order')
            }
            child.removeAttribute(ROW_ORDER_ATTR)
            return
          }
          const base = rowKey(child)
          const key = isFooter ? 'f:' + base : base
          let index = position.get(key)
          if (index === undefined) {
            // A plan written before the slot API existed used the fiber id; the
            // alias list is what keeps that plan matching instead of evaporating.
            for (const alias of rowKeyAliases(child)) {
              const found = position.get(isFooter ? 'f:' + alias : alias)
              if (found !== undefined) {
                index = found
                break
              }
            }
          }
          if (index === undefined) {
            if (unmatchedKeys.length < 6 && rowLabel(child)) unmatchedKeys.push(key)
          } else {
            matched += 1
          }
          const next = index === undefined ? String(1000 + domIndex) : String(index)
          // `!important` on the inline property survives a React re-render that
          // resets the row's own style attribute.
          if (child.style.getPropertyValue('order') !== next || child.style.getPropertyPriority('order') !== 'important') {
            child.style.setProperty('order', next, 'important')
          }
          child.setAttribute(ROW_ORDER_ATTR, '')
        })
      }
      if (typeof window !== 'undefined') {
        window.__pureBeautyOrder = { enabled, ordered: ordered.length, matched, unmatched: unmatchedKeys }
      }
    }

    /**
     * The plugin page's cards: each card's own icon lives in the card wrapper,
     * next to `_cardMain`. The title text is the only identity the page stamps,
     * so a user icon stored for that title replaces the shipped glyph there too.
     */
    function applyPluginPageIcons(settings) {
      const icons = settings.icons || {}
      const pageIcons = settings.pageIcons || {}
      if (typeof document === 'undefined') return
      for (const card of document.querySelectorAll('[class*="_cardMain"]')) {
        const title = card.querySelector('[class*="_cardTitle"]')
        const label = title === null ? '' : String(title.textContent || '').trim().slice(0, MAX_LABEL)
        const host = card.parentElement
        if (!label || host === null) continue
        const glyph = host.querySelector('svg,img')
        const dataUrl = pageIcons[label] || icons[label] || icons['~' + label]
        if (dataUrl) {
          if (glyph !== null) glyph.style.display = 'none'
          if (host.style.backgroundImage !== 'url("' + dataUrl + '")') {
            host.setAttribute('data-pb-icon-page', '')
            host.style.backgroundImage = 'url("' + dataUrl + '")'
            host.style.backgroundSize = 'contain'
            host.style.backgroundRepeat = 'no-repeat'
            host.style.backgroundPosition = 'center'
          }
        } else if (host.hasAttribute('data-pb-icon-page')) {
          host.removeAttribute('data-pb-icon-page')
          host.style.backgroundImage = ''
          if (glyph !== null) glyph.style.display = ''
        }
      }
    }

    /** Undo any plugin-page icon placement. */
    function clearPluginPageIcons() {
      if (typeof document === 'undefined') return
      for (const host of document.querySelectorAll('[data-pb-icon-page]')) {
        host.removeAttribute('data-pb-icon-page')
        host.style.backgroundImage = ''
        const glyph = host.querySelector('svg,img')
        if (glyph !== null) glyph.style.display = ''
      }
    }

    /** Put a user icon on the row's glyph box and hide the contributor's own. */
    function applyIcons(settings) {
      const icons = settings.icons || {}
      // WHY both seats: the order editor offers 换图标 on a footer row too and
      // saves its icon under `f:…`. Painting only the panel seat made that
      // write invisible — the icon sat in storage forever and never rendered.
      const seats = [
        { rows: panelRows(), prefix: '' },
        { rows: footerRows(), prefix: 'f:' },
      ]
      for (const seat of seats) {
        for (const row of seat.rows) {
          const key = seat.prefix + rowKey(row)
          const label = rowLabel(row)
          // `_panelGlyph` is the panel seat's box; the footer seat uses a
          // different wrapper, so fall back to the row's own first svg/img.
          const glyph =
            row.querySelector('[class*="_panelGlyph"]') || row.querySelector('[class*="Glyph"]') || row.querySelector('svg,img')
          if (glyph === null) continue
          const dataUrl = icons[key] || icons['~' + label]
          if (typeof dataUrl === 'string' && dataUrl.length > 0) {
            if (glyph.style.backgroundImage !== 'url("' + dataUrl + '")') {
              glyph.style.backgroundImage = 'url("' + dataUrl + '")'
            }
            glyph.setAttribute(ICON_ATTR, '')
          } else if (glyph.hasAttribute(ICON_ATTR)) {
            glyph.removeAttribute(ICON_ATTR)
            glyph.style.backgroundImage = ''
          }
        }
      }
    }

    /** Undo the row stamps only (the stylesheet and root attribute are separate). */
    function clearRows() {
      // WHY both seats: `applyOrder` stamps the footer seat as well, so clearing
      // only the panel seat left a stale `order` on the footer row after the
      // user turned the feature off — the row stayed where the plan put it.
      for (const seatRows of [panelRows(), footerRows()]) {
        for (const row of seatRows) {
          const order = row.style.getPropertyValue('order')
          // WHY the attribute: only a row this layer stamped is ours to clear. A
          // plain `order` written by another rail plugin stays where it is.
          if (order && (row.hasAttribute(ROW_ORDER_ATTR) || order === '9999')) {
            row.style.removeProperty('order')
          }
          row.removeAttribute(ROW_ORDER_ATTR)
          const glyph = row.querySelector('[class*="_panelGlyph"]')
          if (glyph !== null && glyph.hasAttribute(ICON_ATTR)) {
            glyph.removeAttribute(ICON_ATTR)
            glyph.style.backgroundImage = ''
          }
        }
      }
    }

    /**
     * Re-stamp the rows when the sidebar re-renders.
     *
     * One rAF coalesces a burst of mutations into one pass; staging is cheap
     * because every assignment is compared before it is written.
     */
    function observeSidebar(getSettings) {
      if (typeof MutationObserver !== 'function') return
      if (sidebarObserver !== null) return
      const list = document.querySelector('[class*="_panelList"]')
      if (list === null) {
        // The sidebar may mount after us; retry once on the next frame.
        sidebarRaf = window.requestAnimationFrame(() => {
          sidebarRaf = 0
          observeSidebar(getSettings)
        })
        return
      }
      sidebarObserver = new MutationObserver(() => {
        if (sidebarRaf !== 0) return
        sidebarRaf = window.requestAnimationFrame(() => {
          sidebarRaf = 0
          applySettings(getSettings())
        })
      })
      sidebarObserver.observe(list, { childList: true, subtree: true })
      // The list may have rendered BETWEEN the caller's applySettings and this
      // observer attaching, so no childList change would ever fire for it. One
      // direct pass closes that gap.
      applySettings(getSettings())
    }

    // ---------------------------------------------------------------- 图片

    function loadImage(file) {
      return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file)
        const image = new Image()
        image.onload = () => {
          URL.revokeObjectURL(url)
          resolve(image)
        }
        image.onerror = () => {
          URL.revokeObjectURL(url)
          reject(new Error('这张图片解码失败，换一张试试'))
        }
        image.src = url
      })
    }

    /** Re-encode one picked file into a bounded JPEG data URL. */
    async function fileToWallpaper(file, maxWidth) {
      if (!file || typeof file.type !== 'string' || !file.type.startsWith('image/')) {
        throw new Error('请选择图片文件（png / jpg / webp）')
      }
      const image = await loadImage(file)
      const naturalWidth = image.naturalWidth || image.width
      const naturalHeight = image.naturalHeight || image.height
      const size = fitWithin(naturalWidth, naturalHeight, maxWidth)
      const canvas = document.createElement('canvas')
      canvas.width = size.width
      canvas.height = size.height
      const context = canvas.getContext('2d')
      if (!context) throw new Error('浏览器没有提供 2D 画布，无法处理图片')
      context.drawImage(image, 0, 0, size.width, size.height)
      return {
        src: canvas.toDataURL('image/jpeg', 0.86),
        width: size.width,
        height: size.height,
        original: { width: naturalWidth, height: naturalHeight },
      }
    }

    /**
     * Re-encode one picked FIGURE file, keeping the alpha channel.
     *
     * Figures arrive already cut out (the user or an external tool did that).
     * Running them through `image/jpeg` would paint every transparent pixel
     * black, turning a clean character into a solid rectangle — so this path
     * uses WebP (alpha preserved, smaller) and falls back to PNG when this build
     * cannot encode WebP.
     */
    async function fileToFigure(file, maxWidth) {
      if (!file || typeof file.type !== 'string' || !file.type.startsWith('image/')) {
        throw new Error('请选择图片文件（png / jpg / webp）')
      }
      const image = await loadImage(file)
      const naturalWidth = image.naturalWidth || image.width
      const naturalHeight = image.naturalHeight || image.height
      const size = fitWithin(naturalWidth, naturalHeight, maxWidth)
      const canvas = document.createElement('canvas')
      canvas.width = size.width
      canvas.height = size.height
      const context = canvas.getContext('2d')
      if (!context) throw new Error('浏览器没有提供 2D 画布，无法处理图片')
      context.drawImage(image, 0, 0, size.width, size.height)
      const webp = canvas.toDataURL('image/webp', 0.9)
      const src = webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/png')
      return {
        src,
        width: size.width,
        height: size.height,
        original: { width: naturalWidth, height: naturalHeight },
      }
    }

    function formatBytes(bytes) {
      if (!(bytes > 0)) return '0 B'
      if (bytes < 1024) return bytes + ' B'
      if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + ' KB'
      return (bytes / 1024 / 1024).toFixed(2) + ' MB'
    }

    // ---------------------------------------------------------------- 样式

    const CSS = [
      '.pb-root{height:100%;overflow:auto;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);padding:26px 30px 64px;font-size:14px;line-height:1.65}',
      '.pb-shell{max-width:880px;margin:0 auto}',
      '.pb-eyebrow{font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:var(--dsw-alias-label-secondary);margin:0 0 6px}',
      '.pb-title{font-size:22px;font-weight:650;margin:0 0 8px}',
      '.pb-lede{margin:0 0 18px;color:var(--dsw-alias-label-secondary);max-width:64ch}',
      '.pb-tabs{display:flex;gap:4px;margin:0 0 18px;border-bottom:1px solid var(--dsw-alias-border-l1)}',
      '.pb-tab{font:inherit;font-size:13px;padding:8px 14px;border:0;border-bottom:2px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}',
      '.pb-tab.on{color:var(--dsw-alias-label-primary);border-bottom-color:var(--dsw-alias-brand-primary)}',
      '.pb-card{background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-radius:12px;padding:16px 18px;margin:0 0 12px}',
      '.pb-cardhead{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:0 0 4px}',
      '.pb-cardtitle{font-size:14px;font-weight:600;margin:0}',
      '.pb-cardnote{font-size:12px;color:var(--dsw-alias-label-secondary);margin:4px 0 0}',
      '.pb-row{display:flex;align-items:flex-start;gap:16px;padding:12px 0;border-top:1px solid var(--dsw-alias-border-l1)}',
      '.pb-row:first-of-type{border-top:0}',
      '.pb-rowtext{flex:1;min-width:0}',
      '.pb-rowtitle{font-size:13px;font-weight:600;line-height:20px}',
      '.pb-rowdesc{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);margin-top:2px}',
      '.pb-control{display:flex;align-items:center;gap:8px;margin-left:auto;flex:none}',
      '.pb-range{width:150px;accent-color:var(--dsw-alias-brand-primary)}',
      '.pb-value{font-size:12px;color:var(--dsw-alias-label-secondary);min-width:46px;text-align:right;font-variant-numeric:tabular-nums}',
      '.pb-btn{font:inherit;font-size:13px;padding:6px 12px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary);cursor:pointer}',
      '.pb-btn:hover{border-color:var(--dsw-alias-brand-primary)}',
      '.pb-btn.primary{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base)}',
      '.pb-btn.danger{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}',
      '.pb-btn.armed{border-color:var(--dsw-alias-state-warn-primary);color:var(--dsw-alias-state-warn-primary)}',
      '.pb-btn:disabled{opacity:.45;cursor:not-allowed}',
      '.pb-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}',
      '.pb-preview{margin:12px 0 0;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;overflow:hidden;background:var(--dsw-alias-bg-layer-2);aspect-ratio:16/9;display:flex;align-items:center;justify-content:center;position:relative}',
      '.pb-preview img{width:100%;height:100%;object-fit:cover;display:block}',
      '.pb-preview-empty{font-size:12px;color:var(--dsw-alias-label-secondary)}',
      '.pb-figure-stage{position:relative;margin:12px 0 0;display:flex;align-items:center;justify-content:center;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-2);overflow:hidden;cursor:grab;touch-action:none;user-select:none}',
      '.pb-figure-stage:active{cursor:grabbing}',
      '.pb-stagehint{position:absolute;right:8px;bottom:8px;font-size:11px;line-height:16px;padding:2px 8px;border-radius:999px;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);pointer-events:none}',
      '.pb-actionbar{position:sticky;top:0;z-index:5;display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 0 10px;margin:-6px 0 14px;background:var(--dsw-alias-bg-base);border-bottom:1px solid var(--dsw-alias-border-l1)}',
      '.pb-chip{font-size:12px;color:var(--dsw-alias-label-secondary);padding:3px 10px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);max-width:330px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.pb-banner{margin:0 0 12px;padding:8px 12px;border-radius:8px;font-size:12.5px;line-height:1.6;border:1px solid var(--dsw-alias-state-warn-primary);color:var(--dsw-alias-state-warn-primary)}',
      '.pb-meta{font-size:12px;color:var(--dsw-alias-label-secondary);margin:8px 0 0;font-variant-numeric:tabular-nums}',
      '.pb-note{color:var(--dsw-alias-label-secondary);font-size:12px;margin:10px 0 0}',
      '.pb-flash{margin:12px 0 0;padding:8px 12px;border-radius:8px;font-size:12.5px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2)}',
      '.pb-flash.error{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}',
      '.pb-soon{border:1px dashed var(--dsw-alias-border-l2);border-radius:10px;padding:14px 16px;color:var(--dsw-alias-label-secondary);font-size:12.5px}',
      '.pb-sort{display:flex;flex-direction:column;gap:3px;margin:10px 0 0}',
      '.pb-sort-item{display:flex;align-items:center;gap:10px;padding:6px 9px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-2);cursor:grab}',
      '.pb-sort-item.dragging{opacity:.4}',
      '.pb-sort-item.over{box-shadow:inset 0 2px 0 var(--dsw-alias-brand-primary)}',
      '.pb-sort-grip{color:var(--dsw-alias-label-secondary);font-size:11px;letter-spacing:1px;flex:none}',
      '.pb-sort-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px}',
      '.pb-sort-icon{width:22px;height:22px;border-radius:5px;object-fit:cover;flex:none;background:var(--dsw-alias-bg-layer-1)}',
      '.pb-mini{font:inherit;font-size:12px;padding:3px 8px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary);cursor:pointer;flex:none}',
      '.pb-mini:hover{border-color:var(--dsw-alias-brand-primary)}',
      '.pb-accents{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;align-items:center}',
      '.pb-accent{width:28px;height:28px;border-radius:8px;border:2px solid transparent;cursor:pointer;padding:0}',
      '.pb-accent.on{border-color:var(--dsw-alias-label-primary);box-shadow:0 0 0 2px var(--dsw-alias-bg-layer-1)}',
      '.pb-subtitle{margin:0 0 6px;font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary)}',
      '.pb-seg{display:inline-flex;gap:2px;padding:2px;border-radius:9px;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1)}',
      '.pb-segbtn{appearance:none;border:0;background:transparent;color:var(--dsw-alias-label-secondary);font-size:12px;padding:5px 12px;border-radius:7px;cursor:pointer}',
      '.pb-segbtn.on{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);box-shadow:0 1px 2px rgba(0,0,0,.08)}',
      '.pb-crop-mask{position:fixed;inset:0;z-index:9999;background:rgba(8,10,18,.72);display:flex;align-items:center;justify-content:center;padding:24px}',
      '.pb-crop-panel{width:min(880px,94vw);max-height:92vh;overflow:auto;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-radius:14px;padding:18px 20px;color:var(--dsw-alias-label-primary);box-shadow:0 24px 60px rgba(0,0,0,.35)}',
      '.pb-crop-view{position:relative;overflow:hidden;border-radius:10px;background:var(--dsw-alias-bg-layer-2);cursor:grab;touch-action:none;margin:10px 0 0}',
      '.pb-crop-view:active{cursor:grabbing}',
      '.pb-crop-frame{position:absolute;inset:0;border:2px dashed var(--dsw-alias-brand-primary);border-radius:10px;pointer-events:none;box-shadow:0 0 0 9999px rgba(8,10,18,.35)}',
      '.pb-textarea{width:100%;min-height:110px;box-sizing:border-box;margin-top:10px;padding:10px 12px;border-radius:10px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:12px/1.5 ui-monospace,Consolas,monospace;resize:vertical}',
      '.pb-kv{display:flex;gap:10px;font-size:12.5px;padding:4px 0}',
      '.pb-kv span:first-child{color:var(--dsw-alias-label-secondary);min-width:96px}',
      '.pb-switch{display:inline-flex;align-items:center;gap:8px;font-size:12.5px;color:var(--dsw-alias-label-secondary);cursor:pointer}',
      '.pb-switch input{accent-color:var(--dsw-alias-brand-primary)}',
    ].join('\n')

    // ---------------------------------------------------------------- 图标

    /**
     * The sidebar icon: the 汐 portrait shipped with the bundle.
     *
     * WHY inline data URL: a client plugin is one file the host loads, so an
     * image path would not resolve. 128x128 WebP keeps it near 7 KB.
     */
    const ICON_DATA_URL =
      'data:image/webp;base64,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'

    function PureBeautyIcon(props) {
      const size = (props && props.size) || 18
      return h('img', {
        src: ICON_DATA_URL,
        width: size,
        height: size,
        alt: '',
        'aria-hidden': true,
        style: { display: 'block', borderRadius: '50%', objectFit: 'cover' },
      })
    }

    // ---------------------------------------------------------------- 诊断

    /**
     * Read back what the layer actually produced, so a broken selector shows up
     * as a named failure instead of a missing wallpaper.
     */
    function readDiagnostics(settings) {
      if (typeof document === 'undefined') return []
      const rows = []
      const root = document.documentElement
      rows.push(['根属性', root.hasAttribute(ROOT_ATTR) ? '有' : '没有'])
      const tag = document.querySelector('style[' + STYLE_ATTR + ']')
      rows.push(['样式表', tag === null ? '没有' : tag.textContent.length + ' 字节'])
      const frame = document.querySelector('[class*="_frame"]')
      rows.push(['frame', frame === null ? '没找到' : '找到了'])
      if (frame !== null) {
        rows.push(['frame 背景', getComputedStyle(frame).backgroundColor])
        // Border and outline are what the gold frame writes; the shell's own
        // rules may win them, so report the computed values instead of guessing.
        rows.push([
          'frame border',
          getComputedStyle(frame).borderTopWidth + ' / ' + getComputedStyle(frame).borderTopStyle,
        ])
        rows.push([
          'frame outline',
          getComputedStyle(frame).outlineWidth + ' / ' + getComputedStyle(frame).outlineStyle,
        ])
        rows.push([
          'frame box-shadow',
          getComputedStyle(frame).boxShadow.slice(0, 60),
        ])
        rows.push(['frame 类名', frame.className.slice(0, 48)])
      }
      const center = document.querySelector('[class*="_centerCol"]')
      rows.push(['中央列', center === null ? '没找到' : getComputedStyle(center).backgroundColor])
      const side = document.querySelector('[class*="_sidebarCol"]')
      rows.push(['侧栏', side === null ? '没找到' : getComputedStyle(side).backgroundColor])
      const bodyBefore = getComputedStyle(document.body, '::before')
      rows.push(['body::before', String(bodyBefore.content || 'none')])
      rows.push(['壁纸层', String(bodyBefore.backgroundImage || 'none').slice(0, 32)])
      // What the row pass sees: without this, an empty/renamed selector looks
      // exactly like a saved order that did not apply.
      const list = document.querySelector('[class*="_panelList"]')
      rows.push(['面板列表', list === null ? '没找到' : list.tagName + ' · ' + list.children.length + ' 行'])
      if (list !== null) {
        rows.push(['列表 display', getComputedStyle(list).display])
        // The shell may draw its fixed entries and the plugin rows in separate
        // containers; this chain is what tells the two apart.
        const chain = []
        let node = list
        let depth = 0
        while (node !== null && depth < 4) {
          const name = String(node.className || '').split(' ')[0] || node.tagName
          chain.push(name)
          node = node.parentElement
          depth += 1
        }
        rows.push(['列表祖先', chain.join(' < ')])
        rows.push([
          '前 6 个子元素',
          Array.from(list.children)
            .slice(0, 6)
            .map((child) => {
              const glyph = child.querySelector('[data-slot="sidebar.panellist"]')
              return (child.className || '').split(' ')[0] + (glyph ? '有' : '无')
            })
            .join(' / '),
        ])
      }
      const listRows = panelRows()
      rows.push(['已识别行', listRows.length + ' 行'])
      if (listRows.length > 0) {
        const head = listRows.slice(0, 5)
        const target = listRows.filter((row) => rowLabel(row).includes('纯美')).slice(0, 1)
        const sample = head.concat(target.filter((row) => !head.includes(row)))
        rows.push([
          '行标签',
          sample.map((row) => rowLabel(row) + '[' + (row.style.getPropertyValue('order') || '-') + ']').join(' / '),
        ])
      }
      rows.push(['排序', settings && settings.order && settings.order.enabled ? '开 · ' + settings.order.rows.length + ' 条' : '关'])
      // WHY two rows: "stored" and "in effect" diverge (glass needs a wallpaper
      // behind it), and without both a user cannot tell "I set 60 but nothing
      // changed" from "the value did not save".
      rows.push(['玻璃·存储', clampNumber(settings && settings.glass, 0, 100, 0) + '%'])
      rows.push([
        '玻璃·生效',
        isActive(settings) ? clampNumber(settings.glass, 0, 100, 0) + '%' : '0%（没有壁纸，玻璃不生效）',
      ])
      if (typeof window !== 'undefined' && window.__pureBeautyOrder) {
        const stats = window.__pureBeautyOrder
        rows.push([
          '排序匹配',
          (stats.enabled ? '开' : '关') + ' · 已排 ' + stats.ordered + ' · 命中 ' + stats.matched + (stats.unmatched.length ? ' · 未命中 ' + stats.unmatched.slice(0, 3).join(',') : ''),
        ])
      }
      if (settings && settings.order && settings.order.rows.length > 0) {
        rows.push([
          '存储顺序',
          settings.order.rows
            .slice(0, 10)
            .map((item) => item.label)
            .join(' / '),
        ])
      }
      // Which descendant still paints an opaque background? That is the layer
      // that has to go transparent before the wallpaper can show through.
      if (center !== null) {
        const opaque = []
        for (const node of center.querySelectorAll('*')) {
          const background = getComputedStyle(node).backgroundColor
          if (background === 'rgba(0, 0, 0, 0)' || background === 'transparent') continue
          const name = String(node.className || '').split(' ')[0]
          if (!name) continue
          opaque.push(name + '=' + background)
          if (opaque.length >= 5) break
        }
        rows.push(['中央不透明层', opaque.join(' | ') || '无'])
      }
      if (side !== null) {
        const opaque = []
        for (const node of side.querySelectorAll('*')) {
          const background = getComputedStyle(node).backgroundColor
          if (background === 'rgba(0, 0, 0, 0)' || background === 'transparent') continue
          const name = String(node.className || '').split(' ')[0]
          if (!name) continue
          opaque.push(name + '=' + background)
          if (opaque.length >= 4) break
        }
        rows.push(['侧栏不透明层', opaque.join(' | ') || '无'])
      }
      // The two-key split is the point of P0-3: the parameter key has to stay
      // small no matter how many images the user drops in.
      try {
        const params = window.localStorage.getItem(STORE_KEY) || ''
        const images = window.localStorage.getItem(IMAGE_STORE_KEY) || ''
        rows.push(['存储·参数', params.length + ' 字节'])
        rows.push(['存储·图片', images.length + ' 字节'])
        const legacy = window.localStorage.getItem(LEGACY_STORE_KEY)
        if (legacy !== null) rows.push(['旧 v2 键', legacy.length + ' 字节（还没迁移）'])
      } catch (error) {
        rows.push(['存储', '读不到：' + String(error && error.message)])
      }
      const rivals = orderConflicts()
      rows.push(['让位', rivals.length === 0 ? '没有竞争插件' : '让位给 ' + rivals.join(' / ')])
      if (typeof window !== 'undefined' && window.__pureBeautyOrder) {
        rows.push(['让位标记', window.__pureBeautyOrder.yielded ? '是' : '否'])
      }
      const figure = (settings && settings.figure) || {}
      // Cutout was removed: figures are expected to arrive already transparent.
      rows.push([
        '立绘',
        figure.src
          ? '右 ' + (figure.rawSrc ? '有原图' : '无原图') + (figure.leftSrc ? ' · 左 有' : ' · 左 无')
          : '没有立绘',
      ])
      rows.push(['撤销栈', undoDepth() + ' 步'])
      return rows
    }

    // ---------------------------------------------------------------- 面板

    function NumberRow(props) {
      // WHY local state + a 150 ms commit: the thumb has to follow the pointer at
      // input speed, while the settings write is coalesced. A controlled input
      // fed straight from the stored value would fight the drag and stutter.
      const [local, setLocal] = useState(props.value)
      const pending = useRef(null)
      const timer = useRef(0)
      const latest = useRef(props.onChange)
      latest.current = props.onChange
      useEffect(() => setLocal(props.value), [props.value])
      // A slider released mid-window (or a tab switch) must not swallow the
      // last value, so the pending write is flushed on unmount.
      useEffect(() => {
        return () => {
          if (timer.current !== 0) {
            window.clearTimeout(timer.current)
            timer.current = 0
          }
          const value = pending.current
          pending.current = null
          if (value !== null) latest.current(value)
        }
      }, [])
      const change = (event) => {
        const value = Number(event.target.value)
        setLocal(value)
        pending.current = value
        if (timer.current !== 0) return
        timer.current = window.setTimeout(() => {
          timer.current = 0
          const next = pending.current
          pending.current = null
          if (next !== null) latest.current(next)
        }, THROTTLE_MS)
      }
      return h(
        'div',
        { className: 'pb-row' },
        h(
          'div',
          { className: 'pb-rowtext' },
          h('div', { className: 'pb-rowtitle' }, props.title),
          props.description ? h('div', { className: 'pb-rowdesc' }, props.description) : null,
        ),
        h(
          'div',
          { className: 'pb-control' },
          h('input', {
            className: 'pb-range',
            type: 'range',
            min: String(props.min),
            max: String(props.max),
            step: String(props.step),
            value: String(local),
            'aria-label': props.title,
            onChange: change,
          }),
          h('span', { className: 'pb-value' }, props.format(local)),
        ),
      )
    }

    function AppearanceTab(props) {
      const { settings, patch, notify } = props
      const fileRef = useRef(null)
      const [busy, setBusy] = useState(false)
      const [crop, setCrop] = useState(null)
      const wall = settings.wallpaper

      const pick = useCallback(() => {
        if (fileRef.current !== null) fileRef.current.click()
      }, [])

      const onFile = useCallback(
        (event) => {
          const file = event.target.files && event.target.files[0]
          event.target.value = ''
          if (!file) return
          if (typeof file.type !== 'string' || !file.type.startsWith('image/')) {
            notify('请选择图片文件（png / jpg / webp）', 'error')
            return
          }
          setCrop({ src: URL.createObjectURL(file) })
        },
        [notify],
      )

      const finishWallpaper = useCallback(
        (dataUrl, width, height, error) => {
          if (crop !== null) URL.revokeObjectURL(crop.src)
          setCrop(null)
          if (error || !dataUrl) {
            notify(error || '裁剪失败', 'error')
            return
          }
          // Cropping replaces a picture like the cut-out does, so it has to be
          // undoable through the same stack.
          pushUndo(settings)
          const failure = writeSettings({
            ...settings,
            on: true,
            wallpaper: { ...wall, src: dataUrl, width, height },
          })
          notify(
            failure ? '已应用，但没能写进本地存储：' + failure : '壁纸已换上 · ' + width + '×' + height,
            failure ? 'error' : '',
          )
        },
        [settings, wall, notify, crop],
      )

      return h(
        'div',
        null,
        h(
          'div',
          { className: 'pb-card' },
          h(
            'div',
            { className: 'pb-cardhead' },
            h('h2', { className: 'pb-cardtitle' }, '壁纸'),
            h('span', { className: 'pb-spacer', style: { flex: 1 } }),
            h(
              'label',
              { className: 'pb-switch' },
              h('input', {
                type: 'checkbox',
                checked: settings.on,
                onChange: (event) => {
                  if (event.target.checked && wall.src === '') {
                    notify('先选一张壁纸，再打开总开关', 'error')
                    pick()
                    return
                  }
                  const error = writeSettings({ ...settings, on: event.target.checked })
                  if (error) notify('开关没能写进本地存储：' + error, 'error')
                },
              }),
              '启用',
            ),
          ),
          h(
            'p',
            { className: 'pb-cardnote' },
            '铺在中央工作区：图片会压到 ' +
              MAX_WALLPAPER_WIDTH +
              ' 宽以内、转成 JPEG 存在浏览器本地，不上传服务器。',
          ),
          h(
            'div',
            { className: 'pb-preview' },
            wall.src
              ? h('img', { src: wall.src, alt: '当前壁纸预览' })
              : h('span', { className: 'pb-preview-empty' }, '还没有壁纸'),
          ),
          wall.src
            ? h(
                'p',
                { className: 'pb-meta' },
                '当前 ' +
                  wall.width +
                  '×' +
                  wall.height +
                  ' · 约 ' +
                  formatBytes(dataUrlBytes(wall.src)) +
                  ' · 已占本地存储 ' +
                  Math.round((dataUrlBytes(wall.src) / STORE_BUDGET) * 100) +
                  '% 预算',
              )
            : null,
          h(
            'div',
            { className: 'pb-actions' },
            h(
              'button',
              { className: 'pb-btn primary', type: 'button', onClick: pick, disabled: busy },
              busy ? '处理中…' : wall.src ? '换一张' : '选择图片',
            ),
            wall.src
              ? h(
                  'button',
                  {
                    className: 'pb-btn danger',
                    type: 'button',
                    onClick: () => {
                      const error = writeSettings({
                        ...settings,
                        wallpaper: { ...wall, src: '', width: 0, height: 0 },
                      })
                      notify(error ? '清除失败：' + error : '壁纸已清除', error ? 'error' : '')
                    },
                  },
                  '清除壁纸',
                )
              : null,
            h('input', {
              ref: fileRef,
              type: 'file',
              accept: 'image/*',
              style: { display: 'none' },
              onChange: onFile,
            }),
          ),
          h(NumberRow, {
            title: '模糊',
            description: '越大越虚，适合把细节压在文字后面。',
            value: wall.blur,
            min: 0,
            max: 40,
            step: 1,
            format: (value) => value + ' px',
            onChange: (value) => writeSettings({ ...settings, wallpaper: { ...wall, blur: value } }),
          }),
          h(NumberRow, {
            title: '暗化',
            description: '壁纸上盖一层深色，保证浅色文字仍然清楚。',
            value: wall.dim,
            min: 0,
            max: 0.9,
            step: 0.02,
            format: (value) => Math.round(value * 100) + '%',
            onChange: (value) => writeSettings({ ...settings, wallpaper: { ...wall, dim: value } }),
          }),
          h(NumberRow, {
            title: '侧栏透度',
            description: '侧栏保留多少不透明度；越低壁纸越透进来。',
            value: wall.sideAlpha,
            min: 0.2,
            max: 1,
            step: 0.02,
            format: (value) => Math.round(value * 100) + '%',
            onChange: (value) => writeSettings({ ...settings, wallpaper: { ...wall, sideAlpha: value } }),
          }),
          h(NumberRow, {
            title: '面板不透明度',
            description: '中央工作区留多少底；0% = 完全透明，让壁纸整个透出来（文字会直接压在图上）。',
            value: wall.panelAlpha,
            min: 0,
            max: 1,
            step: 0.02,
            format: (value) => Math.round(value * 100) + '%',
            onChange: (value) => writeSettings({ ...settings, wallpaper: { ...wall, panelAlpha: value } }),
          }),
        ),
        crop
          ? h(CropDialog, {
              src: crop.src,
              ratio: 16 / 9,
              title: '壁纸取景',
              hint: '拖动图片调整位置，滑块缩放；虚线框里就是最终铺上去的画面。',
              onDone: finishWallpaper,
              onCancel: () => {
                URL.revokeObjectURL(crop.src)
                setCrop(null)
              },
            })
          : null,
      )
    }

    const ACCENT_PRESETS = ['#4c8dff', '#8b5cf6', '#14b8a6', '#f59e0b', '#ef4444', '#ec4899']

    function ThemeTab(props) {
      const { settings, notify } = props
      const theme = settings.theme
      const set = useCallback(
        (patch) => {
          const error = writeSettings({ ...settings, theme: { ...theme, ...patch } })
          if (error) notify('保存失败：' + error, 'error')
        },
        [settings, theme, notify],
      )
      return h(
        'div',
        null,
        h(
          'div',
          { className: 'pb-card' },
          h('h2', { className: 'pb-cardtitle' }, '强调色'),
          h('p', { className: 'pb-cardnote' }, '按钮、选中态、开关都会换成这个颜色。'),
          h(
            'div',
            { className: 'pb-accents' },
            ACCENT_PRESETS.map((color) =>
              h('button', {
                key: color,
                type: 'button',
                className: 'pb-accent' + (theme.accent === color ? ' on' : ''),
                style: { background: color },
                title: color,
                'aria-label': '强调色 ' + color,
                onClick: () => set({ accent: theme.accent === color ? '' : color }),
              }),
            ),
            theme.accent ? h('button', { className: 'pb-mini', type: 'button', onClick: () => set({ accent: '' }) }, '回到默认色') : null,
          ),
        ),
        h(
          'div',
          { className: 'pb-card' },
          h('h2', { className: 'pb-cardtitle' }, '形状与密度'),
          h(NumberRow, {
            title: '圆角',
            description: '0 = 保持官方；越大越圆。',
            value: theme.radius,
            min: 0,
            max: 24,
            step: 1,
            format: (value) => (value === 0 ? '默认' : value + ' px'),
            onChange: (value) => set({ radius: value }),
          }),
          h(NumberRow, {
            title: '密度',
            description: '侧栏行的留白百分比；100% = 官方。',
            value: theme.density,
            min: 70,
            max: 140,
            step: 5,
            format: (value) => value + '%',
            onChange: (value) => set({ density: value }),
          }),
        ),
      )
    }

    /**
     * Where the picture sits inside the crop view for one zoom/pan plan.
     *
     * Pure geometry so the tests can exercise the exact numbers the canvas
     * uses: `cover` scale, then the pan offset, then the source rectangle.
     */
    function cropGeometry(imageW, imageH, viewW, viewH, zoom, panX, panY) {
      const scale = Math.max(viewW / imageW, viewH / imageH) * zoom
      const displayW = imageW * scale
      const displayH = imageH * scale
      const left = (viewW - displayW) / 2 + panX
      const top = (viewH - displayH) / 2 + panY
      return { scale, displayW, displayH, left, top }
    }

    /** The source rectangle one crop view currently shows. */
    function cropSourceRect(imageW, imageH, viewW, viewH, zoom, panX, panY) {
      const geometry = cropGeometry(imageW, imageH, viewW, viewH, zoom, panX, panY)
      return {
        x: Math.max(0, (0 - geometry.left) / geometry.scale),
        y: Math.max(0, (0 - geometry.top) / geometry.scale),
        width: Math.min(imageW, viewW / geometry.scale),
        height: Math.min(imageH, viewH / geometry.scale),
      }
    }

    /** Titles of the plugin-page cards currently mounted, in page order. */
    function collectPageTitles() {
      const titles = []
      if (typeof document === 'undefined') return titles
      for (const card of document.querySelectorAll('[class*="_cardMain"]')) {
        const title = card.querySelector('[class*="_cardTitle"]')
        const label = title === null ? '' : String(title.textContent || '').trim().slice(0, MAX_LABEL)
        if (label && !titles.includes(label)) titles.push(label)
      }
      return titles
    }

    /**
     * Module-level cache of the last plugin-page scan.
     *
     * Switching panels unmounts the panel component (and every hook state with
     * it), so the titles have to survive outside React — otherwise "switch to
     * the plugin page, come back" would always arrive empty.
     */
    let pageTitleCache = []

    function StyleCard(props) {
      const { settings } = props
      const tone = settings.sidebarTone === 'dark' ? 'dark' : 'light'
      const frame = settings.frame === 'gold' ? 'gold' : 'none'
      const segment = (options, current, onChange) =>
        h(
          'div',
          { className: 'pb-seg' },
          options.map((option) =>
            h(
              'button',
              {
                key: option.value,
                className: 'pb-segbtn' + (current === option.value ? ' on' : ''),
                type: 'button',
                onClick: () => onChange(option.value),
              },
              option.label,
            ),
          ),
        )
      return h(
        'div',
        { className: 'pb-card' },
        h('h2', { className: 'pb-cardtitle' }, '风格'),
        h(
          'p',
          { className: 'pb-cardnote' },
          '侧栏底色和窗口描边。都是从参考皮肤里提炼的选项，不吃你的图，也不改你的看板娘。',
        ),
        h(NumberRow, {
          title: '全局透明',
          description: '0 = 只有主区跟壁纸走；100 = 所有面板和插件页一起变成玻璃。一次调整，以后新装的插件也跟着透。需要先有壁纸才会生效；目前按浅色主题调的，深色主题下对比度可能不对。',
          value: clampNumber(settings.glass, 0, 100, 0),
          min: 0,
          max: 100,
          step: 5,
          format: (value) => value + '%',
          onChange: (value) => writeSettings({ ...settings, glass: value }),
        }),
        h(
          'div',
          { className: 'pb-row' },
          h(
            'div',
            { className: 'pb-rowtext' },
            h('div', { className: 'pb-rowtitle' }, '侧栏色调'),
            h('div', { className: 'pb-rowdesc' }, '深色是深蓝紫玻璃配暖色字，压在浅色壁纸上对比更清楚。'),
          ),
          segment(
            [
              { value: 'light', label: '浅色' },
              { value: 'dark', label: '深色' },
            ],
            tone,
            (value) => writeSettings({ ...settings, sidebarTone: value }),
          ),
        ),
        h(
          'div',
          { className: 'pb-row' },
          h(
            'div',
            { className: 'pb-rowtext' },
            h('div', { className: 'pb-rowtitle' }, '窗口描边'),
            h('div', { className: 'pb-rowdesc' }, '一层暖金内描边，像把整个窗口框成一幅画。部分旧版 DSH 骨架可能不显示。'),
          ),
          segment(
            [
              { value: 'none', label: '无' },
              { value: 'gold', label: '金色' },
            ],
            frame,
            (value) => writeSettings({ ...settings, frame: value }),
          ),
        ),
      )
    }

    /**
     * Move a whole setup between DSH instances as text.
     *
     * The figure/wallpaper pickers need a native file dialog, which a browser
     * lane cannot drive on a remote DSH; pasting the settings JSON is the only
     * path that works for both, so the panel exposes it directly.
     */
    function TransferCard(props) {
      const { settings } = props
      const [text, setText] = useState('')
      const [busy, setBusy] = useState(false)
      const exportJson = () => {
        const json = JSON.stringify(settings)
        setText(json)
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(json).then(
              () => props.notify('已导出并复制到剪贴板（' + Math.round(json.length / 1024) + ' KB）'),
              () => props.notify('已导出，但剪贴板没给权限——手动全选复制下面那段'),
            )
            return
          }
        } catch (error) {
          // Clipboard is a convenience; the textarea below is the fallback.
        }
        props.notify('已导出，手动全选复制下面那段')
      }
      const importJson = () => {
        const raw = text.trim()
        if (!raw) {
          props.notify('先把要导入的文字粘进框里', 'error')
          return
        }
        setBusy(true)
        try {
          const parsed = JSON.parse(raw)
          const failure = writeSettings(normalizeSettings(parsed))
          props.notify(failure ? '导入完成，但没能写进存储：' + failure : '已导入，刷新一下就是新样子')
        } catch (error) {
          props.notify('这段不是合法的纯美配置：' + String((error && error.message) || error), 'error')
        } finally {
          setBusy(false)
        }
      }
      // A whole setup with wallpaper + two figures is a few hundred KB; large
      // enough that pasting it into a remote browser by hand is painful. The OS
      // clipboard is shared, so reading it directly is the short path between
      // two DSH instances on one machine.
      const importFromClipboard = async () => {
        if (!navigator.clipboard || !navigator.clipboard.readText) {
          props.notify('这个浏览器不给读剪贴板，用下面的框粘贴吧', 'error')
          return
        }
        setBusy(true)
        try {
          // `readText()` can stay pending forever when the browser silently
          // withholds the permission — an automation tab does exactly that.
          // Race it against a short timer so the button never wedges.
          const raw = await Promise.race([
            navigator.clipboard.readText(),
            new Promise((resolve) => setTimeout(() => resolve(null), 4000)),
          ])
          if (raw === null) {
            props.notify('浏览器没在 4 秒内给剪贴板权限——把配置粘进下面的框，点「导入这段」', 'error')
            return
          }
          if (!raw || !raw.trim()) {
            props.notify('剪贴板里没有内容', 'error')
            return
          }
          const parsed = JSON.parse(raw)
          const failure = writeSettings(normalizeSettings(parsed))
          props.notify(failure ? '导入完成，但没能写进存储：' + failure : '已从剪贴板导入，刷新一下就是新样子')
        } catch (error) {
          props.notify('读剪贴板失败（可能没给权限）：' + String((error && error.message) || error), 'error')
        } finally {
          setBusy(false)
        }
      }
      return h(
        'div',
        { className: 'pb-card' },
        h('h2', { className: 'pb-cardtitle' }, '配置搬家'),
        h(
          'p',
          { className: 'pb-cardnote' },
          '把这一整套（壁纸、立绘、图标、风格）导成一段文字，粘到另一个 DSH 的同一个面板就能搬过去。',
        ),
        h(
          'div',
          { className: 'pb-actions' },
          h('button', { className: 'pb-btn', type: 'button', onClick: exportJson }, '导出当前配置'),
          h('button', { className: 'pb-btn', type: 'button', onClick: importFromClipboard, disabled: busy }, busy ? '导入中…' : '从剪贴板导入'),
          h('button', { className: 'pb-btn primary', type: 'button', onClick: importJson, disabled: busy }, busy ? '导入中…' : '导入这段'),
        ),
        h('textarea', {
          className: 'pb-textarea',
          value: text,
          placeholder: '导出后这里会出现配置文字；或者把从别处复制的配置粘进来。',
          onChange: (event) => setText(event.target.value),
        }),
      )
    }

    function CropDialog(props) {
      const { src, ratio, title, hint, onDone, onCancel } = props
      const viewRef = useRef(null)
      const imageRef = useRef(null)
      const dragRef = useRef(null)
      const [pan, setPan] = useState({ x: 0, y: 0 })
      const [zoom, setZoom] = useState(1)
      const [natural, setNatural] = useState({ width: 1, height: 1 })
      const [busy, setBusy] = useState(false)

      const viewWidth = () => {
        const node = viewRef.current
        if (node === null) return 800
        const rect = node.getBoundingClientRect()
        return Math.max(40, Math.round(rect.width))
      }
      const viewHeight = () => Math.round(viewWidth() / ratio)

      const onPointerDown = useCallback((event) => {
        dragRef.current = { x: event.clientX, y: event.clientY, panX: pan.x, panY: pan.y }
        try {
          event.currentTarget.setPointerCapture(event.pointerId)
        } catch (error) {
          // Pointer capture is an optimisation; dragging still works without it.
        }
      }, [pan])

      const onPointerMove = useCallback((event) => {
        const drag = dragRef.current
        if (drag === null) return
        const vw = viewWidth()
        const vh = viewHeight()
        const geometry = cropGeometry(natural.width, natural.height, vw, vh, zoom, 0, 0)
        // Cover leaves at most one axis with slack; clamping both keeps the
        // view full at every zoom instead of exposing the empty frame.
        const maxX = Math.max(0, (geometry.displayW - vw) / 2)
        const maxY = Math.max(0, (geometry.displayH - vh) / 2)
        setPan({
          x: Math.min(maxX, Math.max(-maxX, drag.panX + (event.clientX - drag.x))),
          y: Math.min(maxY, Math.max(-maxY, drag.panY + (event.clientY - drag.y))),
        })
      }, [natural, zoom])

      const onPointerUp = useCallback(() => {
        dragRef.current = null
      }, [])

      const confirm = useCallback(async () => {
        setBusy(true)
        try {
          const image = imageRef.current
          if (image === null) throw new Error('图片还没加载完')
          const vw = viewWidth()
          const vh = viewHeight()
          const rect = cropSourceRect(natural.width, natural.height, vw, vh, zoom, pan.x, pan.y)
          const canvas = document.createElement('canvas')
          const outWidth = Math.min(2560, Math.round(rect.width))
          canvas.width = outWidth
          canvas.height = Math.max(1, Math.round((rect.height / rect.width) * outWidth))
          const context = canvas.getContext('2d')
          if (!context) throw new Error('浏览器没有提供 2D 画布')
          context.drawImage(image, rect.x, rect.y, rect.width, rect.height, 0, 0, canvas.width, canvas.height)
          onDone(canvas.toDataURL('image/jpeg', 0.88), canvas.width, canvas.height)
        } catch (error) {
          onDone(null, 0, 0, String((error && error.message) || error))
        } finally {
          setBusy(false)
        }
      }, [natural, zoom, pan, ratio, onDone])

      const geometry = cropGeometry(natural.width, natural.height, viewWidth(), viewHeight(), zoom, pan.x, pan.y)

      return h(
        'div',
        { className: 'pb-crop-mask' },
        h(
          'div',
          { className: 'pb-crop-panel' },
          h('h2', { className: 'pb-cardtitle' }, title || '取景'),
          h('p', { className: 'pb-cardnote' }, hint || '拖动图片调整位置，滑块缩放；框里就是最终效果。'),
          h(
            'div',
            {
              className: 'pb-crop-view',
              ref: viewRef,
              style: { aspectRatio: String(ratio) },
              onPointerDown,
              onPointerMove,
              onPointerUp,
              onPointerCancel: onPointerUp,
            },
            h('img', {
              ref: imageRef,
              src,
              alt: '待裁剪',
              draggable: false,
              onLoad: (event) => {
                const img = event.target
                setNatural({ width: img.naturalWidth || 1, height: img.naturalHeight || 1 })
              },
              style: {
                position: 'absolute',
                width: geometry.displayW,
                height: geometry.displayH,
                left: geometry.left,
                top: geometry.top,
                maxWidth: 'none',
                userSelect: 'none',
              },
            }),
            h('div', { className: 'pb-crop-frame' }),
          ),
          h(NumberRow, {
            title: '缩放',
            description: '放大后再拖动，取细节。',
            value: Math.round(zoom * 100),
            min: 100,
            max: 300,
            step: 5,
            format: (value) => value + '%',
            onChange: (value) => setZoom(value / 100),
          }),
          h(
            'div',
            { className: 'pb-actions' },
            h('button', { className: 'pb-btn primary', type: 'button', onClick: confirm, disabled: busy }, busy ? '处理中…' : '确认取景'),
            h('button', { className: 'pb-btn', type: 'button', onClick: onCancel }, '取消'),
          ),
        ),
      )
    }

    function SoonTab(props) {      return h(
        'div',
        { className: 'pb-card' },
        h('h2', { className: 'pb-cardtitle' }, props.title),
        h('p', { className: 'pb-cardnote' }, props.description),
        h('div', { className: 'pb-soon' }, props.plan),
      )
    }

    // ---------------------------------------------------------------- 侧栏

    /**
     * The sidebar rows in the order the panel should show them.
     *
     * The DOM is the source of truth for which rows exist; the stored plan only
     * supplies a position. Rows the plan has never seen keep their DOM order and
     * end up at the tail, so a plugin installed later still shows up.
     */
    function liveRows(settings) {
      if (typeof document === 'undefined') return []
      const seen = new Set()
      const domRows = []
      // WHY the `f:` prefix: both seats can carry a row with the same label, and
      // a plan keyed only by label would then point at two different rows. The
      // panel seat keeps its historical keys so plans saved before the footer
      // seat existed still resolve.
      const push = (row, seat) => {
        const base = rowKey(row)
        const key = seat === 'footer' ? 'f:' + base : base
        const label = rowLabel(row)
        if (!label || seen.has(key)) return
        seen.add(key)
        domRows.push({ key, label, seat })
      }
      for (const row of panelRows()) push(row, 'panel')
      for (const row of footerRows()) push(row, 'footer')
      const stored = settings.order.rows
      return domRows
        .map((item, index) => {
          const position = storedIndex(stored, item.key, item.label)
          return { ...item, dom: index, rank: position >= 0 ? position : stored.length + index }
        })
        .sort((left, right) => left.rank - right.rank || left.dom - right.dom)
        .map((item) => ({ key: item.key, label: item.label, seat: item.seat }))
    }

    /** Crop one picked file into a square icon (cover), re-encoded at 96 px. */
    async function fileToIcon(file, size) {
      if (!file || typeof file.type !== 'string' || !file.type.startsWith('image/')) {
        throw new Error('请选择图片文件（png / jpg / webp）')
      }
      const image = await loadImage(file)
      const naturalWidth = image.naturalWidth || image.width
      const naturalHeight = image.naturalHeight || image.height
      const edge = Math.min(naturalWidth, naturalHeight)
      const canvas = document.createElement('canvas')
      canvas.width = size
      canvas.height = size
      const context = canvas.getContext('2d')
      if (!context) throw new Error('浏览器没有提供 2D 画布，无法处理图片')
      context.drawImage(
        image,
        (naturalWidth - edge) / 2,
        (naturalHeight - edge) / 2,
        edge,
        edge,
        0,
        0,
        size,
        size,
      )
      return canvas.toDataURL('image/png')
    }

    function SidebarTab(props) {
      const { settings, notify } = props
      const [rows, setRows] = useState(() => liveRows(settings))
      const [dragIndex, setDragIndex] = useState(-1)
      const [overIndex, setOverIndex] = useState(-1)
      const pendingField = useRef({ key: '', label: '' })
      const fileRef = useRef(null)
      const pageFileRef = useRef(null)
      const [crop, setCrop] = useState(null)
      const [pageCrop, setPageCrop] = useState(null)
      const [pageTitles, setPageTitles] = useState(() => pageTitleCache.slice())
      const pendingPage = useRef('')

      const scanPage = useCallback(() => {
        const found = collectPageTitles()
        if (found.length > 0) {
          setPageTitles(found)
          notify('读到 ' + found.length + ' 个插件页条目')
          return
        }
        // The plugin page is not mounted right now: a panel switch tears its DOM
        // down, so asking the user to "switch and come back" cannot work. Watch
        // for ~8 s instead and keep whatever shows up in that window.
        notify('当前不是插件页——请在 8 秒内切到「插件」页，我在后台抓取')
        let tries = 0
        const timer = window.setInterval(() => {
          tries += 1
          const titles = collectPageTitles()
          if (titles.length > 0) {
            window.clearInterval(timer)
            pageTitleCache = titles
            setPageTitles(titles)
            notify('抓到 ' + titles.length + ' 个插件页条目，回到这里就能换图标')
          } else if (tries > 26) {
            window.clearInterval(timer)
            notify('没抓到，可能没切到插件页', 'error')
          }
        }, 300)
        window.setTimeout(() => window.clearInterval(timer), 9000)
      }, [notify])

      const pickPageIcon = useCallback(
        (label) => {
          const dataUrl = (settings.pageIcons || {})[label]
          if (dataUrl) {
            const next = { ...(settings.pageIcons || {}) }
            delete next[label]
            writeSettings({ ...settings, pageIcons: next })
            notify('「' + label + '」的页面图标已还原')
            return
          }
          pendingPage.current = label
          if (pageFileRef.current !== null) pageFileRef.current.click()
        },
        [settings, notify],
      )

      const onPageFile = useCallback(
        (event) => {
          const file = event.target.files && event.target.files[0]
          event.target.value = ''
          const label = pendingPage.current
          if (!file || !label) return
          setPageCrop({ src: URL.createObjectURL(file), label })
        },
        [],
      )

      const finishPageIcon = useCallback(
        (dataUrl, width, height, error) => {
          if (pageCrop === null) return
          URL.revokeObjectURL(pageCrop.src)
          const label = pageCrop.label
          setPageCrop(null)
          if (error || !dataUrl) {
            notify(error || '裁剪失败', 'error')
            return
          }
          pushUndo(settings)
          const failure = writeSettings({
            ...settings,
            pageIcons: { ...(settings.pageIcons || {}), [label]: dataUrl },
          })
          notify(failure ? '图标已换上，但没能写进存储：' + failure : '「' + label + '」的页面图标已换上', failure ? 'error' : '')
        },
        [settings, pageCrop, notify],
      )
      const storedKey = settings.order.rows.map((item) => item.key).join('\u0001')
      const dirty = storedKey !== rows.map((item) => item.key).join('\u0001')

      const refresh = useCallback(() => setRows(liveRows(settings)), [settings])

      const moveTo = useCallback((from, to) => {
        if (from < 0 || to < 0 || from === to) return
        setRows((previous) => {
          const next = previous.slice()
          const [item] = next.splice(from, 1)
          next.splice(to, 0, item)
          return next
        })
      }, [])

      const save = useCallback(() => {
        const error = writeSettings({
          ...settings,
          order: { enabled: true, rows: rows.map((item) => ({ key: item.key, label: item.label })) },
        })
        notify(error ? '保存失败：' + error : '侧栏顺序已固定（关掉插件也会保持）', error ? 'error' : '')
      }, [settings, rows, notify])

      const unlock = useCallback(() => {
        const error = writeSettings({ ...settings, order: { ...settings.order, enabled: false } })
        notify(error ? '关闭失败：' + error : '已关闭自定义排序，恢复官方默认顺序', error ? 'error' : '')
      }, [settings, notify])

      // Clearing the stored plan (not just disabling it) is what recovers from
      // a plan saved by an older build whose keys no longer match.
      const resetOrder = useCallback(() => {
        const cleared = { ...settings, order: { enabled: false, rows: [] } }
        const error = writeSettings(cleared)
        setRows(liveRows(cleared))
        notify(
          error ? '重置失败：' + error : '排序已重置为官方顺序（壁纸、图标、立绘都保留）',
          error ? 'error' : '',
        )
      }, [settings, notify])

      const pickIcon = useCallback((key, label) => {
        pendingField.current = { key, label }
        if (fileRef.current !== null) fileRef.current.click()
      }, [])

      const onIconFile = useCallback(
        (event) => {
          const file = event.target.files && event.target.files[0]
          event.target.value = ''
          const pending = pendingField.current
          if (!file || !pending || !pending.label) return
          if (typeof file.type !== 'string' || !file.type.startsWith('image/')) {
            notify('请选择图片文件（png / jpg / webp）', 'error')
            return
          }
          setCrop({ src: URL.createObjectURL(file), key: pending.key, label: pending.label })
        },
        [notify],
      )

      const finishIcon = useCallback(
        (dataUrl, width, height, error) => {
          if (crop === null) return
          URL.revokeObjectURL(crop.src)
          const target = crop
          setCrop(null)
          if (error || !dataUrl) {
            notify(error || '裁剪失败', 'error')
            return
          }
          pushUndo(settings)
          const failure = writeSettings({ ...settings, icons: { ...settings.icons, [target.key]: dataUrl } })
          notify(
            failure ? '图标已换上，但没能写进存储：' + failure : '「' + target.label + '」的图标已换上',
            failure ? 'error' : '',
          )
        },
        [settings, notify, crop],
      )

      const clearIcon = useCallback(
        (key, label) => {
          const next = { ...settings.icons }
          delete next[key]
          delete next['~' + label]
          pushUndo(settings)
          const error = writeSettings({ ...settings, icons: next })
          notify(error ? '清除失败：' + error : '「' + label + '」已回到原图', error ? 'error' : '')
        },
        [settings, notify],
      )

      return h(
        'div',
        null,
        props.conflicts && props.conflicts.length > 0
          ? h(
              'p',
              { className: 'pb-banner', role: 'status' },
              '检测到 ' +
                props.conflicts.join(' / ') +
                ' 已经在管理左栏。它的排序比这里更全（连底部操作行、重命名、换图标、分组都管），所以纯美主动让位，免得两边抢着写同一批行的 order、让你看到行乱跳。要用纯美的排序：去「插件」里禁用 dsh-railist，回来点「重新检测」即可收回。',
              h(
                'button',
                {
                  className: 'pb-btn',
                  type: 'button',
                  style: { marginLeft: '8px' },
                  onClick: () => {
                    if (props.onRecheck) props.onRecheck()
                  },
                },
                '重新检测',
              ),
            )
          : null,
        h(
          'div',
          { className: 'pb-card' },
          h(
            'div',
            { className: 'pb-cardhead' },
            h('h2', { className: 'pb-cardtitle' }, '拖拽排序'),
            h('span', { className: 'pb-spacer', style: { flex: 1 } }),
            h(
              'label',
              { className: 'pb-switch' },
              h('input', {
                type: 'checkbox',
                checked: settings.order.enabled,
                disabled: Boolean(props.conflicts && props.conflicts.length > 0),
                onChange: (event) => (event.target.checked ? save() : unlock()),
              }),
              '启用自定义顺序',
            ),
          ),
          h(
            'p',
            { className: 'pb-cardnote' },
            props.conflicts && props.conflicts.length > 0
              ? '这一区现在停用了——顺序由上面那个插件说了算。要改顺序就去它的设置页；想改回纯美管，先禁用它再点「重新检测」。'
              : '按住一行拖到新位置，或者用 ↑↓ 挪一格；松手后点「保存」固定。排序只改 CSS order，不动插件本身的选中态。',
          ),
          rows.length === 0
            ? h('p', { className: 'pb-note' }, '没读到侧栏行——先切回首栏或刷新一次。')
            : h(
                'div',
                { className: 'pb-sort' },
                rows.map((row, index) =>
                  h(
                    'div',
                    {
                      key: row.key + '#' + index,
                      className:
                        'pb-sort-item' + (dragIndex === index ? ' dragging' : '') + (overIndex === index && dragIndex !== index ? ' over' : ''),
                      draggable: true,
                      onDragStart: (event) => {
                        setDragIndex(index)
                        try {
                          event.dataTransfer.effectAllowed = 'move'
                          event.dataTransfer.setData('text/plain', String(index))
                        } catch (error) {
                          // A sandboxed drag still reorders through the state below.
                        }
                      },
                      onDragOver: (event) => {
                        event.preventDefault()
                        setOverIndex(index)
                      },
                      onDragLeave: () => setOverIndex(-1),
                      onDrop: (event) => {
                        event.preventDefault()
                        moveTo(dragIndex, index)
                        setDragIndex(-1)
                        setOverIndex(-1)
                      },
                      onDragEnd: () => {
                        setDragIndex(-1)
                        setOverIndex(-1)
                      },
                    },
                    h('span', { className: 'pb-sort-grip' }, '≡'),
                    settings.icons[row.key] || settings.icons['~' + row.label]
                      ? h('img', {
                          className: 'pb-sort-icon',
                          src: settings.icons[row.key] || settings.icons['~' + row.label],
                          alt: '',
                        })
                      : null,
                    h('span', { className: 'pb-sort-name' }, row.label),
                    h('button', { className: 'pb-mini', type: 'button', title: '上移', onClick: () => moveTo(index, index - 1) }, '↑'),
                    h('button', { className: 'pb-mini', type: 'button', title: '下移', onClick: () => moveTo(index, index + 1) }, '↓'),
                    h('button', { className: 'pb-mini', type: 'button', onClick: () => pickIcon(row.key, row.label) }, '换图标'),
                    settings.icons[row.key] || settings.icons['~' + row.label]
                      ? h('button', { className: 'pb-mini', type: 'button', onClick: () => clearIcon(row.key, row.label) }, '还原')
                      : null,
                  ),
                ),
              ),
          h('input', {
            ref: fileRef,
            type: 'file',
            accept: 'image/*',
            style: { display: 'none' },
            onChange: onIconFile,
          }),
          h(
            'div',
            { className: 'pb-actions' },
            h('button', { className: 'pb-btn primary', type: 'button', onClick: save, disabled: !dirty }, dirty ? '保存顺序' : '顺序已保存'),
            h('button', { className: 'pb-btn', type: 'button', onClick: refresh }, '重新读取'),
            h('button', { className: 'pb-btn', type: 'button', onClick: resetOrder }, '重置排序'),
            h('span', { className: 'pb-note' }, '图标会裁成正方形，存在浏览器里，不上传。'),
          ),
        ),
        h(
          'div',
          { className: 'pb-card' },
          h(
            'div',
            { className: 'pb-cardhead' },
            h('h2', { className: 'pb-cardtitle' }, '插件页图标'),
            h('span', { className: 'pb-spacer', style: { flex: 1 } }),
            h('button', { className: 'pb-btn', type: 'button', onClick: scanPage }, '读取当前页'),
          ),
          h(
            'p',
            { className: 'pb-cardnote' },
            '插件页（左侧栏「插件」）里每张卡片的图标。先切到插件页，再回来点「读取当前页」。',
          ),
          pageTitles.length === 0
            ? h('p', { className: 'pb-note' }, '还没读到条目。')
            : h(
                'div',
                { className: 'pb-sort' },
                pageTitles.map((label) =>
                  h(
                    'div',
                    { key: label, className: 'pb-sort-item' },
                    (settings.pageIcons || {})[label]
                      ? h('img', { className: 'pb-sort-icon', src: (settings.pageIcons || {})[label], alt: '' })
                      : null,
                    h('span', { className: 'pb-sort-name' }, label),
                    h(
                      'button',
                      { className: 'pb-mini', type: 'button', onClick: () => pickPageIcon(label) },
                      (settings.pageIcons || {})[label] ? '还原' : '换图标',
                    ),
                  ),
                ),
              ),
          h('input', {
            ref: pageFileRef,
            type: 'file',
            accept: 'image/*',
            style: { display: 'none' },
            onChange: onPageFile,
          }),
        ),
        crop
          ? h(CropDialog, {
              src: crop.src,
              ratio: 1,
              title: '图标取景 · ' + crop.label,
              hint: '拖动和缩放，虚线框里就是最终图标（正方形）。',
              onDone: finishIcon,
              onCancel: () => {
                URL.revokeObjectURL(crop.src)
                setCrop(null)
              },
            })
          : null,
        pageCrop
          ? h(CropDialog, {
              src: pageCrop.src,
              ratio: 1,
              title: '插件页图标 · ' + pageCrop.label,
              hint: '拖动和缩放，虚线框里就是最终图标（正方形）。',
              onDone: finishPageIcon,
              onCancel: () => {
                URL.revokeObjectURL(pageCrop.src)
                setPageCrop(null)
              },
            })
          : null,
      )
    }

    function FigureCard(props) {
      const { settings, notify } = props
      const figure = settings.figure
      const fileRef = useRef(null)
      const leftFileRef = useRef(null)
      const [busy, setBusy] = useState(false)
      const dragRef = useRef(null)
      const liveRef = useRef(null)
      const liveRaf = useRef(0)

      const patchFigure = useCallback(
        (patch, options) => writeSettings({ ...settings, figure: { ...figure, ...patch } }, options),
        [settings, figure],
      )

      /** One write per animation frame while dragging; the page follows live. */
      const liveFigure = useCallback(
        (patch) => {
          liveRef.current = patch
          if (liveRaf.current !== 0) return
          liveRaf.current = window.requestAnimationFrame(() => {
            liveRaf.current = 0
            const next = liveRef.current
            liveRef.current = null
            if (next !== null) patchFigure(next)
          })
        },
        [patchFigure],
      )

      /**
       * The stage the drag is measured against.
       *
       * WHY the centre column and not the preview box: `dx`/`dy` are percentages
       * of the centre column, so a drag mapped through the panel's own preview
       * would move the figure by a different amount than the hand moved. Falls
       * back to the preview rect when the column is not mounted.
       */
      const stageRect = (fallbackNode) => {
        try {
          const column = document.querySelector('[class*="_centerCol"]')
          if (column !== null) {
            const rect = column.getBoundingClientRect()
            if (rect.width > 0 && rect.height > 0) return rect
          }
        } catch (error) {
          // Not in a browser (or the column is gone): use the preview.
        }
        return fallbackNode === null ? { width: 1, height: 1 } : fallbackNode.getBoundingClientRect()
      }

      const startDrag = (event, which) => {
        const rect = stageRect(event.currentTarget)
        dragRef.current = {
          which,
          x: event.clientX,
          y: event.clientY,
          dx: which === 'left' ? figure.leftDx : figure.dx,
          dy: which === 'left' ? figure.leftDy : figure.dy,
          width: Math.max(1, rect.width),
          height: Math.max(1, rect.height),
        }
        try {
          event.currentTarget.setPointerCapture(event.pointerId)
        } catch (error) {
          // Dragging still works without capture.
        }
      }

      const moveDrag = (event) => {
        const drag = dragRef.current
        if (drag === null) return
        // `right: dx%` on the right-hand figure means dragging left must INCREASE
        // dx; the left-hand figure sits on `left`, so its sign is the opposite.
        const sign = drag.which === 'left' ? 1 : -1
        const dx = Math.round(
          clampNumber(drag.dx + ((event.clientX - drag.x) / drag.width) * 100 * sign, -50, 50, drag.dx),
        )
        const dy = Math.round(clampNumber(drag.dy - ((event.clientY - drag.y) / drag.height) * 100, -50, 50, drag.dy))
        liveFigure(drag.which === 'left' ? { leftDx: dx, leftDy: dy } : { dx, dy })
      }

      const endDrag = () => {
        dragRef.current = null
      }

      const onFile = useCallback(
        async (event) => {
          const file = event.target.files && event.target.files[0]
          event.target.value = ''
          if (!file) return
          try {
            const result = await fileToFigure(file, 1024)
            pushUndo(settings)
            const error = writeSettings(
              { ...settings, figure: { ...figure, src: result.src, rawSrc: result.src, cutout: 0 } },
              { images: true },
            )
            notify(
              error
                ? '立绘已换上，但没能写进存储：' + error
                : '立绘已换上 · ' + result.width + '×' + result.height,
              error ? 'error' : '',
            )
          } catch (failure) {
            notify(String((failure && failure.message) || failure), 'error')
          }
        },
        [settings, figure, notify],
      )

      const onLeftFile = useCallback(
        async (event) => {
          const file = event.target.files && event.target.files[0]
          event.target.value = ''
          if (!file) return
          try {
            const result = await fileToFigure(file, 1024)
            pushUndo(settings)
            const error = writeSettings(
              { ...settings, figure: { ...figure, leftSrc: result.src, rawLeftSrc: result.src, cutout: 0 } },
              { images: true },
            )
            notify(
              error
                ? '左立绘已换上，但没能写进存储：' + error
                : '左立绘已换上 · ' + result.width + '×' + result.height,
              error ? 'error' : '',
            )
          } catch (failure) {
            notify(String((failure && failure.message) || failure), 'error')
          }
        },
        [settings, figure, notify],
      )
      return h(
        'div',
        { className: 'pb-card' },
        h('h2', { className: 'pb-cardtitle' }, '面板形象 · 立绘'),
        h(
          'p',
          { className: 'pb-cardnote' },
          '在中央工作区右下角浮一张人物图（透明底 PNG 最好），像给自己贴个看板娘。',
        ),
        h(
          'div',
          {
            className: 'pb-figure-stage',
            style: { aspectRatio: '4/3' },
            onPointerDown: (event) => startDrag(event, 'main'),
            onPointerMove: moveDrag,
            onPointerUp: endDrag,
            onPointerCancel: endDrag,
          },
          figure.src || figure.rawSrc
            ? h('img', {
                src: figure.src,
                alt: '立绘预览',
                draggable: false,
                style: { objectFit: 'contain', width: '100%', height: '100%', pointerEvents: 'none' },
              })
            : h('span', { className: 'pb-preview-empty' }, '还没有立绘'),
          figure.src ? h('span', { className: 'pb-stagehint' }, '按住拖动 = 调位置') : null,
        ),
        h(
          'div',
          { className: 'pb-actions' },
          h(
            'button',
            {
              className: 'pb-btn primary',
              type: 'button',
              onClick: () => {
                if (fileRef.current !== null) fileRef.current.click()
              },
            },
            figure.src ? '换一张' : '上传立绘',
          ),
          figure.src
            ? h(
                'button',
                {
                  className: 'pb-btn danger',
                  type: 'button',
                  onClick: () => {
                    pushUndo(settings)
                    writeSettings(
                      { ...settings, figure: { ...figure, src: '', rawSrc: '', cutout: 0 } },
                      { images: true },
                    )
                  },
                },
                '移除立绘',
              )
            : null,
          h('input', { ref: fileRef, type: 'file', accept: 'image/*', style: { display: 'none' }, onChange: onFile }),
        ),
        h(NumberRow, {
          title: '立绘大小',
          description: '占中央工作区宽度的比例。',
          value: figure.size,
          min: 12,
          max: 70,
          step: 1,
          format: (value) => value + '%',
          onChange: (value) => writeSettings({ ...settings, figure: { ...figure, size: value } }),
        }),
        h(NumberRow, {
          title: '立绘不透明度',
          description: '太实会挡内容和输入框；90% 左右最像贴着。',
          value: figure.alpha,
          min: 0.2,
          max: 1,
          step: 0.02,
          format: (value) => Math.round(value * 100) + '%',
          onChange: (value) => writeSettings({ ...settings, figure: { ...figure, alpha: value } }),
        }),
        h(NumberRow, {
          title: '水平位置',
          description: '正数往里推、负数往外拉（占工作区宽度的百分比）。',
          value: figure.dx || 0,
          min: -50,
          max: 50,
          step: 1,
          format: (value) => value + '%',
          onChange: (value) => writeSettings({ ...settings, figure: { ...figure, dx: value } }),
        }),
        h(NumberRow, {
          title: '垂直位置',
          description: '正数往上抬、负数往下沉。',
          value: figure.dy || 0,
          min: -50,
          max: 50,
          step: 1,
          format: (value) => value + '%',
          onChange: (value) => writeSettings({ ...settings, figure: { ...figure, dy: value } }),
        }),
        h('h3', { className: 'pb-subtitle', style: { marginTop: '18px' } }, '左立绘（可选）'),
        h(
          'p',
          { className: 'pb-cardnote' },
          '左边再站一个，像一对看板娘。不填就只保留右边那张——原来的设计一点不变。',
        ),
        h(
          'div',
          {
            className: 'pb-figure-stage',
            style: { aspectRatio: '16/9' },
            onPointerDown: (event) => startDrag(event, 'left'),
            onPointerMove: moveDrag,
            onPointerUp: endDrag,
            onPointerCancel: endDrag,
          },
          figure.leftSrc || figure.rawLeftSrc
            ? h('img', {
                src: figure.leftSrc,
                alt: '左立绘预览',
                draggable: false,
                style: { objectFit: 'contain', width: '100%', height: '100%', pointerEvents: 'none' },
              })
            : h('span', { className: 'pb-preview-empty' }, '没有左立绘'),
          figure.leftSrc
            ? h('span', { className: 'pb-stagehint' }, '按住拖动 = 调位置')
            : null,
        ),
        h(
          'div',
          { className: 'pb-actions' },
          h(
            'button',
            {
              className: 'pb-btn primary',
              type: 'button',
              onClick: () => {
                if (leftFileRef.current !== null) leftFileRef.current.click()
              },
            },
            figure.leftSrc ? '换左立绘' : '上传左立绘',
          ),
          figure.leftSrc
            ? h(
                'button',
                {
                  className: 'pb-btn danger',
                  type: 'button',
                  onClick: () => {
                    pushUndo(settings)
                    writeSettings(
                      { ...settings, figure: { ...figure, leftSrc: '', rawLeftSrc: '', cutout: 0 } },
                      { images: true },
                    )
                  },
                },
                '移除左立绘',
              )
            : null,
          h('input', {
            ref: leftFileRef,
            type: 'file',
            accept: 'image/*',
            style: { display: 'none' },
            onChange: onLeftFile,
          }),
        ),
        h(NumberRow, {
          title: '左立绘大小',
          description: '占中央工作区宽度的比例，比右边略小更稳。',
          value: figure.leftSize,
          min: 12,
          max: 70,
          step: 1,
          format: (value) => value + '%',
          onChange: (value) => writeSettings({ ...settings, figure: { ...figure, leftSize: value } }),
        }),
        h(NumberRow, {
          title: '左立绘不透明度',
          description: '左边离内容远一点，可以比右边稍淡。',
          value: figure.leftAlpha,
          min: 0.2,
          max: 1,
          step: 0.02,
          format: (value) => Math.round(value * 100) + '%',
          onChange: (value) => writeSettings({ ...settings, figure: { ...figure, leftAlpha: value } }),
        }),
        h(NumberRow, {
          title: '左立绘水平位置',
          description: '正数往里推、负数往外拉。',
          value: figure.leftDx || 0,
          min: -50,
          max: 50,
          step: 1,
          format: (value) => value + '%',
          onChange: (value) => writeSettings({ ...settings, figure: { ...figure, leftDx: value } }),
        }),
        h(NumberRow, {
          title: '左立绘垂直位置',
          description: '正数往上抬、负数往下沉。',
          value: figure.leftDy || 0,
          min: -50,
          max: 50,
          step: 1,
          format: (value) => value + '%',
          onChange: (value) => writeSettings({ ...settings, figure: { ...figure, leftDy: value } }),
        }),
        h(
          'div',
          { className: 'pb-row' },
          h(
            'div',
            { className: 'pb-rowtext' },
            h('div', { className: 'pb-rowtitle' }, '贴在哪边'),
            h('div', { className: 'pb-rowdesc' }, '右下角不会挡输入框；左下角会离侧栏近些。'),
          ),
          h(
            'div',
            { className: 'pb-control' },
            h(
              'button',
              {
                className: 'pb-btn',
                type: 'button',
                onClick: () => writeSettings({ ...settings, figure: { ...figure, side: figure.side === 'right' ? 'left' : 'right' } }),
              },
              figure.side === 'right' ? '右下角' : '左下角',
            ),
          ),
        ),
      )
    }

    function AboutTab() {
      return h(
        'div',
        { className: 'pb-card' },
        h('h2', { className: 'pb-cardtitle' }, '纯美'),
        h(
          'p',
          { className: 'pb-cardnote' },
          '崩铁「纯美」命途的名字借来用用：美不在别处，在你每天要看的这一面上。',
        ),
        h(
          'div',
          { style: { marginTop: '10px' } },
          h('div', { className: 'pb-kv' }, h('span', null, '版本'), h('span', null, '0.1.0')),
          h('div', { className: 'pb-kv' }, h('span', null, '作用'), h('span', null, '壁纸与侧栏透度（CSS 层）')),
          h('div', { className: 'pb-kv' }, h('span', null, '数据位置'), h('span', null, '浏览器 localStorage · 只在本机')),
          h('div', { className: 'pb-kv' }, h('span', null, '失效行为'), h('span', null, '宿主 class 改名时这一层自动不生效，退回原样')),
        ),
      )
    }

    function useSettings() {
      const [settings, setSettings] = useState(readSettings)
      useEffect(() => subscribeSettings(setSettings), [])
      return settings
    }

    /** One line for the action bar: what the current plan actually does. */
    function summaryOf(settings) {
      const bits = []
      if (isActive(settings)) bits.push('壁纸')
      const figure = settings.figure || {}
      if (figure.src) bits.push(figure.leftSrc ? '双立绘' : '立绘')
      if (settings.sidebarTone === 'dark') bits.push('深色侧栏')
      if (settings.frame === 'gold') bits.push('金边')
      const iconCount = Object.keys(settings.icons || {}).length
      if (iconCount > 0) bits.push('图标 ' + iconCount)
      if (settings.order && settings.order.enabled) bits.push('自定义顺序')
      const theme = settings.theme || DEFAULT_THEME
      if (theme.accent !== '' || theme.radius > 0 || theme.density !== DEFAULT_THEME.density) bits.push('主题')
      return bits.length > 0 ? bits.join(' · ') : '出厂样子'
    }

    function DiagnosticsCard(props) {
      const { settings, diag, setDiag } = props
      const run = () => setDiag(readDiagnostics(settings).map((row) => row[0] + '：' + row[1]).join('\n'))
      return h(
        'div',
        { className: 'pb-card' },
        h(
          'div',
          { className: 'pb-cardhead' },
          h('h2', { className: 'pb-cardtitle' }, '自检'),
          h('span', { style: { flex: 1 } }),
          h('button', { className: 'pb-btn', type: 'button', onClick: run }, diag ? '刷新自检' : '跑一次'),
          diag
            ? h(
                'button',
                {
                  className: 'pb-btn',
                  type: 'button',
                  onClick: () => {
                    try {
                      navigator.clipboard.writeText(diag)
                    } catch (error) {
                      // No clipboard: the text is still selectable below.
                    }
                  },
                },
                '复制',
              )
            : null,
        ),
        h('p', { className: 'pb-cardnote' }, '这一层在页面上到底读到了什么。出问题时把这段贴出来就够了。'),
        diag
          ? h(
              'pre',
              {
                style: {
                  marginTop: '10px',
                  padding: '10px 12px',
                  borderRadius: '8px',
                  border: '1px solid var(--dsw-alias-border-l1)',
                  background: 'var(--dsw-alias-bg-layer-2)',
                  fontSize: '12px',
                  lineHeight: '1.6',
                  whiteSpace: 'pre-wrap',
                },
              },
              diag,
            )
          : null,
      )
    }

    function Shell() {
      const settings = useSettings()
      const [tab, setTab] = useState('appearance')
      const [flash, setFlash] = useState({ text: '', tone: '' })
      const [armed, setArmed] = useState(false)
      const [diag, setDiag] = useState('')
      const [depth, setDepth] = useState(() => undoDepth())
      const [conflicts, setConflicts] = useState(() => orderConflicts())
      const holdRef = useRef(false)

      useEffect(() => subscribeUndo(setDepth), [])

      const notify = useCallback((text, tone) => {
        setFlash({ text, tone: tone || '' })
        window.setTimeout(() => setFlash({ text: '', tone: '' }), 4200)
      }, [])

      const patch = useCallback((next) => {
        const error = writeSettings(next)
        if (error) notify('保存失败：' + error, 'error')
        return error
      }, [notify])

      const reset = useCallback(() => {
        if (!armed) {
          setArmed(true)
          window.setTimeout(() => setArmed(false), 6000)
          return
        }
        setArmed(false)
        resetSettings()
        notify('已恢复默认：壁纸、立绘、图标、主题都回到出厂。')
      }, [armed, notify])

      // WHY pointerdown/up: the shipped look has to be visible exactly while the
      // key is held, and it must come back on its own if the pointer slides off.
      const hold = useCallback(() => {
        if (holdRef.current) return
        holdRef.current = true
        previewOff()
      }, [])
      const release = useCallback(() => {
        if (!holdRef.current) return
        holdRef.current = false
        previewOn(settings)
      }, [settings])

      const tabs = [
        { id: 'appearance', label: '外观' },
        { id: 'sidebar', label: '侧栏' },
        { id: 'theme', label: '主题' },
        { id: 'more', label: '更多' },
      ]

      let body = null
      if (tab === 'appearance') {
        body = h(
          'div',
          null,
          h(AppearanceTab, { settings, patch, notify }),
          h(FigureCard, { settings, notify }),
        )
      } else if (tab === 'sidebar') {
        body = h(SidebarTab, {
          settings,
          notify,
          conflicts,
          onRecheck: () => setConflicts(refreshConflicts()),
        })
      } else if (tab === 'theme') {
        body = h('div', null, h(StyleCard, { settings }), h(ThemeTab, { settings, notify }))
      } else {
        body = h(
          'div',
          null,
          h(TransferCard, { settings, notify }),
          h(DiagnosticsCard, { settings, diag, setDiag }),
          h(AboutTab, null),
        )
      }

      return h(
        'div',
        { className: 'pb-root' },
        h(
          'div',
          { className: 'pb-shell' },
          h('p', { className: 'pb-eyebrow' }, 'Pure Beauty'),
          h('h1', { className: 'pb-title' }, '纯美'),
          h(
            'p',
            { className: 'pb-lede' },
            '给每天要看的这一面换身衣服。所有改动只活在这个浏览器里，面板里点两下就能全退回去。',
          ),
          h(
            'div',
            { className: 'pb-tabs', role: 'tablist' },
            tabs.map((item) =>
              h(
                'button',
                {
                  key: item.id,
                  type: 'button',
                  role: 'tab',
                  'aria-selected': tab === item.id,
                  className: 'pb-tab' + (tab === item.id ? ' on' : ''),
                  onClick: () => setTab(item.id),
                },
                item.label,
              ),
            ),
          ),
          h(
            'div',
            { className: 'pb-actionbar' },
            h('span', { className: 'pb-chip', title: summaryOf(settings) }, summaryOf(settings)),
            h(
              'button',
              {
                className: 'pb-btn',
                type: 'button',
                onPointerDown: hold,
                onPointerUp: release,
                onPointerLeave: release,
                onPointerCancel: release,
                onBlur: release,
              },
              '按住看原样',
            ),
            h(
              'button',
              {
                className: 'pb-btn',
                type: 'button',
                disabled: depth === 0,
                onClick: () => {
                  if (!undoLast()) notify('没有可撤销的步骤了', 'error')
                },
              },
              depth > 0 ? '撤销（' + depth + '）' : '撤销',
            ),
            h(
              'button',
              { className: 'pb-btn danger' + (armed ? ' armed' : ''), type: 'button', onClick: reset },
              armed ? '再点一次：恢复默认' : '默认',
            ),
            h('span', { className: 'pb-note', style: { margin: 0, flex: 1 } }, '改动只活在本机。'),
          ),
          body,
          flash.text
            ? h('div', { className: 'pb-flash' + (flash.tone === 'error' ? ' error' : ''), role: 'status' }, flash.text)
            : null,
        ),
      )
    }

    // ---------------------------------------------------------------- 入口

    return {
      inject: ['slots'],
      // The test surface: the exact pure functions that ship, so the suite
      // exercises the same strings the page uses instead of a copy.
      __pure: {
        clampNumber,
        defaultSettings,
        normalizeSettings,
        isActive,
        hasAnyDecor,
        fitWithin,
        dataUrlBytes,
        buildCss,
        cropGeometry,
        cropSourceRect,
        imageSignature,
        splitSettings,
        joinSettings,
      },
      apply(ctx) {
        // A failure in one half must not take the other down: the sidebar row is
        // what lets the user reach the panel and undo a bad plan, so every effect
        // runs inside its own guard and records what it caught.
        const failures = []
        const guard = (label, run) => {
          try {
            return run()
          } catch (error) {
            failures.push(label + ': ' + String((error && error.message) || error))
            if (typeof window !== 'undefined') window.__pureBeautyErrors = failures.slice()
            try {
              console.warn('[pure-beauty] ' + label, error)
            } catch (warningFailure) {
              // Nothing else to report to.
            }
            return undefined
          }
        }

        // The panel stylesheet is an effect, so unloading the plugin takes it
        // away even when the panel was never opened.
        guard('panel css', () =>
          ctx.effect(() => {
            const tag = document.createElement('style')
            tag.setAttribute('data-dsh-pure-beauty-panel', '')
            tag.dataset.plugin = NS
            tag.textContent = CSS
            document.head.appendChild(tag)
            return () => {
              if (tag.parentNode !== null) tag.parentNode.removeChild(tag)
            }
          }, NS + ': panel css'),
        )

        // The decoration layer: applied once at mount, then kept in sync with
        // the stored plan from the same module state. The sidebar observer
        // re-stamps rows after the shell replaces them.
        guard('decoration', () =>
          ctx.effect(() => {
            // Handing the live context to the module lets the row pass resolve
            // real slot entries (labels from other plugins) instead of guessing
            // from DOM text alone.
            ctxRef = ctx
            let current = readSettings()
            applySettings(current)
            observeSidebar(() => current)
            const off = subscribeSettings((next) => {
              current = next
              applySettings(next)
            })
            // A pending throttled write dies with the tab unless it is flushed
            // while the page can still run one more synchronous task.
            const onHide = () => flushPersist()
            const onVisibility = () => {
              if (document.visibilityState === 'hidden') flushPersist()
            }
            window.addEventListener('pagehide', onHide)
            document.addEventListener('visibilitychange', onVisibility)
            return () => {
              window.removeEventListener('pagehide', onHide)
              document.removeEventListener('visibilitychange', onVisibility)
              ctxRef = null
              off()
              detachLayer()
            }
          }, NS + ': decoration'),
        )

        guard('slot entries', () => readSlotEntries(ctx))

        // Each half runs inside its own guard, so a failure in the decoration
        // can never hide the sidebar row that leads back to the panel.
        guard('sidebar row', () =>
          ctx.effect(
            () =>
              ctx.slots.inject('sidebar.panellist', () =>
                // No `order`: the list puts ordered rows ahead of unordered ones,
                // and every other plugin ships unordered. Leaving it off keeps a
                // freshly installed plugin at the bottom of the rail.
                ctx.slots.register({ name: 'sidebar.panellist', id: 'pure-beauty', label: '纯美' }, PureBeautyIcon),
              ),
            NS + ': sidebar row',
          ),
        )

        guard('main panel', () =>
          ctx.effect(
            () => ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'pure-beauty' }, Shell)),
            NS + ': main panel',
          ),
        )

        if (typeof window !== 'undefined') window.__pureBeautyErrors = failures
      },
    }
  },
})
