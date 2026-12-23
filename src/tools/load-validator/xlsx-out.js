'use strict';
// Planilha (XLSX) gravada em fluxo, para arquivos da validação que podem ser grandes (DIVERGE da Folha): as linhas vêm de um
// arquivo temporário (uma linha JSON = um array de células) ou de uma lista pequena, e vão direto para o disco, sem montar a
// planilha na memória. Texto fica texto (código com zero à esquerda, data como veio); número só quando a célula já é número.
// Aba cheia (limite do Excel) continua em "Nome (2)", "Nome (3)"… Visual no tema TOTVS (azul-marinho #002233, azul #00DBFF).
const fs = require('fs');
const readline = require('readline');
const ExcelJS = require('exceljs');

const MAX_DATA_ROWS = 1048575; // linhas por aba no Excel (1.048.576) menos o cabeçalho
const MAX_CELL = 32767; // caracteres por célula no Excel
const FONT = 'Segoe UI';
const NAVY = 'FF002233'; const CYAN = 'FF00DBFF'; const ICE = 'FFF2F5F8'; const MUTED = 'FF5B6B7C'; const LINE = 'FFDCE3EA';
// caracteres de controle quebram o XML da planilha (o Excel recusa abrir): saem do texto
const clean = (v) => (v === null || v === undefined ? null : typeof v === 'number' ? v : String(v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').slice(0, MAX_CELL));

/* sheets: [{ name, head: [..], rowsFile? | rows?: [[..]], widths?: [..], title?, info?: [..], zebra?, plain?, tabColor?, numFmt? }]
   - title/info: linhas de título e explicação acima do cabeçalho (só na primeira parte da aba)
   - plain: sem fonte/zebra nas linhas de dados (aba muito larga: estilo por célula pesaria) — o cabeçalho é sempre no tema */
async function writeSheets(file, sheets, { maxRows = MAX_DATA_ROWS } = {}) {
  const wb = new ExcelJS.stream.xlsx.WorkbookWriter({ filename: file, useStyles: true, useSharedStrings: false });
  wb.creator = 'Gerenciador de Projetos — Validação de Carga';
  const counts = [];
  for (const s of sheets) {
    let part = 0; let ws = null; let n = 0; let total = 0;
    const cols = Math.max(1, s.head.length);
    const open = () => {
      part++;
      const top = part === 1 ? (s.title ? 1 : 0) + (s.info ? s.info.length : 0) + (s.title || s.info ? 1 : 0) : 0;
      ws = wb.addWorksheet(part === 1 ? s.name : `${s.name} (${part})`.slice(0, 31), { views: [{ state: 'frozen', ySplit: top + 1, showGridLines: !!s.plain }], properties: { tabColor: { argb: s.tabColor || NAVY } } });
      ws.columns = s.head.map((h, i) => ({ width: (s.widths && s.widths[i]) || 14 }));
      if (top) {
        if (s.title) { const r = ws.addRow([s.title]); r.font = { name: FONT, size: 15, bold: true, color: { argb: NAVY } }; r.height = 26; r.commit(); }
        for (const t of s.info || []) { const r = ws.addRow([clean(t)]); r.font = { name: FONT, size: 10, color: { argb: MUTED } }; r.commit(); }
        ws.addRow([]).commit();
      }
      ws.autoFilter = { from: { row: top + 1, column: 1 }, to: { row: top + 1, column: cols } };
      const hr = ws.addRow(s.head.map(clean));
      hr.height = 22;
      hr.eachCell({ includeEmpty: true }, (c) => {
        c.font = { name: FONT, size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
        c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } };
        c.alignment = { vertical: 'middle' };
        c.border = { bottom: { style: 'medium', color: { argb: CYAN } } };
      });
      hr.commit();
      n = 0;
    };
    const add = (cells) => {
      if (n >= maxRows) { ws.commit(); open(); }
      const r = ws.addRow(cells.map(clean));
      if (!s.plain) {
        const zebra = s.zebra && n % 2 === 1;
        for (let i = 1; i <= cols; i++) {
          const c = r.getCell(i);
          c.font = { name: FONT, size: 10, color: { argb: NAVY } };
          c.border = { bottom: { style: 'thin', color: { argb: LINE } } };
          c.alignment = { vertical: 'top', wrapText: !!(s.wrap && s.wrap.includes(i - 1)) };
          if (zebra) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ICE } };
          if (s.bold && s.bold.includes(i - 1)) c.font = { ...c.font, bold: true };
          if (typeof c.value === 'number') c.numFmt = '#,##0';
        }
      }
      r.commit(); n++; total++;
    };
    open();
    if (s.rows) for (const cells of s.rows) add(cells);
    if (s.rowsFile && fs.existsSync(s.rowsFile)) {
      const rl = readline.createInterface({ input: fs.createReadStream(s.rowsFile, 'utf8'), crlfDelay: Infinity });
      for await (const line of rl) if (line) add(JSON.parse(line));
    }
    ws.commit();
    counts.push({ name: s.name, rows: total, sheets: part });
  }
  await wb.commit();
  return counts;
}

module.exports = { writeSheets, MAX_DATA_ROWS, MAX_CELL };
