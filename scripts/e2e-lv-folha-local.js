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

    // ---- escopo da migração ----
    // sem as colunas REC* na cópia do RM: avisa e compara como antes
    const scopeRules = F.cleanRules({ scope: [{ field: 'RECCREATEDBY', op: 'em', values: 'Migra.Um, migra.dois' }] }, sys.tables);
    for (const v of await val('escopo-sem-coluna', { coligadas: [1] }, {}, scopeRules)) {
      assert.deepEqual([v.falta, v.diverge, v.cliente], [1, 1, undefined], v.label);
      assert.ok(v.warnings.some((w) => /RECCREATEDBY.*extraia/.test(w)), v.label);
    }
    // RM com dono. Pessoas (CHAPA): 1 igual, criada pelo cliente (continua no RM) · 2 diverge, da migração · 3 falta e o cliente lançou
    // no mesmo mês · 4 falta e o cliente só lançou em OUTRO mês · 5 diverge, do cliente · 6 falta sem nada no RM · 7 diverge, sem usuário
    // gravado (conta como migração) · 8 duas linhas no RM com a mesma chave: da migração (pior) e do cliente (difere menos)
    const own = (v) => [v, v === 'rh.ana' ? 'rh.ana' : 'outro'];
    for (const t of sys.tables) {
      const fields = t.folha.fields; const diff = fields.find((f) => !f.key && f.mode !== 'ignorar');
      const keyDates = fields.filter((f) => f.key && f.kind === 'date'); const comp = fields.some((f) => f.rm === 'ANOCOMP'); const dated = comp || keyDates.length > 0;
      const mk = (chapa, { bump = false, month = 3, day = 5, p = 1, side }) => fields.map((f) => {
        if (f.rm === 'CODCOLIGADA') return '1';
        if (f.rm === 'CHAPA') return `0000${chapa}`;
        if (f.rm === 'ANOCOMP') return '2024';
        if (f.rm === 'MESCOMP') return String(month);
        const b = bump && f === diff;
        if (f.kind === 'date') { const d = String(b ? 28 : f.key ? day : 9).padStart(2, '0'); const m = String(f.key ? month : 3).padStart(2, '0'); return side === 'rm' ? `2024-${m}-${d}T14:37:12-03:00` : `${d}${m}2024${/hh:mm|^DATAMUDANCA$/i.test(f.src) ? ' 00:00:00' : ''}`; }
        if (f.kind === 'num') return side === 'rm' ? (b ? '99.5' : '10.5') : (b ? '99,5' : '10,5');
        if (f.kind === 'int') return String(f.key ? (f.rm === 'NROPERIODO' || !dated ? p : 1) : b ? 9 : 1);
        return f.key ? (dated && !keyDates.length ? 'K1' : `K${p}`) : b ? 'X' : 'T';
      });
      const rm = [[mk(1, { side: 'rm' }), 'rh.ana'], [mk(2, { side: 'rm', bump: true }), 'MIGRA.UM'], [mk(3, { side: 'rm', day: 20, p: 2 }), 'rh.ana'], [mk(4, { side: 'rm', month: 7 }), 'rh.ana'],
        [mk(5, { side: 'rm', bump: true }), 'rh.ana'], [mk(7, { side: 'rm', bump: true }), null], [mk(8, { side: 'rm', bump: true }), 'migra.dois'], [mk(8, { side: 'rm', bump: true }), 'rh.ana']];
      const file = path.join(tmp, `${t.table}-dono.json`);
      fs.writeFileSync(file, JSON.stringify({ columns: [...fields.map((f) => f.rm), 'RECCREATEDBY', 'RECMODIFIEDBY'], rows: rm.map(([r, u]) => [...r, ...own(u)]) }));
      await SQLM.replace(core, conn, '', { table: t.table, rowsFile: file, allowed: [t.table] }, ctx);
      const z = [1, 2, 3, 4, 5, 6, 7, 8].map((c) => [...mk(c, { side: 'z' }), 'x']);
      await run(conn, `DELETE dbo.${q(t.folha.source)}; INSERT dbo.${q(t.folha.source)} VALUES ${z.map((row) => `(${row.map(lit).join(', ')})`).join(', ')}`);
    }
    const chapas = (file) => fs.readFileSync(file, 'utf8').trim().split('\r\n').slice(1).map((l) => (l.match(/0000\d/) || [])[0]).sort().join(',');
    for (const v of await val('escopo', { coligadas: [1] }, {}, scopeRules)) {
      // sem data na chave (dependentes) não há "outro mês": a linha da pessoa 4 é a mesma nos dois lados e está no RM
      const t = sys.tables.find((x) => x.table === v.label).folha;
      const dated = t.fields.some((f) => f.key && (f.kind === 'date' || f.rm === 'ANOCOMP'));
      assert.deepEqual([v.carga, v.falta, v.diverge, v.cliente, v.clienteFalta, v.clienteDiverge, v.missing], dated ? [8, 2, 3, 2, 1, 1, 5] : [8, 1, 3, 2, 1, 1, 4], v.label);
      assert.deepEqual(v.byColigada, [{ coligada: 1, carga: 8, missing: v.missing, falta: v.falta, diverge: 3, cliente: v.cliente }], v.label);
      assert.equal(chapas(v.files.falta), dated ? '00004,00006' : '00006', v.label);
      assert.equal(chapas(v.files.diverge), '00002,00007,00008', v.label);
      assert.equal(chapas(v.files.cliente), '00003,00005', v.label);
      const txt = fs.readFileSync(v.files.txt[0].file, 'utf8');
      assert.ok(!/00003|00005/.test(txt), `${v.label}: linha do cliente não vai ao TXT`);
      const cl = fs.readFileSync(v.files.cliente, 'utf8').trim().split('\r\n'); const n = cl[0].split(';').length;
      assert.ok(cl.every((l) => l.split(';').length === n), `${v.label}: CSV do cliente com colunas alinhadas`);
      assert.match(cl[0], /RM RECCREATEDBY;RM RECMODIFIEDBY$/, v.label); assert.ok(cl.some((l) => /rh\.ana;rh\.ana$/.test(l)), v.label);
    }
    // mesma cópia, sem nova extração: outro usuário e "não é nenhum destes"
    const alt = async (name, scope) => (await val(name, { coligadas: [1] }, {}, F.cleanRules({ scope }, sys.tables))).find((v) => v.label === 'PFFINANC');
    assert.deepEqual([(await alt('nao', [{ field: 'RECCREATEDBY', op: 'nao', values: ['RH.ANA'] }])).cliente, (await alt('prefixo', [{ field: 'RECCREATEDBY', op: 'prefixo', values: ['migra.'] }])).cliente], [2, 2]);
    // sem escopo: os totais de sempre (a soma não muda, só a classificação)
    for (const v of await val('sem-escopo', { coligadas: [1] })) assert.deepEqual([v.falta, v.diverge, v.cliente], [v.label === 'PFDEPEND' ? 2 : 3, 4, undefined], v.label);
    // muitas faltas com linha larga: nenhuma pode se perder na leitura (o driver do Windows descarta linhas com a leitura pausada)
    const big = sys.tables.find((t) => t.table === 'PFUFERIASPER').folha; const chapa = q(big.fields.find((f) => f.rm === 'CHAPA').src);
    await run(conn, `ALTER TABLE dbo.${q(big.source)} ADD [Larga] NVARCHAR(4000) NULL`);
    await run(conn, `INSERT dbo.${q(big.source)} (${big.fields.map((f) => q(f.src)).join(', ')}, [Larga]) SELECT ${big.fields.map((f) => (f.rm === 'CHAPA' ? "CONCAT('9', RIGHT(CONCAT('0000', n.n), 5))" : `z.${q(f.src)}`)).join(', ')}, REPLICATE(N'x', 3000) FROM (SELECT TOP 1 * FROM dbo.${q(big.source)} WHERE ${chapa} = N'00006') z CROSS JOIN (SELECT TOP 5000 ROW_NUMBER() OVER (ORDER BY (SELECT 1)) AS n FROM sys.all_columns a CROSS JOIN sys.all_columns b) n`);
    const bg = (await val('volume', { coligadas: [1] })).find((v) => v.label === 'PFUFERIASPER');
    assert.equal(bg.falta, 5003, 'nenhuma linha perdida na leitura');
    assert.equal(fs.readFileSync(bg.files.falta, 'utf8').trim().split('\r\n').length, 5004); assert.equal(fs.readFileSync(bg.files.txt[0].file, 'utf8').trim().split('\r\n').length, 5003);
    console.log(`e2e Validação de Carga (Folha): OK — ${sys.tables.length} tabelas: FALTA × DIVERGE, TXT por coligada, RM vazio, campo a mais e escopo da migração`);
  } finally {
    await run(master, `ALTER DATABASE [${DB}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${DB}]`).catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
