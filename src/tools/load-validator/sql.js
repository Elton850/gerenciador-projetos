// Validação de Carga — a parte que fala com o SQL Server (base de migração). Roda DENTRO do processo-filho (src/dbworker.js →
// op "tool:lv-*"), como todo acesso ao banco do app.
//
// LEITURA (transação sempre desfeita + LOCK_TIMEOUT): precheck (identidade, permissões, tabelas e contagens), dump (cópia da
// tabela atual em CSV antes de substituir), validate (consultas de validação embutidas, revalidadas pela trava de leitura) e
// keys (colunas de chave para o complemento).
// ESCRITA: replace — substitui UMA tabela da lista do modelo numa transação (DROP + CREATE + carga com XACT_ABORT): erro ou
// contagem diferente → ROLLBACK e a tabela anterior fica intacta. Todo SQL gerado passa por expressões regulares (assertGenerated).
// Carga: gravação em massa (bulk do driver, em blocos, na mesma transação) — muito mais rápida que INSERT em lotes. Se o bulk
// falhar (driver/servidor que não aceite), a transação é desfeita e a tabela é gravada de novo pelo INSERT em lotes (plano B).
'use strict';
const fs = require('fs');
const path = require('path');
const { checkReadOnly } = require('../db-explorer/readonly');
const C = require('./catalog'); // regras puras (filtro de coligada na validação)
const F = require('./folha');
const X = require('./xlsx-out'); // DIVERGE em planilha (gravada em fluxo) // Folha: comparação estruturada (FALTA × DIVERGE) e TXT do Hop

const q = (s) => `[${String(s).replace(/\]/g, ']]')}]`;
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const LOCK_TIMEOUT_MS = 30000;
const BULK_ROWS = 20000; // linhas por bloco da gravação em massa
const SAFE = {
  drop: /^DROP TABLE IF EXISTS \[dbo\]\.\[[A-Z][A-Z0-9_]{0,63}\]$/,
  create: /^CREATE TABLE \[dbo\]\.\[[A-Z][A-Z0-9_]{0,63}\] \((?:\[[A-Za-z_][A-Za-z0-9_]{0,127}\] NVARCHAR\((?:MAX|\d{1,4})\) NULL(?:, )?)+\)$/,
  insert: /^INSERT INTO \[dbo\]\.\[[A-Z][A-Z0-9_]{0,63}\] \((?:\[[A-Za-z_][A-Za-z0-9_]{0,127}\](?:, )?)+\) VALUES (?:\((?:@lv\d+(?:, )?)+\)(?:, )?)+$/,
};
function assertGenerated(kind, sql) {
  if (!SAFE[kind] || !SAFE[kind].test(sql)) throw new Error(`Comando bloqueado pela trava de segurança da Validação de Carga (${kind}).`);
  return sql;
}
const checkName = (n, what) => { if (!NAME_RE.test(String(n))) throw new Error(`Nome de ${what} inválido: ${n}`); return String(n); };

async function readTx(core, conn, password, fn) {
  return core.withPool(conn, password, async (h) => {
    const who = await core.identity(h);
    if (conn.database && who.database.toLowerCase() !== conn.database.toLowerCase()) throw new Error(`A conexão abriu o banco "${who.database}", diferente do escolhido ("${conn.database}"). Nada foi feito.`);
    const tx = new h.sql.Transaction(h.pool);
    await tx.begin();
    try {
      await new h.sql.Request(tx).batch(`SET LOCK_TIMEOUT ${LOCK_TIMEOUT_MS}`);
      return await fn(() => new h.sql.Request(tx), h, who);
    } finally { try { await tx.rollback(); } catch { /* já encerrada */ } }
  });
}

async function countOf(req, table) {
  const r = await req().input('t', `[dbo].${q(table)}`).query("SELECT OBJECT_ID(@t, 'U') AS id");
  if (r.recordset[0].id === null) return null;
  return Number((await req().query(`SELECT COUNT_BIG(*) AS n FROM [dbo].${q(table)}`)).recordset[0].n);
}

// Pré-checagem SOMENTE LEITURA: identidade, permissões e contagens das tabelas do RM (destino) e da carga (origem das validações).
async function precheck(core, conn, password, { rmTables, sourceTables }) {
  return readTx(core, conn, password, async (req, h, who) => {
    const p = (await req().query("SELECT HAS_PERMS_BY_NAME(DB_NAME(), 'DATABASE', 'CREATE TABLE') AS can_create, HAS_PERMS_BY_NAME('dbo', 'SCHEMA', 'ALTER') AS can_alter, HAS_PERMS_BY_NAME('dbo', 'SCHEMA', 'INSERT') AS can_insert, HAS_PERMS_BY_NAME('dbo', 'SCHEMA', 'SELECT') AS can_select")).recordset[0];
    const rm = {}; const src = {};
    for (const t of rmTables || []) rm[checkName(t, 'tabela')] = await countOf(req, t);
    for (const t of sourceTables || []) src[checkName(t, 'tabela')] = await countOf(req, t);
    return { identity: who, canCreate: p.can_create === 1, canAlter: p.can_alter === 1, canInsert: p.can_insert === 1, canSelect: p.can_select === 1, rm, src };
  });
}

const csvCell = (v) => { if (v === null || v === undefined) return ''; if (v instanceof Date) v = v.toISOString().replace('T', ' ').replace(/\.000Z$|Z$/, ''); const s = String(v); return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
// Lê uma consulta em streaming e grava em CSV (;, UTF-8 com BOM). Devolve { columns, rows, byColigada } — byColigada conta as
// linhas pela primeira coluna CODCOLIGADA (a da carga: as validações começam por ZMIGRA_*.*), se houver.
function streamToCsv(req, sql, file) {
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(file, { encoding: 'utf8' });
    out.write('﻿');
    let columns = null; let rows = 0; let failed = null; let colIdx = -1; const byColigada = {};
    req.stream = true; req.arrayRowMode = true;
    req.on('recordset', (cols) => { columns = (Array.isArray(cols) ? cols : Object.values(cols).sort((a, b) => a.index - b.index)).map((c) => c.name); colIdx = columns.findIndex((c) => String(c).toUpperCase() === 'CODCOLIGADA'); out.write(`${columns.map(csvCell).join(';')}\r\n`); });
    req.on('row', (r) => {
      rows++; out.write(`${columns.map((c, i) => csvCell(Array.isArray(r) ? r[i] : r[c])).join(';')}\r\n`);
      if (colIdx >= 0) { const v = Number(Array.isArray(r) ? r[colIdx] : r[columns[colIdx]]); const k = Number.isInteger(v) ? v : '?'; byColigada[k] = (byColigada[k] || 0) + 1; }
    });
    req.on('error', (e) => { failed = e; });
    req.on('done', () => out.end(() => (failed ? reject(failed) : resolve({ columns: columns || [], rows, byColigada }))));
    req.query(sql);
  });
}

// Cópia da tabela atual (antes de substituir). Só leitura.
async function dump(core, conn, password, { table, file }) {
  return readTx(core, conn, password, async (req) => {
    if ((await countOf(req, checkName(table, 'tabela'))) === null) return { rows: 0, missing: true };
    return streamToCsv(req(), `SELECT * FROM [dbo].${q(table)}`, file);
  });
}

// Substitui UMA tabela numa transação. rowsFile: JSON { columns, rows: [[...]] } gravado pela api (dados do RM).
async function replace(core, conn, password, { table, rowsFile, allowed, forceInsert = false }, { progress, isCancelled }) {
  if (!Array.isArray(allowed) || !allowed.includes(table)) throw new Error(`Tabela fora da lista do modelo: ${table}`);
  const { columns, rows } = JSON.parse(fs.readFileSync(rowsFile, 'utf8'));
  if (!columns.length) throw new Error(`${table}: o RM não devolveu colunas.`);
  columns.forEach((c) => checkName(c, 'coluna'));
  checkName(table, 'tabela');
  const width = columns.map((_, i) => rows.reduce((m, r) => Math.max(m, r[i] === null ? 0 : String(r[i]).length), 1));
  const size = width.map((w) => (w > 4000 ? 'MAX' : Math.max(50, w)));
  const defs = columns.map((c, i) => `${q(c)} NVARCHAR(${size[i]}) NULL`).join(', ');
  const cancelled = () => Object.assign(new Error('Cancelado: nada desta tabela foi gravado (transação desfeita).'), { cancelled: true });

  // Gravação em massa: blocos de BULK_ROWS linhas (progresso e cancelamento entre blocos), colunas iguais às do CREATE.
  async function loadBulk(h, req) {
    for (let i = 0; i < rows.length || i === 0; i += BULK_ROWS) {
      if (isCancelled()) throw cancelled();
      const t = new h.sql.Table(`[dbo].${q(table)}`);
      t.create = false;
      columns.forEach((c, k) => t.columns.add(c, size[k] === 'MAX' ? h.sql.NVarChar(h.sql.MAX) : h.sql.NVarChar(size[k]), { nullable: true }));
      for (const row of rows.slice(i, i + BULK_ROWS)) t.rows.add(...row.map((v) => (v === null ? null : String(v))));
      if (!t.rows.length) break;
      await req().bulk(t);
      progress({ done: Math.min(rows.length, i + BULK_ROWS), total: rows.length, table });
    }
  }
  // Plano B (o método de antes): INSERT em lotes com parâmetros, cada comando conferido pela trava.
  async function loadInsert(h, req) {
    const per = Math.max(1, Math.min(1000, Math.floor(2000 / columns.length)));
    const head = `INSERT INTO [dbo].${q(table)} (${columns.map(q).join(', ')}) VALUES `;
    for (let i = 0; i < rows.length; i += per) {
      if (isCancelled()) throw cancelled();
      const r = req(); let k = 0;
      const values = rows.slice(i, i + per).map((row) => `(${row.map((v) => { const n = `lv${k++}`; r.input(n, v !== null && String(v).length > 4000 ? h.sql.NVarChar(h.sql.MAX) : h.sql.NVarChar(4000), v === null ? null : String(v)); return `@${n}`; }).join(', ')})`).join(', ');
      await r.query(assertGenerated('insert', head + values));
      progress({ done: Math.min(rows.length, i + per), total: rows.length, table });
    }
  }
  async function once(h, load) {
    const tx = new h.sql.Transaction(h.pool);
    await tx.begin();
    try {
      const req = () => new h.sql.Request(tx);
      await req().batch('SET XACT_ABORT ON;');
      // Só substitui uma cópia desta ferramenta (todas as colunas NVARCHAR). Tabela de outro tipo com o mesmo nome (ex.: uma PFUNC
      // de verdade ou de outro processo na base de migração) fica intacta: a extração para com erro claro.
      const own = (await req().input('lvTable', h.sql.NVarChar(128), table).query("SELECT COUNT(*) AS n, SUM(CASE WHEN TYPE_NAME(c.user_type_id) = 'nvarchar' THEN 0 ELSE 1 END) AS other FROM sys.columns AS c WHERE c.object_id = OBJECT_ID(N'[dbo].' + QUOTENAME(@lvTable), N'U')")).recordset[0];
      if (Number(own.n) > 0 && Number(own.other) > 0) throw new Error(`A tabela dbo.${table} já existe na base e não é uma cópia desta ferramenta (tem coluna que não é NVARCHAR). Nada foi gravado: renomeie ou use outra base.`);
      await req().batch(assertGenerated('drop', `DROP TABLE IF EXISTS [dbo].${q(table)}`));
      await req().batch(assertGenerated('create', `CREATE TABLE [dbo].${q(table)} (${defs})`));
      await load(h, req);
      const n = Number((await req().query(`SELECT COUNT_BIG(*) AS n FROM [dbo].${q(table)}`)).recordset[0].n);
      if (n !== rows.length) throw Object.assign(new Error(`${table}: contagem após gravar (${n}) diferente do RM (${rows.length}). Nada foi gravado.`), { countMismatch: true });
      await tx.commit();
      return n;
    } catch (e) {
      try { await tx.rollback(); } catch { /* já encerrada */ }
      throw e;
    }
  }

  return core.withPool(conn, password, async (h) => {
    const who = await core.identity(h);
    if (who.database.toLowerCase() !== conn.database.toLowerCase()) throw new Error(`A conexão abriu o banco "${who.database}", diferente do escolhido ("${conn.database}"). Nada foi gravado.`);
    try {
      if (!forceInsert) {
        try { return { rows: await once(h, loadBulk), mode: 'bulk' }; } catch (e) {
          if (e.cancelled) throw e;
          // bulk recusado: transação desfeita; grava de novo pelo INSERT em lotes
          const bulkError = core.friendly(e);
          return { rows: await once(h, loadInsert), mode: 'insert', bulkError };
        }
      }
      return { rows: await once(h, loadInsert), mode: 'insert' };
    } catch (e) {
      if (!e.cancelled) e.message = core.friendly(e);
      throw e;
    }
  });
}

// Validações embutidas (só leitura): por consulta, a contagem da carga e as linhas que não estão no RM (gravadas em CSV).
// coligadas: só as linhas da carga dessas coligadas contam (quando a carga tem CODCOLIGADA), com a quebra por coligada.
// item.rmEmpty: o RM não tem linhas da tabela nas coligadas → toda a carga delas "não subiu" (não compara com cópia antiga).
// item.skip: a tabela do RM não foi atualizada nesta execução → não valida (a cópia na base é de outra hora).
async function validate(core, conn, password, { items, coligadas = null }, { progress }) {
  return readTx(core, conn, password, async (req) => {
    const out = [];
    let done = 0;
    for (const it of items) {
      if (it.skip) { out.push({ label: it.label, source: it.source, error: it.skip, skipped: true }); progress({ done: ++done, total: items.length, table: it.label }); continue; }
      if (it.folha) {
        try { out.push(await validateFolha(req, it, coligadas, conn.auth === 'sql')); } catch (e) { out.push({ label: it.label, source: it.source, folha: true, error: core.friendly(e) }); }
        progress({ done: ++done, total: items.length, table: it.label });
        continue;
      }
      const chk = checkReadOnly(it.sql);
      if (!chk.ok) throw new Error(`Validação ${it.label} bloqueada: ${chk.errors.join(' ')}`);
      try {
        const src = checkName(it.source, 'tabela');
        const total = await countOf(req, src);
        if (total === null) out.push({ label: it.label, source: it.source, error: `Tabela da carga ${it.source} não existe na base.` });
        else {
          const scoped = !!(coligadas && coligadas.length) && (await req().input('t', `[dbo].${q(src)}`).query("SELECT COL_LENGTH(@t, 'CODCOLIGADA') AS l")).recordset[0].l !== null;
          const sql = it.rmEmpty ? C.allRowsSql(src, scoped ? coligadas : null) : scoped ? C.scopeValidation(chk.sql, src, coligadas) : chk.sql;
          const chk2 = checkReadOnly(sql);
          if (!chk2.ok) throw new Error(`Validação ${it.label} bloqueada: ${chk2.errors.join(' ')}`);
          let carga = total; let byColigada = null;
          if (scoped) {
            const g = (await req().query(`SELECT TRY_CAST([CODCOLIGADA] AS INT) AS c, COUNT_BIG(*) AS n FROM [dbo].${q(src)} WHERE ${C.coligadaWhere(src, coligadas)} GROUP BY TRY_CAST([CODCOLIGADA] AS INT)`)).recordset;
            const byC = Object.fromEntries(g.map((x) => [Number(x.c), Number(x.n)]));
            carga = g.reduce((s, x) => s + Number(x.n), 0);
            byColigada = coligadas.map((c) => ({ coligada: c, carga: byC[c] || 0, missing: 0 }));
          }
          const r = await streamToCsv(req(), chk2.sql, it.file);
          if (!r.rows) fs.rmSync(it.file, { force: true });
          if (byColigada) for (const b of byColigada) b.missing = r.byColigada[b.coligada] || 0;
          // sql = exatamente o que rodou (com o filtro de coligadas), para o usuário repetir no SSMS
          out.push({ label: it.label, source: it.source, carga, missing: r.rows, file: r.rows ? it.file : null, scoped, byColigada, rmEmpty: !!it.rmEmpty, cargaTotal: total, sql: chk2.sql });
        }
      } catch (e) {
        fs.rmSync(it.file, { force: true });
        out.push({ label: it.label, source: it.source, error: core.friendly(e) });
      }
      progress({ done: ++done, total: items.length, table: it.label });
    }
    return out;
  });
}

// ---------- Folha: carga × cópia do RM, FALTA × DIVERGE (só leitura, dentro da transação desfeita de validate) ----------
async function columnsOf(req, table) {
  const r = await req().input('t', `[dbo].${q(table)}`).query("SELECT c.name, t.name AS type FROM sys.columns c JOIN sys.types t ON t.user_type_id = c.user_type_id WHERE c.object_id = OBJECT_ID(@t, 'U') ORDER BY c.column_id");
  return r.recordset.map((x) => ({ name: x.name, type: x.type }));
}
// Colunas (nome e tipo) de tabelas da base, SOMENTE LEITURA: tela da Folha (campos a mais, SQL da comparação). Tabela ausente = [].
async function columns(core, conn, password, { tables }) {
  const list = [...new Set((Array.isArray(tables) ? tables : []).map((t) => checkName(t, 'tabela')))].slice(0, 10);
  return readTx(core, conn, password, async (req) => { const out = {}; for (const t of list) out[t] = await columnsOf(req, t); return out; });
}
// Lê uma consulta em streaming, linha a linha (arrays). canPause: pausa a leitura até os arquivos drenarem. Só com o driver tedious
// (usuário/senha SQL): o msnodesqlv8 (autenticação do Windows) DESCARTA as linhas que chegam com a leitura pausada (o mssql só as emite
// com !paused) e a contagem sairia menor, sem erro; nele os arquivos seguram a fila em memória, como na cópia de segurança.
// Trava: se o servidor informa quantas linhas devolveu e o total lido não bate, é erro (nunca um resultado a menos).
function streamRows(req, sql, onRow, sinks, onColumns = null, canPause = false) {
  return new Promise((resolve, reject) => {
    let columns = null; let failed = null; let rows = 0; let waiting = 0;
    req.stream = true; req.arrayRowMode = true;
    req.on('recordset', (cols) => { columns = (Array.isArray(cols) ? cols : Object.values(cols).sort((a, b) => a.index - b.index)).map((c) => c.name); if (onColumns) onColumns(columns); });
    req.on('row', (r) => {
      rows++;
      onRow(Array.isArray(r) ? r : columns.map((c) => r[c]));
      if (canPause) for (const s of sinks.values()) if (s.writableNeedDrain && !s.lvWaiting) { s.lvWaiting = true; waiting++; req.pause(); s.once('drain', () => { s.lvWaiting = false; if (--waiting === 0) req.resume(); }); }
    });
    req.on('error', (e) => { failed = e; });
    req.on('done', (d) => {
      const sent = d && Array.isArray(d.rowsAffected) ? d.rowsAffected.at(-1) : undefined;
      if (!failed && Number.isInteger(sent) && sent >= 0 && sent !== rows) failed = new Error(`leitura incompleta da base (${rows} de ${sent} linhas): rode a validação de novo.`);
      if (failed) reject(failed); else resolve({ columns, rows });
    });
    req.query(sql);
  });
}
const closeAll = (sinks) => Promise.all([...sinks.values()].map((s) => new Promise((ok, ko) => { s.once('error', ko); s.end(ok); })));

// it: { label, source, folha (modelo da tabela), rules, rmEmpty, dir } → contagens, CSV/TXT e o SQL que rodou.
async function validateFolha(req, it, coligadas, canPause = false) {
  const src = checkName(it.source, 'tabela'); const rmTable = checkName(it.folha.table, 'tabela');
  const base = { label: it.label, source: src, folha: true };
  const zCols = await columnsOf(req, src);
  if (!zCols.length) return { ...base, error: `Tabela da carga ${src} não existe na base.` };
  const rmCols = it.rmEmpty ? [] : await columnsOf(req, rmTable);
  if (!it.rmEmpty && !rmCols.length) return { ...base, error: `A cópia do RM (dbo.${rmTable}) não existe na base: extraia a tabela do RM antes (Conferir → Extrair do RM e validar).` };
  const fx = it.rmEmpty ? null : F.dateFixOf(it.folha, it.rules);
  const fixCols = fx ? await columnsOf(req, checkName(fx.table, 'tabela')) : [];
  const b = F.build(it.folha, { zCols, rmCols, coligadas, rules: it.rules, rmEmpty: !!it.rmEmpty, fixCols });
  if (b.error) return { ...base, error: b.error };
  const cargaTotal = await countOf(req, src);
  const g = (await req().query(b.sql.carga)).recordset;
  const cargaBy = new Map(g.map((x) => [x.c === null ? null : Number(x.c), Number(x.n)]));
  const carga = g.reduce((n, x) => n + Number(x.n), 0);
  const excluded = b.sql.excluded ? Number((await req().query(b.sql.excluded)).recordset[0].n) : 0;
  const dupKeys = b.sql.dup ? Number((await req().query(b.sql.dup)).recordset[0].n) : 0;
  const label = String(it.label).replace(/[^A-Za-z0-9]+/g, '_');
  const csvHead = (cols) => `\uFEFF${cols.map(csvCell).join(';')}\r\n`;
  const nOut = b.outColumns.length;
  const int = (x) => (x === null || x === undefined ? null : Number(x));
  // Escopo da migração: linhas do cliente saem de FALTA/DIVERGE (e do TXT) e vão para DO_CLIENTE_<tabela>.csv, com o motivo.
  const cli = { falta: 0, diverge: 0 }; const cliBy = new Map(); const cliFaltaBy = new Map(); const clienteCsv = path.join(it.dir, `DO_CLIENTE_${label}.csv`);
  const csinks = new Map(); // separado dos outros: fica aberto entre as duas consultas
  const toClient = (kind, col, cells) => {
    cli[kind]++; cliBy.set(col, (cliBy.get(col) || 0) + 1);
    if (kind === 'falta') cliFaltaBy.set(col, (cliFaltaBy.get(col) || 0) + 1);
    if (!csinks.has('cli')) { const s = fs.createWriteStream(clienteCsv); s.write(csvHead(['SITUACAO', ...b.outColumns, ...b.divColumns])); csinks.set('cli', s); }
    const why = kind === 'falta' ? 'Não está no RM, e a pessoa tem lançamento do cliente no mesmo mês' : 'Está no RM com outro valor, em linha do cliente';
    const blank = kind === 'falta' ? b.divColumns.map(() => null) : [];
    csinks.get('cli').write(`${[why, ...cells, ...blank].map(csvCell).join(';')}\r\n`);
  };
  const drains = () => ({ values: () => [...sinks.values(), ...csinks.values()] });

  // FALTA → FALTA_<tabela>.csv + COMPLEMENTO\COL_<n>\<TABELA>_COL_<n>.txt (layout do Hop, sem CODCOLIGADA)
  const sinks = new Map(); const faltaBy = new Map(); const txt = new Map(); let enclosed = 0; let noColigada = 0;
  const faltaCsv = path.join(it.dir, `FALTA_${label}.csv`);
  const sink = (key, file, head) => { if (!sinks.has(key)) { fs.mkdirSync(path.dirname(file), { recursive: true }); const s = fs.createWriteStream(file); if (head) s.write(head); sinks.set(key, s); } return sinks.get(key); };
  let faltaRows = 0;
  await streamRows(req(), b.sql.falta, (r) => {
    const col = int(r[nOut]);
    if (b.owner && Number(r[nOut + 1]) === 1) { toClient('falta', col, r.slice(0, nOut)); return; }
    faltaRows++;
    faltaBy.set(col, (faltaBy.get(col) || 0) + 1);
    sink('csv', faltaCsv, csvHead(b.outColumns)).write(`${r.slice(0, nOut).map(csvCell).join(';')}\r\n`);
    if (b.txt.pending) return;
    if (col === null) { noColigada++; return; }
    const n = F.txtName(src, col);
    const file = path.join(it.dir, 'COMPLEMENTO', n.folder, n.file);
    const l = F.txtLine(b.txt.index.map((i) => r[i]), b.txt.kinds);
    enclosed += l.enclosed;
    sink(`txt${col}`, file).write(l.line);
    const t = txt.get(col) || { coligada: col, file, rows: 0 }; t.rows++; txt.set(col, t);
  }, drains(), null, canPause);
  await closeAll(sinks); sinks.clear();

  // DIVERGE → DIVERGE_<tabela>.xlsx: aba "Diverge" (carga + CAMPOS DIVERGENTES + valores do RM) e, com campos marcados "corrigir no
  // RM", aba "Fórmula Visual" só com as linhas que têm fórmula. As linhas passam por arquivos temporários (a planilha é gravada em
  // fluxo depois da leitura) que são apagados no fim.
  const divBy = new Map(); let divergeRows = 0; const divergeXlsx = path.join(it.dir, `DIVERGE_${label}.xlsx`);
  const divTmp = path.join(it.dir, `.DIVERGE_${label}.tmp`); const fvTmp = path.join(it.dir, `.FORMULA_${label}.tmp`); const detTmp = path.join(it.dir, `.CAMPOS_${label}.tmp`);
  // Resumo e aba "Divergências": uma linha por campo divergente (chave, campo, valor na carga, valor no RM), com data legível
  const br = (kind, v) => {
    if (v === null || v === undefined || String(v).trim() === '') return '(vazio)';
    const s = String(v).trim();
    if (kind === 'date') { let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return `${m[3]}/${m[2]}/${m[1]}`; m = s.match(/^(\d{2})(\d{2})(\d{4})$/); if (m) return `${m[1]}/${m[2]}/${m[3]}`; }
    return s;
  };
  const dm = b.divMap || { keys: [], fields: [], fv: [] }; let ix = null; const byField = new Map(); const cols = new Set();
  // Fórmula Visual (campos marcados "corrigir no RM"): coluna FORMULA_VISUAL no fim do DIVERGE, um UPDATE por linha. Só texto: nada
  // roda no RM. Linhas do cliente (escopo) não ganham fórmula.
  const fv = b.fv ? { db: b.fv.db, fields: b.fv.fields.map((f) => f.rm), rows: 0, skipped: 0, byColigada: new Map() } : null;
  if (b.sql.diverge) {
    let head = null; let fvLines = 0;
    const iCol = nOut + b.divColumns.length; // depois das colunas do CSV: coligada e, com escopo, LV~C
    const fvAt = iCol + 1 + (b.owner ? 1 : 0); const nk = b.fv ? b.fv.keys.length : 0; const nf = b.fv ? b.fv.fields.length : 0;
    await streamRows(req(), b.sql.diverge, (r) => {
      const col = int(r[iCol]);
      if (b.owner && Number(r[iCol + 1]) === 1) { toClient('diverge', col, r.slice(0, iCol)); return; }
      divergeRows++;
      divBy.set(col, (divBy.get(col) || 0) + 1);
      const cells = r.slice(0, iCol);
      if (!ix) {
        const at = (n) => (n ? head.indexOf(n) : -1);
        const nome = dm.fields.find((f) => f.rm === 'NOME');
        ix = { keys: dm.keys.filter((k) => k.rm !== 'CODCOLIGADA').map((k) => at(k.src)), nome: nome ? at(nome.src) : -1,
          fields: new Map(dm.fields.map((f, i) => [f.rm, { ...f, ci: at(f.src), ri: nOut + 1 + i }])) };
      }
      cols.add(col);
      for (const rm of String(r[nOut] || '').split(/\s+/).filter(Boolean)) {
        const f = ix.fields.get(rm); if (!f) continue;
        const z = br(f.kind, f.ci >= 0 ? r[f.ci] : null); const w = br(f.kind, r[f.ri]); const mark = dm.fv.includes(rm) ? 'sim' : '';
        const st = byField.get(rm) || { f, n: 0, by: new Map(), ex: null }; st.n++; st.by.set(col, (st.by.get(col) || 0) + 1); if (!st.ex) st.ex = `${z} → ${w}`; byField.set(rm, st);
        sink('det', detTmp).write(`${JSON.stringify([col, ...ix.keys.map((i) => (i >= 0 ? r[i] : null)), ...(ix.nome >= 0 ? [r[ix.nome]] : []), rm, z, w, mark])}\n`);
      }
      if (fv) {
        const keys = r.slice(fvAt, fvAt + nk);
        const st = F.fvStatement(b.fv, { keys, now: r.slice(fvAt + nk, fvAt + nk + nf), want: r.slice(fvAt + nk + nf, fvAt + nk + 2 * nf), diff: new Set(String(r[nOut] || '').split(/\s+/)) });
        if (st.text) { fv.rows++; fv.byColigada.set(col, (fv.byColigada.get(col) || 0) + 1); } else if (st.error) fv.skipped++;
        if (st.text || st.error) { fvLines++; sink('fv', fvTmp).write(`${JSON.stringify([...keys, r[nOut], st.text || `NÃO GERADA: ${st.error}`])}\n`); }
      }
      sink('div', divTmp).write(`${JSON.stringify(cells)}\n`);
    }, drains(), (cols) => { head = cols.slice(0, iCol); }, canPause);
    await closeAll(sinks); sinks.clear();
    try {
      if (divergeRows) {
        const cl = [...cols].sort((x, y) => x - y);
        const kh = dm.keys.filter((k) => k.rm !== 'CODCOLIGADA').map((k) => k.rm); const hasNome = !!(ix && ix.nome >= 0);
        const fields = [...byField.values()].sort((x, y) => y.n - x.n || x.f.rm.localeCompare(y.f.rm));
        const when = new Date(); const pad = (v) => String(v).padStart(2, '0');
        await X.writeSheets(divergeXlsx, [
          { name: 'Resumo', title: `DIVERGE ${label} — o que está diferente entre a carga e o RM`, tabColor: 'FF002233', zebra: true, bold: [0],
            info: [`Gerado em ${pad(when.getDate())}/${pad(when.getMonth() + 1)}/${when.getFullYear()} ${pad(when.getHours())}:${pad(when.getMinutes())} · ${divergeRows.toLocaleString('pt-BR')} linha(s) com a chave no RM e outro valor (uma linha pode divergir em mais de um campo)`,
              'Cada campo abaixo: quantas linhas divergem e em quais coligadas. A aba “Divergências” mostra uma linha por campo, com o valor da carga e o do RM lado a lado; “Linhas completas” traz a linha inteira da carga.',
              ...(fv ? ['Campos com “corrige no RM = sim” têm o UPDATE pronto na aba “Fórmula Visual”. Os demais: conferir se o certo é o RM ou a carga (e então ajustar o script).'] : [])],
            head: ['CAMPO NO RM', 'COLUNA NA CARGA', 'LINHAS', ...cl.map((c) => `COLIGADA ${c}`), 'CORRIGE NO RM', 'EXEMPLO (carga → RM)'],
            widths: [24, 34, 10, ...cl.map(() => 13), 15, 48],
            rows: fields.map((s) => [s.f.rm, s.f.src || '', s.n, ...cl.map((c) => s.by.get(c) || 0), dm.fv.includes(s.f.rm) ? 'sim' : '', s.ex]) },
          { name: 'Divergências', tabColor: 'FFFF8900', zebra: true, bold: [1 + kh.length + (hasNome ? 1 : 0)],
            head: ['CODCOLIGADA', ...kh, ...(hasNome ? ['NOME'] : []), 'CAMPO', 'NA CARGA', 'NO RM', 'CORRIGE NO RM'],
            widths: [13, ...kh.map(() => 14), ...(hasNome ? [36] : []), 24, 28, 28, 15], rowsFile: detTmp },
          { name: 'Linhas completas', head, rowsFile: divTmp, plain: true, tabColor: 'FF5B6B7C' },
          ...(fv && fvLines ? [{ name: 'Fórmula Visual', tabColor: 'FF00DBFF', head: [...b.fv.keys.map((k) => k.rm), 'CAMPOS DIVERGENTES', 'FORMULA_VISUAL'], rowsFile: fvTmp, widths: [...b.fv.keys.map(() => 12), 28, 160] }] : [])]);
      }
    } finally { for (const f of [divTmp, fvTmp, detTmp]) fs.rmSync(f, { force: true }); }
  }
  if (fv) fv.byColigada = [...fv.byColigada].sort((x, y) => x[0] - y[0]).map(([coligada, rows]) => ({ coligada, rows }));
  await closeAll(sinks); await closeAll(csinks); sinks.clear();

  // Ajuste de data (regra da base): situação por coligada + AJUSTE_<tabela>.csv com o que não está ajustado (linha da tabela de apoio).
  let dateFix = null; const ajusteCsv = path.join(it.dir, `AJUSTE_${label}.csv`);
  if (b.sql.dateFix) {
    const by = new Map(); const tot = { ajustado: 0, pendente: 0, outra: 0, falta: 0 };
    for (const x of (await req().query(b.sql.dateFix)).recordset) {
      const c = int(x.c); const k = String(x.st); const n = Number(x.n);
      const o = by.get(c) || { coligada: c, ajustado: 0, pendente: 0, outra: 0, falta: 0 }; o[k] += n; by.set(c, o); tot[k] += n;
    }
    const dupFix = Number((await req().query(b.sql.fixDup)).recordset[0].n);
    let listed = 0; const nCols = b.dateFix.columns.length;
    if (tot.pendente + tot.outra + tot.falta) {
      await streamRows(req(), b.sql.dateFixList, (r) => { listed++; sink('fix', ajusteCsv, csvHead(b.dateFix.columns)).write(`${r.slice(0, nCols).map(csvCell).join(';')}\r\n`); }, drains(), null, canPause);
      await closeAll(sinks); sinks.clear();
    }
    dateFix = { field: b.dateFix.field, table: b.dateFix.table, ...tot, total: tot.ajustado + tot.pendente + tot.outra + tot.falta, dupKeys: dupFix, listed,
      byColigada: [...by.values()].sort((x, y) => (x.coligada ?? -1) - (y.coligada ?? -1)) };
  }

  // Regras de importação (ex.: PFUNC): REGRAS_<tabela>.csv; conta erros da carga e observações (já veio assim na carga) por regra.
  let checks = null; const regrasCsv = path.join(it.dir, `REGRAS_${label}.csv`);
  if (b.sql.checks) {
    const per = new Map(b.checks.rules.map((c) => [c.id, { label: c.label, erros: 0, observacoes: 0 }]));
    const nc = b.checks.columns.length; let erros = 0; let observacoes = 0;
    await streamRows(req(), b.sql.checks, (r) => {
      const isErr = Number(r[nc + 1]) === 1; const o = per.get(Number(r[nc + 2]));
      if (isErr) { erros++; if (o) o.erros++; } else { observacoes++; if (o) o.observacoes++; }
      sink('chk', regrasCsv, csvHead(b.checks.columns)).write(`${r.slice(0, nc).map(csvCell).join(';')}\r\n`);
    }, drains(), null, canPause);
    await closeAll(sinks); sinks.clear();
    checks = { erros, observacoes, rules: b.checks.rules.length, byRule: [...per.values()].filter((x) => x.erros || x.observacoes) };
  }

  const order = coligadas && coligadas.length ? coligadas : [...cargaBy.keys()].filter((c) => c !== null).sort((x, y) => x - y);
  // NO RM = linha da carga cuja chave existe no RM (igual ou com outro valor): DIVERGE não tira a linha do RM, só pede conferência.
  // BASE da % = carga sem a FALTA do cliente (a divergência do cliente está no RM e conta como no RM). % = NO RM / BASE.
  const presence = (carga, fa, cf) => ({ base: carga - cf, inRm: carga - cf - fa });
  const byColigada = order.map((c) => { const fa = faltaBy.get(c) || 0; const dv = divBy.get(c) || 0; const cg = cargaBy.get(c) || 0;
    return { coligada: c, carga: cg, missing: fa + dv, falta: fa, diverge: dv, ...presence(cg, fa, cliFaltaBy.get(c) || 0), ...(b.owner ? { cliente: cliBy.get(c) || 0 } : {}) }; });
  const warnings = [...b.warnings];
  if (b.txt.pending && faltaRows) warnings.push(`TXT não gerado: ${b.txt.pending}`);
  if (noColigada) warnings.push(`${noColigada} linha(s) FALTA sem coligada numérica na carga: ficaram só no CSV`);
  if (enclosed) warnings.push(`${enclosed} campo(s) com ";" ou aspas: foram entre aspas no TXT (confira o layout antes de importar)`);
  if (dupKeys) warnings.push(`${dupKeys} linha(s) da carga com a chave repetida (${b.keyCols.join(' + ')}): o RM guarda uma só`);
  if (dateFix && dateFix.dupKeys) warnings.push(`${dateFix.dupKeys} chave(s) repetida(s) na ${dateFix.table}: valeu uma das linhas — confira a tabela de ajuste`);
  return { ...base, carga, cargaTotal, excluded, dupKeys, falta: faltaRows, diverge: divergeRows, missing: faltaRows + divergeRows, ...presence(carga, faltaRows, cli.falta),
    ...(b.owner ? { cliente: cli.falta + cli.diverge, clienteFalta: cli.falta, clienteDiverge: cli.diverge } : {}),
    scoped: b.scoped, rmEmpty: !!it.rmEmpty, byColigada, keyCols: b.keyCols, compared: b.compared, notes: b.notes, warnings,
    ...(dateFix ? { dateFix } : {}), ...(checks ? { checks } : {}), ...(fv ? { fv } : {}),
    files: { falta: faltaRows ? faltaCsv : null, diverge: divergeRows ? divergeXlsx : null, cliente: cli.falta + cli.diverge ? clienteCsv : null,
      ajuste: dateFix && dateFix.listed ? ajusteCsv : null, regras: checks && checks.erros + checks.observacoes ? regrasCsv : null, txt: [...txt.values()].sort((x, y) => x.coligada - y.coligada) },
    file: faltaRows ? faltaCsv : null, sql: b.sql.falta, sqlDiverge: b.sql.diverge };
}

// Colunas da chave de uma tabela do RM gravada na base (para o complemento). Só leitura.
async function keys(core, conn, password, { table, columns }) {
  return readTx(core, conn, password, async (req) => {
    if ((await countOf(req, checkName(table, 'tabela'))) === null) return { missing: true, rows: [] };
    const have = new Set((await req().input('t', `[dbo].${q(table)}`).query("SELECT name FROM sys.columns WHERE object_id = OBJECT_ID(@t, 'U')")).recordset.map((x) => x.name.toUpperCase()));
    const want = [...new Set(columns.map((c) => checkName(c, 'coluna').toUpperCase()))];
    const lacking = want.filter((c) => !have.has(c));
    if (lacking.length) return { lacking, rows: [] };
    const cols = have.has('CODCOLIGADA') && !want.includes('CODCOLIGADA') ? [...want, 'CODCOLIGADA'] : want;
    const r = await req().query(`SELECT ${cols.map(q).join(', ')} FROM [dbo].${q(table)}`);
    return { rows: r.recordset };
  });
}

module.exports = { precheck, dump, replace, validate, keys, assertGenerated, csvCell, validateFolha, streamRows, columnsOf, columns };
