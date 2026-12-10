// TEMPORARY diagnostic (branch only, removed right after use).
// Feeds the real workbook to the parser that is live on main and to the parser
// that was live before PR #155, and reports counts / errors / timing only.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
const bytes = readFileSync(process.env.WORKBOOK);
const out = [];
out.push(`bytes=${bytes.length} md5=${createHash('md5').update(bytes).digest('hex')} zipSignature=${bytes[0] === 0x50 && bytes[1] === 0x4b}`);
const count = (c) => `modules=${c.modules.length} inverters=${c.inverters.length} cables=${c.cables.length} optimizers=${(c.optimizers || []).length}`;
for (const [label, file] of [['NEW parser (main, #157)', process.env.NEW_PARSER], ['OLD parser (before #155)', process.env.OLD_PARSER]]) {
  try {
    const m = await import(pathToFileURL(file).href);
    const c0 = process.cpuUsage(), t0 = performance.now();
    const c = await m.extractCatalogue(new Uint8Array(bytes), 'Software Engine.xlsm');
    const u = process.cpuUsage(c0);
    out.push(`${label}: OK ${count(c)} | wall ${(performance.now() - t0).toFixed(0)} ms, cpu ${((u.user + u.system) / 1000).toFixed(0)} ms`);
    const bad = { modules: c.modules.filter((r) => !r.make || !r.model || r.wp == null).length, inverters: c.inverters.filter((r) => !r.make || !r.model).length, cables: c.cables.filter((r) => !r.make).length };
    out.push(`   rows the browser import would reject: ${JSON.stringify(bad)} | optimizer models: ${(c.optimizers || []).map((o) => o.model).join(',').slice(0, 200)}`);
  } catch (e) { out.push(`${label}: THREW ${String(e && e.message || e).slice(0, 300)} @ ${String(e && e.stack || '').split('\n')[1] || ''}`.slice(0, 520)); }
}
console.log(out.join('\n'));
if (process.env.GITHUB_ACTIONS) console.log('::notice title=REAL workbook through the parsers::' + out.join('\n').replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A'));
