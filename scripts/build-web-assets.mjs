import { readFile, writeFile } from 'node:fs/promises';

const sources = [
  ['/', 'index.html', 'text/html; charset=utf-8'],
  ['/app.js', 'app.js', 'text/javascript; charset=utf-8'],
  ['/styles.css', 'styles.css', 'text/css; charset=utf-8'],
];

const entries = await Promise.all(sources.map(async ([path, file, type]) => [
  path, { type, content: await readFile(new URL('../public/' + file, import.meta.url), 'utf8') },
]));
const source = 'export default ' + JSON.stringify(Object.fromEntries(entries)) + ';\n';
await writeFile(new URL('../src/web-assets.generated.js', import.meta.url), source);
