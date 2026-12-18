/* ════════════════════════════════════════════════════════════
   gamlaprov-print.js — utskrift av Gamla prov (Word och PDF)
   ────────────────────────────────────────────────────────────
   Gemensam kod för alla Gamla prov-sidor. Läggs in med
     <div id="gp-print"></div>                 (överst på sidan)
     <script src="gamlaprov-print.js"></script>
     GamlaProvPrint.init({ mount: '#gp-print', source: SOURCE_FILE, lawFile: LAW_FILE });
   lawFile är valfri (bara juridiksidor med [kurs]_lagtext.md).

   Allt byggs från källfilen [kurs]_[omrade]_gamlaprov.md:
     # [Kurs] – [Område]: Gamla prov     → kurs och område i sidhuvud och filnamn
     ## Prov A, ### Uppgift 1 (E/C) – 4 p → prov, nummer, nivå och poäng
     **Svar E/C/A:**, **Skillnad C/A:**, **Bedömning:** → facit (==nytt== blir fet + understruket)
     **Lagtext:** Brottsbalken, …          → lagar till bilagan (visas aldrig som rad)
   Källrader (<!-- … -->) kommer aldrig med.

   Word: samma lösning som begreppssidorna (begrepp-export.js) – docx.js
   (samma version) laddas från unpkg först när någon klickar, och filen
   laddas ner direkt. PDF: en ren utskriftsvy i ny flik med @media print,
   som öppnar webbläsarens utskriftsdialog (Spara som PDF).

   Rör aldrig elevens sparade svar (localStorage) – läser bara filerna.
   ════════════════════════════════════════════════════════════ */
(function () {
  var DOCX_URL = 'https://unpkg.com/docx@9.16.0/dist/index.iife.js';
  var FONT = 'Calibri';
  var LINES_PER_POINT = 3;            // 2 p = 6, 4 p = 12, 6 p = 18 skrivlinjer
  var loading = null;

  // ─── docx.js (samma laddning som begrepp-export.js) ───────────
  function loadDocx() {
    if (window.docx) return Promise.resolve(window.docx);
    if (loading) return loading;
    loading = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = DOCX_URL;
      s.onload = function () { window.docx ? resolve(window.docx) : reject(new Error('docx saknas')); };
      s.onerror = function () { loading = null; reject(new Error('Kunde inte ladda docx.js')); };
      document.head.appendChild(s);
    });
    return loading;
  }
  function download(blob, name) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.addEventListener('click', function (e) { e.stopPropagation(); });   // stänger inte menyn
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }

  // ─── Tolka källfilen ──────────────────────────────────────────
  var FIELDS = { 'Svar E': 'E', 'Svar C': 'C', 'Svar A': 'A', 'Skillnad C': 'diffC', 'Skillnad A': 'diffA', 'Bedömning': 'assess', 'Lagtext': 'laws' };

  function parseSource(md) {
    var text = md.replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?-->/g, '');
    var out = { course: '', area: '', provs: [] };
    var prov = null, task = null, field = null;
    text.split('\n').forEach(function (line) {
      var m;
      if ((m = line.match(/^#\s+(.+?)\s*$/))) {
        var title = m[1].replace(/:\s*Gamla prov\s*$/i, '');
        var parts = title.split(/\s+[–-]\s+/);
        out.course = parts[0].trim();
        out.area = parts.slice(1).join(' – ').trim();
        return;
      }
      if ((m = line.match(/^##\s+Prov\s+(\S+)\s*$/))) {
        prov = { letter: m[1], tasks: [] }; out.provs.push(prov); task = null; field = null; return;
      }
      if ((m = line.match(/^###\s+Uppgift\s+(\d+)\s*\(([^)]*)\)\s*[–-]\s*(\d+)\s*p/))) {
        if (!prov) return;
        task = { num: +m[1], levels: m[2].split('/').map(function (s) { return s.trim(); }).filter(Boolean), points: +m[3], q: [], f: {} };
        prov.tasks.push(task); field = 'q'; return;
      }
      if (/^#/.test(line)) { field = null; return; }
      if (!task) return;
      if ((m = line.match(/^\*\*([^*:]+):\*\*\s*(.*)$/)) && FIELDS[m[1].trim()]) {
        field = FIELDS[m[1].trim()];
        task.f[field] = m[2] ? [m[2]] : [];
        return;
      }
      if (field === 'q') task.q.push(line);
      else if (field) task.f[field].push(line);
    });
    out.provs = out.provs.filter(function (p) { return p.tasks.length; });
    out.provs.forEach(function (p) {
      p.tasks.forEach(function (t) {
        t.laws = (t.f.laws || []).join(' ').split(/[,;]/).map(function (s) { return s.trim(); }).filter(Boolean);
      });
    });
    return out;
  }

  // Rader → block: { type: 'p', lines: [...] } eller { type: 'ul', items: [...] }
  function toBlocks(lines) {
    var res = [], para = [], list = [];
    function flushP() { if (para.length) { res.push({ type: 'p', lines: para }); para = []; } }
    function flushL() { if (list.length) { res.push({ type: 'ul', items: list }); list = []; } }
    (lines || []).forEach(function (raw) {
      var l = raw.trim();
      if (!l) { flushP(); flushL(); return; }
      if (/^[-*] /.test(l)) { flushP(); list.push(l.slice(2)); return; }
      flushL(); para.push(l);
    });
    flushP(); flushL();
    return res;
  }
  // Text → bitar { text, bold, mark }. ==nytt== = mark, **fet** = bold.
  function runs(s, keepMarks) {
    var out = [];
    String(s).split(/(==[\s\S]+?==|\*\*[^*]+?\*\*)/).forEach(function (part) {
      if (!part) return;
      if (/^==[\s\S]+==$/.test(part)) {
        runs(part.slice(2, -2), keepMarks).forEach(function (r) { r.mark = !!keepMarks; out.push(r); });
      } else if (/^\*\*[^*]+\*\*$/.test(part)) {
        out.push({ text: part.slice(2, -2), bold: true });
      } else {
        out.push({ text: part.replace(/==/g, '') });
      }
    });
    return out;
  }

  // ─── Lagtextfilen ─────────────────────────────────────────────
  function parseLaws(md) {
    var text = md.replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?-->/g, '');
    var laws = [], law = null, chap = null, para = null, buf = [];
    function flush() { if (para && buf.length) para.paras.push(buf.join(' ')); buf = []; }
    function ensureChap() { if (!chap) { chap = { title: '', items: [] }; law.chapters.push(chap); } }
    text.split('\n').forEach(function (raw) {
      var line = raw.trim(), m;
      if ((m = line.match(/^##\s+(.+)$/)) && !/^###/.test(line)) {
        flush(); para = null; chap = null;
        law = { name: m[1], chapters: [] }; laws.push(law); return;
      }
      if (!law) return;
      if ((m = line.match(/^###\s+(.+)$/)) && !/^####/.test(line)) {
        flush(); para = null; chap = { title: m[1], items: [] }; law.chapters.push(chap); return;
      }
      if ((m = line.match(/^####\s+(.+)$/))) {
        flush(); para = null; ensureChap(); chap.items.push({ type: 'sub', text: m[1] }); return;
      }
      if ((m = line.match(/^\*\*(.+§)\*\*$/))) {
        flush(); ensureChap(); para = { type: 'para', label: m[1], paras: [] }; chap.items.push(para); return;
      }
      if (!line) { flush(); return; }
      if (para) buf.push(line);
    });
    flush();
    return laws;
  }
  function lawBase(name) { return name.replace(/\s*\(.*\)\s*$/, '').trim().toLowerCase(); }
  // Lagarna som de valda uppgifterna anger, i lagtextfilens ordning.
  function lawsFor(provs, laws) {
    var wanted = {};
    provs.forEach(function (p) { p.tasks.forEach(function (t) { t.laws.forEach(function (n) { wanted[n.toLowerCase()] = true; }); }); });
    return laws.filter(function (l) {
      var b = lawBase(l.name);
      return Object.keys(wanted).some(function (w) { return b === w || b.indexOf(w) === 0; });
    });
  }

  // ─── Filnamn ──────────────────────────────────────────────────
  // Bara a–z i filnamnet (Rätten → Ratten): å, ä och ö tappas av vissa webbläsare vid nedladdning.
  function slug(s) {
    return String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^0-9A-Za-z]+/g, '_').replace(/^_+|_+$/g, '');
  }
  function capFirst(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }
  function fileName(src, opts) {
    var which = opts.prov === 'ALL' ? 'Alla_prov' : 'Prov_' + opts.prov;
    return [slug(capFirst(src.course)), slug(capFirst(src.area)), which, opts.facit ? 'facit' : 'elev'].filter(Boolean).join('_') + '.docx';
  }
  function selectedProvs(src, opts) {
    return opts.prov === 'ALL' ? src.provs : src.provs.filter(function (p) { return p.letter === opts.prov; });
  }
  function lvlText(t) { return 'Nivå ' + t.levels.join('/'); }
  function headText(t) { return 'Uppgift ' + t.num + '   ·   ' + lvlText(t) + '   ·   ' + t.points + ' p'; }

  // ═══ PDF: ren utskriftsvy ═══════════════════════════════════
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function runsHtml(s, keepMarks) {
    return runs(s, keepMarks).map(function (r) {
      var h = esc(r.text);
      if (r.bold) h = '<strong>' + h + '</strong>';
      if (r.mark) h = '<strong class="new">' + h + '</strong>';
      return h;
    }).join('');
  }
  function blocksHtml(lines, keepMarks) {
    return toBlocks(lines).map(function (b) {
      if (b.type === 'ul') return '<ul>' + b.items.map(function (i) { return '<li>' + runsHtml(i, keepMarks) + '</li>'; }).join('') + '</ul>';
      return '<p>' + b.lines.map(function (l) { return runsHtml(l, keepMarks); }).join('<br>') + '</p>';
    }).join('');
  }
  var PRINT_CSS = [
    '@page { size: A4; margin: 2.5cm 2.5cm 2.2cm; @bottom-center { content: "Sida " counter(page) " av " counter(pages); font: 9pt Calibri, Carlito, Arial, sans-serif; color: #444; } }',
    '* { box-sizing: border-box; }',
    'html, body { background: #fff; color: #000; }',
    'body { font-family: Calibri, Carlito, "Segoe UI", Arial, sans-serif; font-size: 12pt; line-height: 1.4; margin: 0; }',
    '.sheet { max-width: 16cm; margin: 0 auto; padding: 1cm 0 2cm; }',
    '.hint { font-size: 11pt; background: #f1f5f9; border-bottom: 1px solid #cbd5e1; padding: 10px 16px; text-align: center; }',
    '.prov + .prov, .bilaga { break-before: page; page-break-before: always; }',
    '.ph { border-bottom: 1.5pt solid #000; padding-bottom: 8pt; margin-bottom: 14pt; }',
    '.ph .course { font-size: 10pt; text-transform: uppercase; letter-spacing: .08em; margin: 0; }',
    '.ph .area { font-size: 12pt; margin: 2pt 0 6pt; }',
    '.ph h1 { font-size: 18pt; margin: 0; }',
    '.ph .facit-tag { font-size: 14pt; font-weight: 700; margin: 4pt 0 0; }',
    '.names { display: flex; gap: 14pt; margin-top: 14pt; }',
    '.names div { display: flex; align-items: flex-end; gap: 6pt; }',
    '.names .n { flex: 3; } .names .k { flex: 1.2; } .names .d { flex: 1.6; }',
    '.names span.l { flex: 1; border-bottom: 1px solid #000; height: 1.3em; }',
    '.task { break-inside: avoid; page-break-inside: avoid; margin: 0 0 18pt; }',
    '.th { font-weight: 700; margin: 0 0 6pt; }',
    '.task p { margin: 0 0 6pt; } .task ul { margin: 0 0 6pt; padding-left: 18pt; }',
    '.wl { height: 0.9cm; border-bottom: 1px solid #555; }',
    '.lbl { font-weight: 700; margin: 10pt 0 3pt; break-after: avoid; page-break-after: avoid; }',
    '.new { font-weight: 700; text-decoration: underline; }',
    '.ftask { margin: 0 0 20pt; padding-top: 6pt; border-top: 1px solid #999; }',
    '.ftask .q { margin-bottom: 4pt; }',
    '.bilaga h2 { font-size: 16pt; margin: 0 0 10pt; }',
    '.bilaga h3 { font-size: 14pt; margin: 16pt 0 6pt; break-after: avoid; page-break-after: avoid; }',
    '.bilaga h4 { font-size: 12pt; margin: 12pt 0 4pt; break-after: avoid; page-break-after: avoid; }',
    '.bilaga .sub { font-style: italic; margin: 10pt 0 2pt; break-after: avoid; page-break-after: avoid; }',
    '.bilaga .para { margin: 0 0 6pt; } .bilaga .para p { margin: 0 0 4pt; }',
    '.bilaga .num { font-weight: 700; display: block; break-after: avoid; page-break-after: avoid; }',
    '@media print { .hint { display: none !important; } .sheet { max-width: none; padding: 0; } * { -webkit-print-color-adjust: economy; print-color-adjust: economy; } }'
  ].join('\n');

  function provHeaderHtml(src, p, facit) {
    var h = '<div class="ph"><p class="course">' + esc(src.course) + '</p>';
    if (src.area) h += '<p class="area">' + esc(src.area) + '</p>';
    h += '<h1>Övningsprov – Prov ' + esc(p.letter) + '</h1>';
    if (facit) h += '<p class="facit-tag">Facit</p>';
    else h += '<div class="names"><div class="n">Namn:<span class="l"></span></div><div class="k">Klass:<span class="l"></span></div><div class="d">Datum:<span class="l"></span></div></div>';
    return h + '</div>';
  }
  function buildHtml(src, opts, laws) {
    var provs = selectedProvs(src, opts);
    var body = '';
    provs.forEach(function (p) {
      body += '<section class="prov">' + provHeaderHtml(src, p, opts.facit);
      p.tasks.forEach(function (t) {
        if (!opts.facit) {
          body += '<div class="task"><p class="th">' + esc(headText(t)) + '</p>' + blocksHtml(t.q, false);
          for (var i = 0; i < t.points * LINES_PER_POINT; i++) body += '<div class="wl"></div>';
          body += '</div>';
        } else {
          body += '<div class="ftask"><p class="th">' + esc(headText(t)) + '</p><div class="q">' + blocksHtml(t.q, false) + '</div>';
          ['E', 'C', 'A'].forEach(function (lv) {
            if (t.f[lv]) body += '<p class="lbl">Svar ' + lv + '</p>' + blocksHtml(t.f[lv], true);
          });
          if (t.f.diffC) body += '<p class="lbl">Skillnad C</p>' + blocksHtml(t.f.diffC, false);
          if (t.f.diffA) body += '<p class="lbl">Skillnad A</p>' + blocksHtml(t.f.diffA, false);
          if (t.f.assess) body += '<p class="lbl">Bedömning</p>' + blocksHtml(t.f.assess, false);
          body += '</div>';
        }
      });
      body += '</section>';
    });
    if (!opts.facit && opts.withLaws && laws && laws.length) {
      body += '<section class="bilaga"><h2>Bilaga: Lagtext</h2>';
      laws.forEach(function (l) {
        body += '<h3>' + esc(l.name) + '</h3>';
        l.chapters.forEach(function (c) {
          if (c.title) body += '<h4>' + esc(c.title) + '</h4>';
          c.items.forEach(function (it) {
            if (it.type === 'sub') body += '<p class="sub">' + esc(it.text) + '</p>';
            else body += '<div class="para"><span class="num">' + esc(it.label) + '</span>' + it.paras.map(function (x) { return '<p>' + esc(x) + '</p>'; }).join('') + '</div>';
          });
        });
      });
      body += '</section>';
    }
    var title = fileName(src, opts).replace(/\.docx$/, '');
    return '<!DOCTYPE html><html lang="sv"><head><meta charset="UTF-8"><title>' + esc(title) + '</title><style>' + PRINT_CSS + '</style></head><body>'
      + '<div class="hint">Utskriftsvyn öppnar webbläsarens utskrift. Välj <strong>Spara som PDF</strong> som skrivare för att få en PDF. Stäng fliken när du är klar.</div>'
      + '<div class="sheet">' + body + '</div>'
      + '<script>window.addEventListener("load",function(){setTimeout(function(){window.focus();window.print();},250);});<\/script>'
      + '</body></html>';
  }
  function openPrintView(src, opts, laws) {
    var w = window.open('', '_blank');
    if (!w) return false;
    w.document.open();
    w.document.write(buildHtml(src, opts, laws));
    w.document.close();
    return true;
  }

  // ═══ Word ═══════════════════════════════════════════════════
  var PT = function (n) { return n * 2; };   // docx-storlek i halva punkter
  function textRuns(d, s, keepMarks, extra) {
    return runs(s, keepMarks).map(function (r) {
      return new d.TextRun(Object.assign({
        text: r.text, font: FONT, size: PT(12),
        bold: !!(r.bold || r.mark),
        underline: r.mark ? { type: d.UnderlineType.SINGLE } : undefined
      }, extra || {}));
    });
  }
  // keep = håll ihop med nästa stycke (ingen uppgift delas mellan sidor om det går)
  function blockParas(d, lines, keepMarks, keep) {
    var out = [];
    toBlocks(lines).forEach(function (b) {
      if (b.type === 'ul') {
        b.items.forEach(function (it) {
          out.push(new d.Paragraph({ bullet: { level: 0 }, keepNext: keep, keepLines: true, spacing: { after: 60 }, children: textRuns(d, it, keepMarks) }));
        });
      } else {
        var kids = [];
        b.lines.forEach(function (l, i) {
          if (i) kids.push(new d.TextRun({ break: 1 }));
          kids = kids.concat(textRuns(d, l, keepMarks));
        });
        out.push(new d.Paragraph({ keepNext: keep, keepLines: true, spacing: { after: 120 }, children: kids }));
      }
    });
    return out;
  }
  function label(d, text, opts) {
    opts = opts || {};
    return new d.Paragraph({
      keepNext: true, keepLines: true,
      spacing: { before: opts.before != null ? opts.before : 200, after: 60 },
      children: [new d.TextRun({ text: text, bold: true, font: FONT, size: PT(opts.size || 12) })]
    });
  }
  function provHeaderDocx(d, src, p, facit, first) {
    var out = [];
    out.push(new d.Paragraph({ pageBreakBefore: !first, spacing: { after: 0 },
      children: [new d.TextRun({ text: src.course.toUpperCase(), font: FONT, size: PT(10), characterSpacing: 20 })] }));
    if (src.area) out.push(new d.Paragraph({ spacing: { after: 80 }, children: [new d.TextRun({ text: src.area, font: FONT, size: PT(12) })] }));
    out.push(new d.Paragraph({
      spacing: { after: facit ? 60 : 120 },
      border: facit ? undefined : { bottom: { style: d.BorderStyle.SINGLE, size: 12, color: '000000', space: 6 } },
      children: [new d.TextRun({ text: 'Övningsprov – Prov ' + p.letter, bold: true, font: FONT, size: PT(18) })]
    }));
    if (facit) {
      out.push(new d.Paragraph({
        spacing: { after: 240 },
        border: { bottom: { style: d.BorderStyle.SINGLE, size: 12, color: '000000', space: 6 } },
        children: [new d.TextRun({ text: 'Facit', bold: true, font: FONT, size: PT(14) })]
      }));
    } else {
      // Namn, Klass, Datum med skrivlinjer (tabbstopp med understrykning)
      out.push(new d.Paragraph({
        spacing: { before: 200, after: 360 },
        tabStops: [
          { type: d.TabStopType.LEFT, position: 4700, leader: 'underscore' },
          { type: d.TabStopType.LEFT, position: 6800, leader: 'underscore' },
          { type: d.TabStopType.RIGHT, position: 9070, leader: 'underscore' }
        ],
        children: [
          new d.TextRun({ text: 'Namn: ', font: FONT, size: PT(12) }),
          new d.TextRun({ text: '\t', font: FONT, size: PT(12) }),
          new d.TextRun({ text: '  Klass: ', font: FONT, size: PT(12) }),
          new d.TextRun({ text: '\t', font: FONT, size: PT(12) }),
          new d.TextRun({ text: '  Datum: ', font: FONT, size: PT(12) }),
          new d.TextRun({ text: '\t', font: FONT, size: PT(12) })
        ]
      }));
    }
    return out;
  }
  function writingLines(d, n) {
    var out = [];
    for (var i = 0; i < n; i++) {
      out.push(new d.Paragraph({
        keepNext: i < n - 1, keepLines: true,
        spacing: { before: 0, after: 0, line: 510, lineRule: d.LineRuleType.EXACT },
        tabStops: [{ type: d.TabStopType.RIGHT, position: 9070, leader: 'underscore' }],
        children: [new d.TextRun({ text: '\t', font: FONT, size: PT(12), color: '555555' })]
      }));
    }
    out.push(new d.Paragraph({ spacing: { after: 240 }, children: [] }));
    return out;
  }
  function lawsDocx(d, laws) {
    var out = [];
    out.push(new d.Paragraph({ pageBreakBefore: true, spacing: { after: 200 },
      children: [new d.TextRun({ text: 'Bilaga: Lagtext', bold: true, font: FONT, size: PT(16) })] }));
    laws.forEach(function (l) {
      out.push(label(d, l.name, { size: 14, before: 320 }));
      l.chapters.forEach(function (c) {
        if (c.title) out.push(label(d, c.title, { before: 240 }));
        c.items.forEach(function (it) {
          if (it.type === 'sub') {
            out.push(new d.Paragraph({ keepNext: true, spacing: { before: 160, after: 40 },
              children: [new d.TextRun({ text: it.text, italics: true, font: FONT, size: PT(12) })] }));
          } else {
            out.push(new d.Paragraph({ keepNext: true, spacing: { before: 120, after: 40 },
              children: [new d.TextRun({ text: it.label, bold: true, font: FONT, size: PT(12) })] }));
            it.paras.forEach(function (x, i) {
              out.push(new d.Paragraph({ keepLines: true, keepNext: i < it.paras.length - 1, spacing: { after: 80 },
                children: [new d.TextRun({ text: x, font: FONT, size: PT(12) })] }));
            });
          }
        });
      });
    });
    return out;
  }
  function buildDocx(d, src, opts, laws) {
    var provs = selectedProvs(src, opts);
    var kids = [];
    provs.forEach(function (p, pi) {
      kids = kids.concat(provHeaderDocx(d, src, p, opts.facit, pi === 0));
      p.tasks.forEach(function (t) {
        if (!opts.facit) {
          kids.push(label(d, headText(t), { before: 120 }));
          kids = kids.concat(blockParas(d, t.q, false, true));
          kids = kids.concat(writingLines(d, t.points * LINES_PER_POINT));
        } else {
          kids.push(new d.Paragraph({
            keepNext: true, keepLines: true, spacing: { before: 280, after: 80 },
            border: { top: { style: d.BorderStyle.SINGLE, size: 6, color: '999999', space: 6 } },
            children: [new d.TextRun({ text: headText(t), bold: true, font: FONT, size: PT(12) })]
          }));
          kids = kids.concat(blockParas(d, t.q, false, true));
          ['E', 'C', 'A'].forEach(function (lv) {
            if (t.f[lv]) { kids.push(label(d, 'Svar ' + lv)); kids = kids.concat(blockParas(d, t.f[lv], true, false)); }
          });
          if (t.f.diffC) { kids.push(label(d, 'Skillnad C')); kids = kids.concat(blockParas(d, t.f.diffC, false, false)); }
          if (t.f.diffA) { kids.push(label(d, 'Skillnad A')); kids = kids.concat(blockParas(d, t.f.diffA, false, false)); }
          if (t.f.assess) { kids.push(label(d, 'Bedömning')); kids = kids.concat(blockParas(d, t.f.assess, false, false)); }
        }
      });
    });
    if (!opts.facit && opts.withLaws && laws && laws.length) kids = kids.concat(lawsDocx(d, laws));

    var foot = src.course + (src.area ? ' · ' + src.area : '') + ' · ' + (opts.prov === 'ALL' ? 'Alla prov' : 'Prov ' + opts.prov) + (opts.facit ? ' · Facit' : '') + ' · Sida ';
    var small = { size: PT(9), color: '444444', font: FONT };
    return new d.Document({
      creator: 'johnshemsida.netlify.app',
      title: fileName(src, opts).replace(/\.docx$/, ''),
      styles: { default: { document: { run: { font: FONT, size: PT(12) } } } },
      sections: [{
        properties: { page: {
          size: { width: 11906, height: 16838 },
          margin: { top: 1418, bottom: 1418, left: 1418, right: 1418 }   // 2,5 cm
        } },
        footers: { default: new d.Footer({ children: [new d.Paragraph({
          alignment: d.AlignmentType.CENTER,
          children: [
            new d.TextRun(Object.assign({ text: foot }, small)),
            new d.TextRun(Object.assign({ children: [d.PageNumber.CURRENT] }, small)),
            new d.TextRun(Object.assign({ text: ' av ' }, small)),
            new d.TextRun(Object.assign({ children: [d.PageNumber.TOTAL_PAGES] }, small))
          ]
        })] }) },
        children: kids
      }]
    });
  }
  function exportDocx(src, opts, laws) {
    return loadDocx().then(function (d) {
      return d.Packer.toBlob(buildDocx(d, src, opts, laws));
    }).then(function (blob) { download(blob, fileName(src, opts)); });
  }

  // ═══ Knappen och menyn ══════════════════════════════════════
  var MENU_CSS = [
    '.gpp { position: relative; display: flex; justify-content: center; margin-top: 16px; }',
    '.gpp-btn { font-family: "Fredoka", system-ui, sans-serif; border: 2px solid var(--p, #334155); background: #fff; color: var(--p-dark, #1e293b); border-radius: 12px; padding: 7px 16px; font-size: .95rem; font-weight: 600; cursor: pointer; }',
    '.gpp-btn:hover, .gpp-btn[aria-expanded="true"] { background: var(--p-light, #f1f5f9); }',
    '.gpp-menu { position: absolute; top: calc(100% + 8px); left: 50%; transform: translateX(-50%); z-index: 40; width: 340px; max-width: calc(100vw - 24px); background: #fff; border: 2px solid var(--line, #e2e8f0); border-radius: 18px; box-shadow: 0 10px 30px rgba(15,23,42,.14); padding: 14px 16px; text-align: left; font-family: "Fredoka", system-ui, sans-serif; color: var(--ink, #1e293b); }',
    '.gpp-menu[hidden] { display: none; }',
    '.gpp-menu fieldset { border: none; margin: 0 0 12px; padding: 0; }',
    '.gpp-menu legend { font-size: .78rem; letter-spacing: .08em; text-transform: uppercase; color: var(--muted, #64748b); font-weight: 600; margin-bottom: 6px; padding: 0; }',
    '.gpp-opts { display: flex; flex-wrap: wrap; gap: 6px; }',
    '.gpp-opts label { position: relative; }',
    '.gpp-opts input { position: absolute; opacity: 0; pointer-events: none; }',
    '.gpp-opts span { display: inline-block; border: 2px solid var(--line, #e2e8f0); border-radius: 999px; padding: 4px 12px; font-size: .9rem; font-weight: 500; cursor: pointer; color: var(--muted, #64748b); }',
    '.gpp-opts input:checked + span { border-color: var(--p, #334155); background: var(--p, #334155); color: #fff; }',
    '.gpp-opts input:focus-visible + span { outline: 3px solid var(--p, #334155); outline-offset: 2px; }',
    '.gpp-check { display: flex; gap: 8px; align-items: center; font-size: .92rem; margin: 0 0 12px; cursor: pointer; }',
    '.gpp-check.off { opacity: .45; cursor: default; }',
    '.gpp-check input { width: 18px; height: 18px; accent-color: var(--p, #334155); }',
    '.gpp-go { display: block; width: 100%; min-height: 44px; border: none; border-radius: 14px; background: var(--p, #334155); color: #fff; font-family: inherit; font-size: 1rem; font-weight: 600; cursor: pointer; }',
    '.gpp-go:hover { background: var(--p-dark, #1e293b); }',
    '.gpp-go:disabled { opacity: .6; cursor: wait; }',
    '.gpp-msg { font-size: .85rem; color: var(--muted, #64748b); margin: 8px 0 0; min-height: 1.1em; }',
    '.gpp-msg.err { color: #b91c1c; }',
    '@media (max-width: 767px) { .gpp-menu { position: fixed; top: auto; bottom: 12px; left: 12px; right: 12px; transform: none; width: auto; max-width: none; } }',
    '@media print { .gpp { display: none !important; } }'
  ].join('\n');

  function init(cfg) {
    var mount = typeof cfg.mount === 'string' ? document.querySelector(cfg.mount) : cfg.mount;
    if (!mount) return;
    var src = null, laws = [], lawsFailed = false;
    var st = { prov: null, facit: false, fmt: 'docx', withLaws: false, busy: false, msg: '', err: false };

    var style = document.createElement('style');
    style.textContent = MENU_CSS;
    document.head.appendChild(style);

    mount.className = (mount.className ? mount.className + ' ' : '') + 'gpp';
    mount.innerHTML = '<button type="button" class="gpp-btn" aria-haspopup="true" aria-expanded="false" aria-controls="gpp-menu">🖨 Skriv ut</button>'
      + '<div class="gpp-menu" id="gpp-menu" role="dialog" aria-label="Skriv ut" hidden></div>';
    var btn = mount.querySelector('.gpp-btn');
    var menu = mount.querySelector('.gpp-menu');

    function hasLawTasks() {
      return !!(cfg.lawFile && src && src.provs.some(function (p) { return p.tasks.some(function (t) { return t.laws.length; }); }));
    }
    function opt(name, value, text, on) {
      return '<label><input type="radio" name="' + name + '" value="' + esc(value) + '"' + (on ? ' checked' : '') + '><span>' + esc(text) + '</span></label>';
    }
    function draw() {
      if (!src) { menu.innerHTML = '<p class="gpp-msg' + (st.err ? ' err' : '') + '">' + esc(st.msg || 'Laddar proven …') + '</p>'; return; }
      var h = '<fieldset><legend>Prov</legend><div class="gpp-opts">'
        + src.provs.map(function (p) { return opt('gpp-prov', p.letter, 'Prov ' + p.letter, st.prov === p.letter); }).join('')
        + opt('gpp-prov', 'ALL', 'Alla prov', st.prov === 'ALL') + '</div></fieldset>';
      h += '<fieldset><legend>Version</legend><div class="gpp-opts">'
        + opt('gpp-ver', 'elev', 'Elevversion', !st.facit) + opt('gpp-ver', 'facit', 'Facit', st.facit) + '</div></fieldset>';
      h += '<fieldset><legend>Format</legend><div class="gpp-opts">'
        + opt('gpp-fmt', 'docx', 'Word (.docx)', st.fmt === 'docx') + opt('gpp-fmt', 'pdf', 'PDF', st.fmt === 'pdf') + '</div></fieldset>';
      if (hasLawTasks()) {
        var off = st.facit;
        h += '<label class="gpp-check' + (off ? ' off' : '') + '"><input type="checkbox" name="gpp-laws"' + (st.withLaws && !off ? ' checked' : '') + (off ? ' disabled' : '') + '> Ta med lagtext som bilaga</label>';
      }
      h += '<button type="button" class="gpp-go"' + (st.busy ? ' disabled' : '') + '>' + (st.busy ? 'Skapar filen …' : st.fmt === 'docx' ? '⬇ Ladda ner Word' : '🖨 Öppna utskrift (PDF)') + '</button>';
      h += '<p class="gpp-msg' + (st.err ? ' err' : '') + '" role="status">' + esc(st.msg) + '</p>';
      menu.innerHTML = h;
    }
    function setOpen(on) {
      menu.hidden = !on;
      btn.setAttribute('aria-expanded', String(on));
      if (on) { st.msg = ''; st.err = false; draw(); }
    }
    btn.addEventListener('click', function () { setOpen(menu.hidden); });
    // isConnected: ett klick i menyn kan ha ritat om den, och då hör målet inte längre till sidan
    document.addEventListener('click', function (e) { if (!menu.hidden && e.target.isConnected && !mount.contains(e.target)) setOpen(false); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !menu.hidden) { setOpen(false); btn.focus(); } });
    menu.addEventListener('change', function (e) {
      var t = e.target;
      if (t.name === 'gpp-prov') st.prov = t.value;
      else if (t.name === 'gpp-ver') st.facit = t.value === 'facit';
      else if (t.name === 'gpp-fmt') st.fmt = t.value;
      else if (t.name === 'gpp-laws') st.withLaws = t.checked;
      st.msg = ''; st.err = false;
      draw();
    });
    menu.addEventListener('click', function (e) {
      if (!e.target.closest('.gpp-go') || st.busy || !src) return;
      var opts = { prov: st.prov, facit: st.facit, withLaws: st.withLaws && !st.facit && hasLawTasks() };
      var chosen = opts.withLaws ? lawsFor(selectedProvs(src, opts), laws) : [];
      if (opts.withLaws && lawsFailed) { st.msg = 'Lagtexten kunde inte laddas, så bilagan kommer inte med.'; st.err = true; }
      if (st.fmt === 'pdf') {
        // window.open direkt i klicket, annars stoppas fliken av popup-spärren
        if (!openPrintView(src, opts, chosen)) { st.msg = 'Webbläsaren stoppade den nya fliken. Tillåt popup-fönster för sidan och försök igen.'; st.err = true; }
        draw();
        return;
      }
      st.busy = true; if (!st.err) st.msg = ''; draw();
      exportDocx(src, opts, chosen).then(function () {
        st.busy = false; if (!st.err) st.msg = 'Klart – ' + fileName(src, opts) + ' är nedladdad.'; draw();
      }, function (err) {
        console.warn('[Gamla prov] Word-filen kunde inte skapas', err);
        st.busy = false; st.msg = 'Word-filen kunde inte skapas. Kontrollera internetanslutningen och försök igen.'; st.err = true; draw();
      });
    });

    fetch(cfg.source, { cache: 'no-cache' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
      .then(function (md) {
        var s = parseSource(md);
        if (!s.provs.length) throw new Error('inga prov');
        src = s; st.prov = s.provs[0].letter;
        if (!menu.hidden) draw();
      })
      .catch(function (err) {
        console.warn('[Gamla prov] utskriften kunde inte läsa ' + cfg.source, err);
        st.msg = 'Proven kunde inte laddas, så utskrift går inte just nu.'; st.err = true;
        if (!menu.hidden) draw();
      });
    if (cfg.lawFile) {
      fetch(cfg.lawFile, { cache: 'no-cache' })
        .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
        .then(function (md) { laws = parseLaws(md); })
        .catch(function (err) { console.warn('[Gamla prov] utskriften kunde inte läsa ' + cfg.lawFile, err); lawsFailed = true; });
    }
  }

  window.GamlaProvPrint = {
    init: init,
    // för test
    _parseSource: parseSource,
    _parseLaws: parseLaws,
    _lawsFor: lawsFor,
    _buildHtml: buildHtml,
    _buildDocx: buildDocx,
    _fileName: fileName
  };
})();
