'use strict';
// Planilha (XLSX) gravada em fluxo, para arquivos da validação que podem ser grandes (DIVERGE da Folha): as linhas vêm de um
// arquivo temporário (uma linha JSON = um array de células) e vão direto para o disco, sem montar a planilha na memória.
// Tudo como texto (código com zero à esquerda, data como veio). Aba cheia (limite do Excel) continua em "Nome (2)", "Nome (3)"…
const fs = require('fs');
const readline = require('readline');
const ExcelJS = require('exceljs');

const MAX_DATA_ROWS = 1048575; // linhas por aba no Excel (1.048.576) menos o cabeçalho
const MAX_CELL = 32767; // caracteres por célula no Excel
// caracteres de controle quebram o XML da planilha (o Excel recusa abrir): saem do texto
const clean = (v) => (v === null || v === undefined ? null : String(v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').slice(0, MAX_CELL));

// sheets: [{ name, head: [..], rowsFile, widths?: [..] }] — rowsFile ausente ou vazio = aba só com o cabeçalho
async function writeSheets(file, sheets, { maxRows = MAX_DATA_ROWS } = {}) {
  const wb = new ExcelJS.stream.xlsx.WorkbookWriter({ filename: file, useStyles: true, useSharedStrings: false });
  const counts = [];
  for (const s of sheets) {
    let part = 0; let ws = null; let n = 0; let total = 0;
    const open = () => {
      part++;
      ws = wb.addWorksheet(part === 1 ? s.name : `${s.name} (${part})`.slice(0, 31), { views: [{ state: 'frozen', ySplit: 1 }] });
      if (s.widths) ws.columns = s.head.map((h, i) => ({ width: s.widths[i] || 14 }));
      ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: Math.max(1, s.head.length) } };
      const hr = ws.addRow(s.head.map(clean)); hr.font = { bold: true }; hr.commit();
      n = 0;
    };
    open();
    if (s.rowsFile && fs.existsSync(s.rowsFile)) {
      const rl = readline.createInterface({ input: fs.createReadStream(s.rowsFile, 'utf8'), crlfDelay: Infinity });
      for await (const line of rl) {
        if (!line) continue;
        if (n >= maxRows) { ws.commit(); open(); }
        ws.addRow(JSON.parse(line).map(clean)).commit(); n++; total++;
      }
    }
    ws.commit();
    counts.push({ name: s.name, rows: total, sheets: part });
  }
  await wb.commit();
  return counts;
}

module.exports = { writeSheets, MAX_DATA_ROWS, MAX_CELL };
