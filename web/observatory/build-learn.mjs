import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { build } from 'vite'

// Build a classic script so file:// opening needs no module requests or server.
// Keep this output independent from the web manifest and dist directory.
const { values } = parseArgs({
  options: {
    pack: { type: 'boolean', default: false },
    out: { type: 'string', default: '../../build' },
  },
})
const [bundle] = await build({
  configFile: false,
  publicDir: false,
  define: {
    'process.env.NODE_ENV': JSON.stringify('production'),
    __LESSON_PACK__: JSON.stringify(values.pack),
  },
  build: {
    target: 'es2022',
    write: false,
    cssCodeSplit: false,
    lib: { entry: resolve('src/learn/offline.tsx'), formats: ['iife'], name: 'ObservatoryLesson' },
  },
})
const script = bundle.output.find((f) => f.type === 'chunk')
const styles = bundle.output.find((f) => f.fileName.endsWith('.css'))
if (bundle.output.length !== 2 || !script || !styles)
  throw Error('Expected one script and one stylesheet')
const licenses = []
for (const name of ['react', 'react-dom', 'scheduler', 'lucide-react']) {
  const content = await readFile(resolve('node_modules', name, 'LICENSE'), 'utf8')
  licenses.push(name + '\n' + content.replaceAll('&', '&amp;').replaceAll('<', '&lt;'))
}
const html = [
  '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1">',
  "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; base-uri 'none'\">",
  '<title>教学模式 · Observatory</title><style>body{margin:0}',
  styles.source,
  '</style></head><body><div id="root"><noscript>请在启用 JavaScript 的浏览器中打开教学模式。</noscript></div>',
  '<script>' + script.code.replace(/<\/script/gi, '<\\/script') + '</script>',
  '<pre hidden>' + licenses.join('\n\n') + '</pre></body></html>',
].join('\n')
const target = resolve(values.out)
await mkdir(target, { recursive: true })
await writeFile(resolve(target, '教学模式.html'), html)
console.log(
  'Wrote 教学模式.html (' +
    Buffer.byteLength(html) +
    ' bytes, ' +
    (values.pack ? 'pack' : 'standalone') +
    ')',
)
