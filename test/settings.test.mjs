// dsh-pure-beauty 纯函数单测：用 vm 装一份 client.js，拿 factory 返回的
// __pure 表面。这样测的是真正上页面的那份代码，不是拷贝。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import vm from 'node:vm'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const here = dirname(fileURLToPath(import.meta.url))
const clientPath = join(here, '..', 'client.js')

/** Load client.js under a fake module loader and return its exported surface. */
function loadClient() {
  const code = readFileSync(clientPath, 'utf8')
  let definition = null
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(next) {
          definition = next
        },
      },
    },
    document: { head: { appendChild() {} }, createElement: () => ({ dataset: {}, setAttribute() {} }) },
    localStorage: null,
    console,
  }
  vm.runInNewContext(code, sandbox, { filename: clientPath })
  assert.ok(definition, 'client.js 没有注册到 window.__ModuleLoader__')
  assert.equal(definition.id, 'dsh-pure-beauty')

  const fakeReact = {
    createElement: () => null,
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useEffect: () => {},
    useCallback: (fn) => fn,
    useRef: (initial) => ({ current: initial === undefined ? null : initial }),
  }
  const exported = definition.factory(() => fakeReact)
  assert.ok(exported.__pure, 'factory 没有导出 __pure 测试面')
  return exported.__pure
}

const pure = loadClient()

/** Compare across the vm realm boundary: same JSON, not same prototype. */
function sameJson(actual, expected) {
  assert.equal(JSON.stringify(actual), JSON.stringify(expected))
}

test('defaultSettings：默认关闭且不带壁纸', () => {
  const settings = pure.defaultSettings()
  assert.equal(settings.on, false)
  assert.equal(settings.wallpaper.src, '')
  assert.equal(pure.isActive(settings), false)
})

test('normalizeSettings：垃圾输入回退成默认值', () => {
  for (const bad of [null, undefined, 42, 'x', []]) {
    sameJson(pure.normalizeSettings(bad), pure.defaultSettings())
  }
})

test('normalizeSettings：逐字段防御，一个坏值不丢其他设置', () => {
  const settings = pure.normalizeSettings({
    on: true,
    wallpaper: { src: 'data:image/jpeg;base64,AAA', blur: 999, dim: -5, sideAlpha: 'oops', width: 1920, height: 1080 },
  })
  assert.equal(settings.on, true)
  assert.equal(settings.wallpaper.src, 'data:image/jpeg;base64,AAA')
  assert.equal(settings.wallpaper.blur, 40)
  assert.equal(settings.wallpaper.dim, 0)
  assert.equal(settings.wallpaper.sideAlpha, 0.72)
  assert.equal(settings.wallpaper.width, 1920)
})

test('normalizeSettings：panelAlpha 允许一路到 0（完全透出壁纸）', () => {
  assert.equal(pure.normalizeSettings({}).wallpaper.panelAlpha, 0.86)
  assert.equal(pure.normalizeSettings({ wallpaper: { panelAlpha: -1 } }).wallpaper.panelAlpha, 0)
  assert.equal(pure.normalizeSettings({ wallpaper: { panelAlpha: 0 } }).wallpaper.panelAlpha, 0)
  assert.equal(pure.normalizeSettings({ wallpaper: { panelAlpha: 9 } }).wallpaper.panelAlpha, 1)
})

test('normalizeSettings：左立绘只收图片，没有就留空', () => {
  const bare = pure.normalizeSettings({})
  assert.equal(bare.figure.leftSrc, '')
  assert.equal(bare.figure.leftAlpha, 0.86)
  assert.equal(bare.figure.leftSize, 30)
  const withLeft = pure.normalizeSettings({ figure: { leftSrc: 'data:image/png;base64,QQ==' } })
  assert.equal(withLeft.figure.leftSrc, 'data:image/png;base64,QQ==')
  const badLeft = pure.normalizeSettings({ figure: { leftSrc: 'javascript:alert(1)' } })
  assert.equal(badLeft.figure.leftSrc, '')
})

test('normalizeSettings：侧栏色调与描边只有合法枚举', () => {
  assert.equal(pure.normalizeSettings({}).sidebarTone, 'light')
  assert.equal(pure.normalizeSettings({}).frame, 'none')
  assert.equal(pure.normalizeSettings({ sidebarTone: 'dark' }).sidebarTone, 'dark')
  assert.equal(pure.normalizeSettings({ sidebarTone: 'whatever' }).sidebarTone, 'light')
  assert.equal(pure.normalizeSettings({ frame: 'gold' }).frame, 'gold')
  assert.equal(pure.normalizeSettings({ frame: 'whatever' }).frame, 'none')
})

test('buildCss：面板不透明度与侧栏透度分别落到各自的层', () => {
  const css = pure.buildCss(
    pure.normalizeSettings({
      on: true,
      wallpaper: { src: 'data:image/jpeg;base64,QQ==', sideAlpha: 0.6, panelAlpha: 0.9 },
    }),
  )
  assert.match(css, /_sidebarCol"\] \[class\*="_root"\]/)
  assert.match(css, /_centerCol"\] \[class\*="_root"\]/)
  assert.match(css, /60%/)
  assert.match(css, /90%/)
  assert.match(css, /color-mix\(in srgb,/)
})

test('normalizeSettings：只接受 data:image/ 的壁纸来源', () => {
  const settings = pure.normalizeSettings({ on: true, wallpaper: { src: 'javascript:alert(1)' } })
  assert.equal(settings.wallpaper.src, '')
  assert.equal(pure.isActive(settings), false)
})

test('buildCss：未启用时返回空串（调用方据此摘掉 style 标签）', () => {
  // `glass` ships at 60, so "nothing on" means asking for it explicitly.
  const off = { ...pure.defaultSettings(), glass: 0 }
  assert.equal(pure.buildCss(off), '')
  assert.equal(pure.buildCss(pure.normalizeSettings({ on: true, wallpaper: { src: '' }, glass: 0 })), '')
})

test('buildCss：壁纸、模糊、暗化、侧栏透度都写进规则', () => {
  const css = pure.buildCss(
    pure.normalizeSettings({
      on: true,
      wallpaper: { src: 'data:image/jpeg;base64,QUJD', blur: 12, dim: 0.5, sideAlpha: 0.6 },
    }),
  )
  assert.match(css, /body::before/)
  assert.match(css, /url\("data:image\/jpeg;base64,QUJD"\)/)
  assert.match(css, /blur\(12px\)/)
  assert.match(css, /rgba\(8,10,18,0\.5\)/)
  assert.match(css, /_sidebarCol/)
  assert.match(css, /60%/)
  assert.match(css, /--dsw-specific-sidebar-fill/)
})

test('buildCss：确定性 —— 同一设置两次生成逐字节一致', () => {
  const settings = pure.normalizeSettings({
    on: true,
    wallpaper: { src: 'data:image/png;base64,QQ==', blur: 3, dim: 0.2, sideAlpha: 0.9 },
  })
  assert.equal(pure.buildCss(settings), pure.buildCss(settings))
})

test('fitWithin：只缩不放', () => {
  sameJson(pure.fitWithin(800, 600, 2560), { width: 800, height: 600 })
  sameJson(pure.fitWithin(5120, 2880, 2560), { width: 2560, height: 1440 })
  sameJson(pure.fitWithin(0, 0, 2560), { width: 1, height: 1 })
})

test('dataUrlBytes：按 base64 长度估算', () => {
  assert.equal(pure.dataUrlBytes('data:image/jpeg;base64,QUJD'), 3)
  assert.equal(pure.dataUrlBytes('nope'), 0)
  assert.equal(pure.dataUrlBytes(null), 0)
})

test('clampNumber：非数字回落，越界夹住', () => {
  assert.equal(pure.clampNumber(undefined, 0, 10, 4), 4)
  assert.equal(pure.clampNumber('7', 0, 10, 4), 7)
  assert.equal(pure.clampNumber(99, 0, 10, 4), 10)
})

test('order：坏行被丢掉、重复 label 只留第一个', () => {
  const settings = pure.normalizeSettings({
    order: {
      enabled: true,
      rows: [
        { key: 'p:a', label: 'A' },
        { key: 'p:a2', label: 'A' },
        { label: '' },
        { label: 42 },
        null,
        { key: 'p:b', label: 'B' },
      ],
    },
  })
  assert.equal(settings.order.enabled, true)
  sameJson(settings.order.rows, [
    { key: 'p:a', label: 'A' },
    { key: 'p:b', label: 'B' },
  ])
})

test('order：同一行 p: 键优先于 ~label 旧记录', () => {
  const settings = pure.normalizeSettings({
    order: {
      rows: [
        { key: '~A', label: 'A' },
        { key: 'p:a', label: 'A' },
        { key: '~B', label: 'B' },
      ],
    },
  })
  sameJson(settings.order.rows, [
    { key: 'p:a', label: 'A' },
    { key: '~B', label: 'B' },
  ])
})

test('order：label 超长被截断上限内保留，非法项不进来', () => {
  const settings = pure.normalizeSettings({ order: { rows: [{ label: 'x'.repeat(200) }] } })
  assert.equal(settings.order.rows.length, 0)
})

test('icons：只收 data:image/ 的图，别的值一律丢掉', () => {
  const settings = pure.normalizeSettings({
    icons: {
      纯美: 'data:image/png;base64,QQ==',
      坏图: 'javascript:alert(1)',
      空: '',
    },
  })
  sameJson(Object.keys(settings.icons), ['纯美'])
  assert.equal(settings.icons['纯美'], 'data:image/png;base64,QQ==')
})

test('pageIcons：插件页图标独立一套 key，同样只收图片', () => {
  const settings = pure.normalizeSettings({
    pageIcons: { 子智能体: 'data:image/png;base64,QQ==', 坏: 'javascript:alert(1)' },
  })
  sameJson(Object.keys(settings.pageIcons), ['子智能体'])
  assert.equal(settings.pageIcons['子智能体'], 'data:image/png;base64,QQ==')
})

test('figure：默认值、上下界与左右边', () => {
  const empty = pure.normalizeSettings({}).figure
  assert.equal(empty.src, '')
  assert.equal(empty.alpha, 0.92)
  assert.equal(empty.size, 34)
  assert.equal(empty.side, 'right')

  const clamped = pure.normalizeSettings({ figure: { src: 'data:image/png;base64,QQ==', alpha: 3, size: 200, side: 'left' } }).figure
  assert.equal(clamped.alpha, 1)
  assert.equal(clamped.size, 70)
  assert.equal(clamped.side, 'left')
})

test('hasAnyDecor：任一种装饰都算开', () => {
  // `glass` defaults to 60 (a decoration on its own), so exclude it first.
  assert.equal(pure.hasAnyDecor({ ...pure.defaultSettings(), glass: 0 }), false)
  // Glass alone needs a wallpaper behind it to count — a veil over flat colour
  // is a no-op, so `hasAnyDecor` must not keep the stylesheet alive for it.
  assert.equal(pure.hasAnyDecor(pure.defaultSettings()), false)
  assert.equal(
    pure.hasAnyDecor(
      pure.normalizeSettings({ on: true, wallpaper: { src: 'data:image/jpeg;base64,QUJD' }, glass: 60 }),
    ),
    true,
  )
  assert.equal(pure.hasAnyDecor(pure.normalizeSettings({ icons: { A: 'data:image/png;base64,QQ==' } })), true)
  assert.equal(pure.hasAnyDecor(pure.normalizeSettings({ figure: { src: 'data:image/png;base64,QQ==' } })), true)
})

test('buildCss：有图标时写出隐藏原图标的规则', () => {
  const css = pure.buildCss(pure.normalizeSettings({ icons: { A: 'data:image/png;base64,QQ==' } }))
  assert.match(css, /\[data-pb-icon\] > svg/)
  assert.match(css, /\[data-pb-icon\] > img/)
  assert.match(css, /display: none !important/)
})

test('buildCss：立绘写进 centerCol::after，带左右与透明度', () => {
  const css = pure.buildCss(
    pure.normalizeSettings({ figure: { src: 'data:image/png;base64,QQ==', size: 40, alpha: 0.5, side: 'left' } }),
  )
  assert.match(css, /_centerCol"\]::after/)
  assert.match(css, /url\("data:image\/png;base64,QQ=="\)/)
  assert.match(css, /opacity: 0\.5/)
  assert.match(css, /left: 0%;/)
  assert.match(css, /bottom: 0%;/)
  assert.match(css, /width: 40%/)
})

test('buildCss：只有排序没有装饰时不出样式表', () => {
  const css = pure.buildCss(
    pure.normalizeSettings({ order: { enabled: true, rows: [{ key: 'p:a', label: 'A' }] }, glass: 0 }),
  )
  assert.equal(css, '')
})

test('theme：默认值、上下界、非法强调色被丢弃', () => {
  const base = pure.normalizeSettings({}).theme
  assert.equal(base.accent, '')
  assert.equal(base.radius, 0)
  assert.equal(base.density, 100)

  const clamped = pure.normalizeSettings({ theme: { accent: 'red', radius: 99, density: 10 } }).theme
  assert.equal(clamped.accent, '')
  assert.equal(clamped.radius, 24)
  assert.equal(clamped.density, 70)
})

test('buildCss：主题三项分别落到对应层', () => {
  const css = pure.buildCss(pure.normalizeSettings({ theme: { accent: '#8b5cf6', radius: 12, density: 120 } }))
  assert.match(css, /--dsw-alias-brand-primary: #8b5cf6/)
  assert.match(css, /--dsw-radius-md: 12px/)
  assert.match(css, /--dsh-sidebar-row-padding: 14px/)
})

test('hasAnyDecor：只开主题也算装饰', () => {
  assert.equal(pure.hasAnyDecor(pure.normalizeSettings({ theme: { accent: '#8b5cf6' } })), true)
})

test('cropGeometry：cover 缩放、居中、平移', () => {
  const geometry = pure.cropGeometry(1000, 500, 800, 450, 1, 0, 0)
  assert.equal(geometry.scale, 0.9)
  assert.equal(geometry.displayW, 900)
  assert.equal(geometry.displayH, 450)
  assert.equal(geometry.left, -50)
  assert.equal(geometry.top, 0)
})

test('cropGeometry：放大与拖动改变取景', () => {
  const zoomed = pure.cropGeometry(1000, 500, 800, 450, 2, 0, 0)
  assert.equal(zoomed.scale, 1.8)
  const panned = pure.cropGeometry(1000, 500, 800, 450, 1, 40, -20)
  assert.equal(panned.left, -10)
  assert.equal(panned.top, -20)
})

test('cropSourceRect：取的是图内坐标，不越界', () => {
  const rect = pure.cropSourceRect(1000, 500, 800, 450, 1, 0, 0)
  assert.ok(Math.abs(rect.x - 50 / 0.9) < 0.01)
  assert.ok(Math.abs(rect.width - 800 / 0.9) < 0.01)
  assert.ok(rect.x >= 0 && rect.y >= 0)
  assert.ok(rect.width <= 1000 && rect.height <= 500)
})

test('imageSignature：只看图不看参数', () => {
  const base = pure.normalizeSettings({})
  const nudged = pure.normalizeSettings({ wallpaper: { ...base.wallpaper, alpha: 90 } })
  assert.equal(pure.imageSignature(base), pure.imageSignature(nudged))
  const painted = pure.normalizeSettings({
    wallpaper: { ...base.wallpaper, src: 'data:image/png;base64,AAAA' },
  })
  assert.notEqual(pure.imageSignature(base), pure.imageSignature(painted))
})

test('splitSettings / joinSettings：图片进另一半，参数里不留 base64', () => {
  const base = pure.defaultSettings()
  const settings = pure.normalizeSettings({
    on: true,
    wallpaper: { ...base.wallpaper, src: 'data:image/png;base64,AAAAAAAA' },
    figure: { ...base.figure, src: 'data:image/png;base64,BBBB' },
  })
  const split = pure.splitSettings(settings)
  assert.equal(split.params.wallpaper.src, '')
  assert.equal(split.params.figure.src, '')
  assert.equal(split.images.wallpaper, settings.wallpaper.src)
  assert.equal(split.images.figure.src, settings.figure.src)
  assert.ok(!JSON.stringify(split.params).includes('base64'), '参数半边不该出现图片数据')
  const back = pure.normalizeSettings(pure.joinSettings(split.params, split.images))
  assert.equal(back.wallpaper.src, settings.wallpaper.src)
  assert.equal(back.figure.src, settings.figure.src)
})
