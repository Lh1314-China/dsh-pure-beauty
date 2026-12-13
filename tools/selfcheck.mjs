// dsh-pure-beauty 自检：装之前先跑一遍，把「装完才发现」的问题挡在门外。
// 只读：不写任何文件。任一 FAIL 退出码 1。
import { readFileSync, existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const here = dirname(fileURLToPath(import.meta.url))
const dir = resolve(here, '..')
const pkgPath = join(dir, 'package.json')

const results = []
function check(name, fn) {
  try {
    const detail = fn()
    results.push({ ok: true, name, detail: detail || 'ok' })
  } catch (error) {
    results.push({ ok: false, name, detail: String((error && error.message) || error) })
  }
}

function readJson(file) {
  const text = readFileSync(file, 'utf8')
  if (/\uFFFD/.test(text)) throw new Error('文件里有替换字符（可能是编码坏了）：' + file)
  return JSON.parse(text)
}

let pkg = null
check('package.json 可解析', () => {
  pkg = readJson(pkgPath)
  return pkg.name + '@' + pkg.version
})

check('package.json 名称与包名一致', () => {
  if (!pkg) throw new Error('package.json 没读到')
  if (pkg.name !== 'dsh-pure-beauty') throw new Error('name 是 ' + pkg.name)
  return pkg.name
})

check('manifest：bundle.patch 与 client.platform', () => {
  const bundle = pkg && pkg.dsh && pkg.dsh.bundle
  const client = pkg && pkg.dsh && pkg.dsh.client
  if (!bundle || bundle.patch !== './cordis.patch.yml') throw new Error('dsh.bundle.patch 缺失或不是 ./cordis.patch.yml')
  if (!client || client.platform !== 'web') throw new Error('dsh.client.platform 不是 web')
  if (client.immediately !== true) throw new Error('dsh.client.immediately 不是 true')
  return 'bundle + client(web, immediately)'
})

check('cordis.patch.yml：insert 列表且 id 唯一', () => {
  const file = join(dir, 'cordis.patch.yml')
  if (!existsSync(file)) throw new Error('缺少 cordis.patch.yml')
  const text = readFileSync(file, 'utf8')
  if (!/^-\s*insert:/m.test(text)) throw new Error('不是 insert 列表（裸 id 会被当成覆盖不存在的行）')
  if (!text.includes("id: pure-beauty")) throw new Error('insert 里没有 id: pure-beauty')
  if (!text.includes("name: dsh-pure-beauty") && !text.includes("name: 'dsh-pure-beauty'")) {
    throw new Error('insert 里的 name 与包名不一致')
  }
  const ids = [...text.matchAll(/^\s+-\s+id:\s*(\S+)/gm)].map((m) => m[1])
  if (new Set(ids).size !== ids.length) throw new Error('insert 里出现了重复 id')
  return ids.join(',')
})

check('index.js：导出 apply 与唯一 name', () => {
  const text = readFileSync(join(dir, 'index.js'), 'utf8')
  if (!/export\s+function\s+apply\s*\(/.test(text)) throw new Error('没有 export function apply()')
  if (!/export\s+const\s+name\s*=\s*'pure-beauty'/.test(text)) throw new Error("name 不是 'pure-beauty'")
  return 'apply + name'
})

check('client.js：注册进 __ModuleLoader__ 且 id 正确', () => {
  const text = readFileSync(join(dir, 'client.js'), 'utf8')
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
  vm.runInNewContext(text, sandbox, { filename: 'client.js' })
  if (!definition) throw new Error('没有调用 window.__ModuleLoader__.load')
  if (definition.id !== 'dsh-pure-beauty') throw new Error('id 是 ' + definition.id)
  const fakeReact = {
    createElement: () => null,
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useEffect: () => {},
    useCallback: (fn) => fn,
    useRef: (initial) => ({ current: initial === undefined ? null : initial }),
  }
  const exported = definition.factory(() => fakeReact)
  if (!exported || typeof exported.apply !== 'function') throw new Error('factory 没有返回 apply()')
  if (!exported.__pure) throw new Error('factory 没有导出 __pure（单测表面）')
  const names = Object.keys(exported.__pure)
  const required = ['normalizeSettings', 'buildCss', 'fitWithin', 'dataUrlBytes', 'isActive']
  for (const name of required) {
    if (typeof exported.__pure[name] !== 'function') throw new Error('__pure 缺少 ' + name)
  }
  return 'id + apply + __pure(' + names.length + ')'
})

check('client.js：不加载宿主 Client 包', () => {
  const text = readFileSync(join(dir, 'client.js'), 'utf8')
  const forbidden = [
    /require\(\s*['"]@deepseek-ai\/dsh-client-ui-primitives['"]/,
    /require\(\s*['"]@deepseek-ai\/dsh-client-[a-z-]+['"]/,
    /from\s+['"]@deepseek-ai\//,
  ]
  for (const pattern of forbidden) {
    if (pattern.test(text)) throw new Error('出现了宿主 Client 包引用：' + pattern)
  }
  return '只 require react'
})

check('client.js：面板 CSS 只用 token，不写死主题色', () => {
  const text = readFileSync(join(dir, 'client.js'), 'utf8')
  const start = text.indexOf('const CSS = [')
  const end = text.indexOf("].join('\\n')", start)
  if (start < 0 || end < 0) throw new Error('找不到面板 CSS 常量块')
  const css = text.slice(start, end)
  // 只查 CSS 块：图标 SVG 的渐变色属于 artwork，允许自带颜色。
  const literal = /#[0-9a-fA-F]{3,8}\b|rgba?\(\s*\d+\s*,\s*\d+\s*,\s*\d+/g
  const hits = css.match(literal) || []
  // 唯一的例外：壁纸暗化遮罩与裁剪层的中性深色（不是主题色），写死才可预测。
  const veil = hits.filter((hit) => !/rgba\(8,10,18/.test(hit) && !/rgba\(0,0,0/.test(hit))
  if (veil.length > 0) throw new Error('CSS 里写死的颜色：' + veil.slice(0, 3).join(', '))
  return '颜色走 token（中性遮罩除外）'
})

check('locale：zh / en 可解析且有 meta.title', () => {
  const names = []
  for (const lang of ['zh', 'en']) {
    const data = readJson(join(dir, 'locale', lang + '.json'))
    if (!data.meta || typeof data.meta.title !== 'string' || data.meta.title.length === 0) {
      throw new Error(lang + '.json 缺 meta.title')
    }
    if (!data.meta.detail) throw new Error(lang + '.json 缺 meta.detail')
    names.push(lang + ':' + data.meta.title)
  }
  return names.join(' / ')
})

check('docs/DETAIL.md 存在', () => {
  const file = join(dir, 'docs', 'DETAIL.md')
  if (!existsSync(file)) throw new Error('缺少 docs/DETAIL.md')
  return '存在'
})

check('icon.svg 存在且是 svg', () => {
  const file = join(dir, 'icon.svg')
  if (!existsSync(file)) throw new Error('缺少 icon.svg')
  const text = readFileSync(file, 'utf8')
  if (!/<svg[\s>]/.test(text)) throw new Error('icon.svg 不是 svg')
  return 'svg'
})

check('测试文件存在', () => {
  const file = join(dir, 'test', 'settings.test.mjs')
  if (!existsSync(file)) throw new Error('缺少 test/settings.test.mjs')
  return '存在'
})

for (const item of results) {
  console.log((item.ok ? 'PASS' : 'FAIL') + '  ' + item.name + '  —  ' + item.detail)
}
const failed = results.filter((item) => !item.ok)
console.log('')
console.log('自检：' + (results.length - failed.length) + '/' + results.length + ' 通过' + (failed.length ? '，' + failed.length + ' 项失败' : ''))
process.exit(failed.length === 0 ? 0 : 1)
