# TEMPORARY diagnostic (branch only, removed right after use). Shape of the workbook only - no cell values.
import zipfile, re, sys, os, json
z = zipfile.ZipFile(sys.argv[1]); out = []
infos = z.infolist()
out.append("zip entries=%d uncompressed=%d methods=%s flags=%s" % (len(infos), sum(i.file_size for i in infos), sorted(set(i.compress_type for i in infos)), sorted(set(i.flag_bits for i in infos))))
wb = z.read('xl/workbook.xml').decode('utf8'); rels = z.read('xl/_rels/workbook.xml.rels').decode('utf8')
target = {}
for tag in re.findall(r'<Relationship\b([^>]*)/?>', rels):
    i = re.search(r'\bId="([^"]+)"', tag); t = re.search(r'\bTarget="([^"]+)"', tag)
    if i and t: target[i.group(1)] = t.group(1)
sheets = re.findall(r'<sheet\b([^>]*)/?>', wb)
out.append("workbook.xml: %d sheets; prefixed root=%s; single-quoted attrs=%s" % (len(sheets), bool(re.search(r'<[a-z0-9]+:workbook', wb)), bool(re.search(r"name='", wb))))
R_ROW = re.compile(r'<row\b([^>]*)>'); R_RNUM = re.compile(r'\br="(\d+)"'); R_CELL = re.compile(r'<c\b([^>]*?)/?>'); R_T = re.compile(r'\bt="([^"]*)"'); R_HASR = re.compile(r'\br="')
R_PREF = re.compile(r'<[a-z0-9]+:(row|c|sheetData)\b'); R_TABT = re.compile(r'Target="([^"]*tables/[^"]+)"'); R_TABLE = re.compile(r'<table\b([^>]+)>')
def attr(tag, k):
    m = re.search(r'\b' + k + r'="([^"]*)"', tag); return m.group(1) if m else None
for suffix in ('MODULE_DB', 'INVERTER_DB', 'CABLE_DB'):
    hits = []
    for a in sheets:
        name = attr(a, 'name'); rid = attr(a, 'r:id'); state = attr(a, 'state') or 'visible'
        if name and name.strip().endswith(suffix): hits.append((name, rid, state))
    if not hits:
        out.append(suffix + ": NO SHEET NAME ENDS WITH IT"); continue
    for name, rid, state in hits:
        p = target.get(rid, '?').lstrip('/')
        if not p.startswith('xl/'): p = 'xl/' + p
        line = "%s: sheet %s (%s) -> %s" % (suffix, json.dumps(name), state, p)
        if p not in z.namelist():
            out.append(line + " MISSING IN ZIP"); continue
        x = z.read(p); s = x.decode('utf8', 'replace')
        rows = R_ROW.findall(s); rnums = [int(m.group(1)) for m in (R_RNUM.search(a) for a in rows) if m]
        cells = R_CELL.findall(s); types = sorted(set(m.group(1) for m in (R_T.search(a) for a in cells) if m))
        line += " | %d B, rows=%d (r %s..%s, without r=%d), cells=%d (without r=%d), t=%s, prefixed=%s, protection=%s" % (
            len(x), len(rows), min(rnums) if rnums else '-', max(rnums) if rnums else '-', len(rows) - len(rnums), len(cells),
            sum(1 for a in cells if not R_HASR.search(a)), types, bool(R_PREF.search(s)), '<sheetProtection' in s)
        folder, base = p.rsplit('/', 1); rp = folder + '/_rels/' + base + '.rels'; tabs = []
        if rp in z.namelist():
            for m in R_TABT.finditer(z.read(rp).decode('utf8')):
                tp = m.group(1).replace('../', 'xl/').lstrip('/')
                if not tp.startswith('xl/'): tp = 'xl/' + tp
                tag = R_TABLE.search(z.read(tp).decode('utf8')).group(1)
                tabs.append("%s/%s ref=%s headerRowCount=%s totalsRowCount=%s" % (attr(tag, 'name'), attr(tag, 'displayName'), attr(tag, 'ref'), attr(tag, 'headerRowCount'), attr(tag, 'totalsRowCount')))
        out.append(line + " | tables: " + (str(tabs) if tabs else 'none linked'))
ss = z.read('xl/sharedStrings.xml'); st = ss.decode('utf8', 'replace'); uc = re.search(r'uniqueCount="(\d+)"', st)
out.append("sharedStrings: %d B, <si>=%d, empty <si/>=%d, declared uniqueCount=%s, prefixed=%s" % (len(ss), len(re.findall(r'<si[ >]', st)), len(re.findall(r'<si\s*/>', st)), uc.group(1) if uc else '?', bool(re.search(r'<[a-z0-9]+:si\b', st))))
text = '\n'.join(out); print(text)
if os.environ.get('GITHUB_ACTIONS'): print('::notice title=REAL workbook shape (no cell values)::' + text.replace('%', '%25').replace('\r', '%0D').replace('\n', '%0A'))
