// Teste local da validação da FOLHA no SQL Server LOCAL (nunca produção, nunca o RM): cria o banco descartável GP_LV_FOLHA_TESTE,
// grava a cópia de cada tabela do RM como a ferramenta grava (tudo NVARCHAR, gravação em massa, valores como a API devolve: data
// ISO com fuso, número com ponto) e cria as ZMIGRA_* no layout do TXT (+ CODCOLIGADA, tudo texto: data ddmmaaaa, número com vírgula).
// Por tabela, na coligada 1: linha 1 igual ao RM (sobe), linha 2 com a chave no RM e um valor diferente (DIVERGE), linha 3 fora do
// RM (FALTA); na coligada 3: linha 4 (o RM não tem a coligada 3). Confere contagens, quebra por coligada, CSV, TXT complementar
// e "RM sem linhas". Apaga o banco no fim.
// Uso: node scripts/e2e-lv-folha-local.js
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('node:assert/strict');
const core = require('../src/db-core');
const C = require('../src/tools/load-validator/catalog');
const SQLM = require('../src/tools/load-validator/sql');
const F = require('../src/tools/load-validator/folha');

const DB = 'GP_LV_FOLHA_TESTE';
const master = { server: 'localhost', auth: 'windows', database: 'master' };
const conn = { server: 'localhost', auth: 'windows', database: DB };
const run = (c, sql) => core.withPool(c, '', (h) => new h.sql.Request(h.pool).batch(sql));
const q = (s) => `[${s.replace(/]/g, ']]')}]`;
const lit = (v) => (v === null ? 'NULL' : `N'${String(v).replace(/'/g, "''")}'`);

// Valor da linha r (1..4) para o campo, no RM e na carga. bump: o valor da carga difere do RM (linha DIVERGE).
function values(f, r, coligada, bump = false) {
  if (f.rm === 'CODCOLIGADA') return { rm: String(coligada), z: String(coligada) };
  if (f.rm === 'CHAPA') return { rm: `0000${r}`, z: `0000${r}` };
  const d = (x) => String(x).padStart(2, '0');
  switch (f.kind) {
    case 'int': return { rm: String(r), z: String(bump ? r + 1 : r) };
    case 'num': return { rm: `${r}0.5`, z: `${bump ? r + 1 : r}0,5` };
    case 'date': { // hora no RM ≠ hora na carga: compara só o dia
      const day = d(bump ? r + 10 : r);
      return { rm: `2024-03-${d(r)}T14:37:12-03:00`, z: /hh:mm|^DATAMUDANCA$/i.test(f.src) ? `${day}032024 00:00:00` : `${day}032024` };
    }
    default: return { rm: `T${r}`, z: bump ? `X${r}` : `T${r}` };
  }
}

(async () => {
  await run(master, `IF DB_ID('${DB}') IS NOT NULL BEGIN ALTER DATABASE [${DB}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${DB}] END; CREATE DATABASE [${DB}]`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-lvf-'));
  try {
    const sys = C.systemOf('folha');
    const ctx = { progress: () => {}, isCancelled: () => false };
    for (const t of sys.tables) {
      const fields = t.folha.fields;
      const diff = fields.find((f) => !f.key && f.mode !== 'ignorar');
      assert.ok(diff, `${t.table}: sem campo de valor comparado`);
      // RM: linhas 1 e 2 da coligada 1
      const file = path.join(tmp, `${t.table}.json`);
      // + EXTRAOBS: coluna fora do modelo (campo a mais nas regras); na carga "Obs extra", diferente só na linha 1
      fs.writeFileSync(file, JSON.stringify({ columns: [...fields.map((f) => f.rm), 'EXTRAOBS'], rows: [1, 2].map((r) => [...fields.map((f) => values(f, r, 1).rm), `E${r}`]) }));
      const rep = await SQLM.replace(core, conn, '', { table: t.table, rowsFile: file, allowed: [t.table] }, ctx);
      assert.equal(rep.mode, 'bulk', t.table);
      // carga: layout do TXT + CODCOLIGADA (já é o 1º campo do modelo)
      const zRows = [[1, 1, false], [2, 1, true], [3, 1, false], [4, 3, false]]
        .map(([r, col, bump]) => [...fields.map((f) => values(f, r, col, bump && f === diff).z), r === 1 ? 'Z1' : `E${r}`]);
      await run(conn, `CREATE TABLE dbo.${q(t.folha.source)} (${fields.map((f) => `${q(f.src)} NVARCHAR(200) NULL`).join(', ')}, [Obs extra] NVARCHAR(200) NULL);
        INSERT dbo.${q(t.folha.source)} VALUES ${zRows.map((row) => `(${row.map(lit).join(', ')})`).join(', ')}`);
    }
    const items = (dir, extra = {}, rules = { tables: {} }) => sys.tables.map((t) => ({ label: t.table, source: t.folha.source, folha: t.folha, rules, dir, ...extra }));
    const val = async (name, opts, extra, rules) => {
      const dir = path.join(tmp, name); fs.mkdirSync(dir);
      const out = await SQLM.validate(core, conn, '', { items: items(dir, extra, rules), ...opts }, { progress: () => {} });
      for (const v of out) assert.equal(v.error, undefined, `${v.label}: ${v.error}`);
      return out;
    };

    // só a coligada 1: 1 FALTA (TXT de 1 linha) + 1 DIVERGE (CSV com o campo divergente)
    for (const v of await val('c1', { coligadas: [1] })) {
      assert.deepEqual([v.carga, v.falta, v.diverge, v.scoped], [3, 1, 1, true], v.label);
      assert.deepEqual(v.byColigada, [{ coligada: 1, carga: 3, missing: 2, falta: 1, diverge: 1 }], v.label);
      assert.equal(v.files.txt.length, 1, v.label);
      const txt = fs.readFileSync(v.files.txt[0].file, 'utf8');
      assert.equal(txt.split('\r\n').length, 2, `${v.label}: uma linha no TXT, CRLF`);
      assert.ok(txt.startsWith('00003;'), `${v.label}: TXT sem CODCOLIGADA, começa pela CHAPA`);
      assert.match(path.basename(v.files.txt[0].file), /_COL_1\.txt$/, v.label);
      const div = fs.readFileSync(v.files.diverge, 'utf8');
      assert.match(div, /CAMPOS DIVERGENTES/, v.label);
      assert.equal(div.trim().split('\r\n').length, 2, `${v.label}: cabeçalho + 1 linha`);
    }
    // coligadas 1 e 3: a 3 não está no RM (100% FALTA), um TXT por coligada
    for (const v of await val('c13', { coligadas: [1, 3] })) {
      assert.deepEqual([v.carga, v.falta, v.diverge], [4, 2, 1], v.label);
      assert.deepEqual(v.byColigada.map((b) => [b.coligada, b.carga, b.falta, b.diverge]), [[1, 3, 1, 1], [3, 1, 1, 0]], v.label);
      assert.deepEqual(v.files.txt.map((x) => [x.coligada, x.rows]), [[1, 1], [3, 1]], v.label);
    }
    // RM sem linhas na coligada 3: toda a carga dela é FALTA, sem comparar com a cópia da base
    for (const v of await val('vazio', { coligadas: [3] }, { rmEmpty: true })) assert.deepEqual([v.carga, v.falta, v.diverge, v.rmEmpty], [1, 1, 0, true], v.label);
    // campo a mais nas regras (EXTRAOBS × "Obs extra", texto): a linha 1 passa a divergir também; a FALTA não muda
    const extraRules = F.cleanRules({ tables: Object.fromEntries(sys.tables.map((t) => [t.table, { extra: [{ rm: 'EXTRAOBS', src: 'Obs extra', kind: 'text' }] }])) }, sys.tables);
    for (const v of await val('extra', { coligadas: [1] }, {}, extraRules)) {
      assert.deepEqual([v.carga, v.falta, v.diverge], [3, 1, 2], v.label);
      const div = fs.readFileSync(v.files.diverge, 'utf8').trim().split('\r\n');
      assert.equal(div.filter((l) => /;EXTRAOBS;/.test(l)).length, 1, `${v.label}: só a linha 1 diverge no campo a mais\n${div.join('\n')}`);
    }
    console.log(`e2e Validação de Carga (Folha): OK — ${sys.tables.length} tabelas: FALTA × DIVERGE, TXT por coligada, RM vazio e campo a mais`);
  } finally {
    await run(master, `ALTER DATABASE [${DB}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${DB}]`).catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
