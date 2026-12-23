// Validação de Carga (ferramenta auxiliar): regras puras (modelo, parâmetros, trava de SELECT, complemento), cliente do RM contra um
// RM SIMULADO (SOAP + REST em 127.0.0.1, travas de escrita) e a API com o SQL Server simulado (db.runWorker). Nada toca RM/banco real.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-lvtest-')); // prefixo diferente do gp-lv-* que a ferramenta usa (e apaga)
const PORT = 4478;
const RM_PORT = 4479;
process.env.PORT = String(PORT);
process.env.GP_DATA_DIR = path.join(tmp, 'data');
const { app, store } = require('../server');
const db = require('../src/db');
const C = require('../src/tools/load-validator/catalog');
const RM = require('../src/tools/load-validator/rm');
const SQLM = require('../src/tools/load-validator/sql');
const F = require('../src/tools/load-validator/folha');
const { checkReadOnly } = require('../src/tools/db-explorer/readonly');
const { createFakeRm } = require('./fake-rm');

// ---------- RM simulado: wsDataServer (SOAP) + REST de Consulta SQL (test/fake-rm.js) ----------
const fake = createFakeRm();
fake.rows['ZMV.STURMA'] = [{ CODCOLIGADA: 7, CODTURMA: 'T1', NOME: 'Turma &1' }, { CODCOLIGADA: 7, CODTURMA: 'T2', NOME: null }];
const RMCONN = fake.conn(RM_PORT);

let server;
test.before(async () => { server = app.listen(PORT, '127.0.0.1'); await fake.listen(RM_PORT); });
test.after(() => { server.close(); fake.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

// ---------- Regras puras ----------
test('modelo Educacional: 24 tabelas, parâmetros só coligada/períodos, todas as consultas são SELECT', () => {
  const s = C.systemOf('educacional');
  assert.equal(s.tables.length, 24);
  assert.equal(C.systemOf('folha').ready, true);
  for (const t of s.tables) {
    const sql = C.renderRm(t, { coligada: 7, periods: '2030, 2031' });
    assert.ok(/^SELECT\b/.test(sql) && !/\{\{/.test(sql), t.table);
    if (t.table !== 'PPESSOA') assert.match(sql, /CODCOLIGADA = 7\b/, t.table);
    for (const v of t.validations) { assert.ok(checkReadOnly(v.sql).ok, v.label); assert.match(C.sourceOf(v.sql), /^(ZMIGRA_\w+|ZPESSOA)$/, v.label); }
  }
  const freq = s.tables.find((t) => t.table === 'SFREQUENCIA');
  assert.match(C.renderRm(freq, { coligada: 7, periods: ['2030', '2031'] }), /IN \('2030', '2031'\)/);
  assert.doesNotMatch(C.renderRm(freq, { coligada: 7, periods: '' }), /CODPERLET IN/);
  assert.equal(s.tables.find((t) => t.table === 'SNOTAETAPA').validations.length, 2);
  assert.equal(s.complement.length, 23);
});

test('parâmetros da tela não entram no SQL sem validação', () => {
  assert.throws(() => C.cleanParams({ coligada: '7; DROP TABLE X' }), /coligada/i);
  assert.throws(() => C.cleanParams({ coligadas: '1, 2) OR (1=1' }), /Coligada inválida/);
  assert.throws(() => C.cleanParams({ coligadas: '' }), /Informe a\(s\) coligada/);
  assert.throws(() => C.cleanParams({ coligadas: '40000' }), /Coligada inválida/);
  assert.throws(() => C.cleanParams({ coligadas: Array.from({ length: 51 }, (_, i) => i + 1) }), /No máximo 50/);
  assert.throws(() => C.cleanParams({ coligada: 7, periods: "2030'); DELETE FROM SALUNO --" }), /Período letivo inválido/);
  assert.deepEqual(C.cleanParams({ coligada: '7', periods: '2030;2031 2030' }), { coligada: 7, coligadas: [7], periods: ['2030', '2031'] });
  assert.deepEqual(C.cleanParams({ coligadas: '9, 2; 3 2' }), { coligada: 2, coligadas: [2, 3, 9], periods: [] }, 'ordenadas e sem repetição');
});

test('várias coligadas: "= n" ou "IN (...)" no RM (SQL comum) e filtro na validação da base só quando a carga tem CODCOLIGADA', () => {
  for (const id of ['educacional', 'folha']) {
    for (const t of C.systemOf(id).tables) {
      const one = C.renderRm(t, { coligadas: '2', periods: '' });
      const many = C.renderRm(t, { coligadas: '1, 2, 5', periods: '' });
      if (t.rmSql.includes('{{CODCOLIGADA}}')) { // PPESSOA (Educacional) é global: sem filtro de coligada
        assert.match(one, /CODCOLIGADA = 2\b/, t.table); assert.doesNotMatch(one, /\bIN \(1, 2, 5\)/);
        assert.match(many, /CODCOLIGADA IN \(1, 2, 5\)/, t.table); assert.doesNotMatch(many, /= 2\b/);
      } else assert.equal(one, many, t.table);
      for (const v of t.validations.filter((x) => x.sql)) { // a Folha é estruturada (folha.js): testada à parte
        const s = C.scopeValidation(v.sql, C.sourceOf(v.sql), [1, 2]);
        assert.ok(checkReadOnly(s).ok, v.label);
        assert.match(s, new RegExp(String.raw`\nWHERE \([\s\S]+\)\n  AND TRY_CAST\(\[${C.sourceOf(v.sql)}\]\.\[CODCOLIGADA\] AS INT\) IN \(1, 2\)(\n|$)`), v.label);
        if (/ORDER BY/i.test(v.sql)) assert.match(s, /ORDER BY[^\n]*$/, `${v.label}: ORDER BY continua no fim`);
      }
    }
  }
  assert.equal(C.allRowsSql('ZMIGRA_PFHSTSAL', [2]), 'SELECT [ZMIGRA_PFHSTSAL].* FROM [ZMIGRA_PFHSTSAL]\nWHERE TRY_CAST([ZMIGRA_PFHSTSAL].[CODCOLIGADA] AS INT) IN (2)');
  assert.throws(() => C.scopeValidation('SELECT 1', 'X;DROP', [1]), /inválida/);
  assert.throws(() => C.coligadaWhere('ZMIGRA_X', ['1) OR (1=1']), /Coligada inválida/);
});

test('código das consultas temporárias: ZMV.*, até 16 caracteres, único e igual ao extrator em Python', () => {
  const codes = C.SYSTEMS.educacional.tables.map((t) => C.consultaCode(t.table));
  assert.equal(new Set(codes).size, codes.length);
  for (const c of codes) assert.ok(C.CODE_RE.test(c) && c.length <= 16, c);
  assert.equal(C.consultaCode('SHABILITACAOFILIAL'), 'ZMV.SHABILI_DF5F');
  assert.equal(C.consultaCode('SFREQUENCIA'), 'ZMV.SFREQUENCIA');
});

test('trava de SELECT: bloqueia escrita e mais de um comando, ignora textos e comentários', () => {
  assert.ok(C.checkSelect("SELECT 'DELETE' AS X -- UPDATE\nFROM T"));
  assert.throws(() => C.checkSelect('SELECT 1; DELETE FROM T'), /DELETE|mais de um/);
  assert.throws(() => C.checkSelect('UPDATE T SET A = 1'), /começar com SELECT/);
  assert.throws(() => C.checkSelect('SELECT * INTO NOVA FROM T'), /INTO/);
});

test('SQL gerado para a base passa pela trava (drop/create/insert só no formato esperado)', () => {
  assert.ok(SQLM.assertGenerated('drop', 'DROP TABLE IF EXISTS [dbo].[SALUNO]'));
  assert.ok(SQLM.assertGenerated('create', 'CREATE TABLE [dbo].[SALUNO] ([RA] NVARCHAR(50) NULL, [NOME] NVARCHAR(MAX) NULL)'));
  assert.ok(SQLM.assertGenerated('insert', 'INSERT INTO [dbo].[SALUNO] ([RA], [NOME]) VALUES (@lv0, @lv1), (@lv2, @lv3)'));
  assert.throws(() => SQLM.assertGenerated('drop', 'DROP TABLE IF EXISTS [dbo].[SALUNO]; DROP DATABASE X'), /trava/);
  assert.throws(() => SQLM.assertGenerated('drop', 'DROP TABLE [dbo].[ZMIGRA_SALUNO]'), /trava/);
  assert.equal(SQLM.csvCell('a;b'), '"a;b"');
});

test('complemento: só as linhas do TXT cuja chave não está no RM (bytes, quebra, coligada e filtro preservados)', () => {
  const def = C.SYSTEMS.educacional.complement.find((k) => k.txt === 'SNOTAETAPAS_FALTAS');
  // posições da chave [7,5,9,8,10,11,12] = RA, CODFILIAL, CODPERLET, CODTURMA, CODDISC, CODETAPA, TIPOETAPA
  const linha = (ra) => { const f = Array(14).fill(''); [f[7], f[5], f[9], f[8], f[10], f[11], f[12]] = [ra, '3', '2030', 'T1', 'MAT', '1', 'F']; return f.join(';'); };
  const l1 = linha('000123'); const l2 = linha('000124');
  const txt = Buffer.from(`${l1}\r\n${l2}\r\nAção;\r\n`, 'latin1');
  const rows = [
    { RA: '123', CODFILIAL: 3, CODPERLET: '2030', CODTURMA: 'T1', CODDISC: 'MAT', CODETAPA: '1', TIPOETAPA: 'F', CODCOLIGADA: 7 },
    { RA: '124', CODFILIAL: 3, CODPERLET: '2030', CODTURMA: 'T1', CODDISC: 'MAT', CODETAPA: '1', TIPOETAPA: 'F', CODCOLIGADA: 9 }, // outra coligada: não conta
  ];
  const r = C.computeComplement(def, txt, rows, 7);
  assert.equal(r.txtLines, 3);
  assert.equal(r.inRm, 1);
  assert.equal(r.toLoad, 2);
  assert.equal(r.content.toString('latin1'), `${l2}\r\nAção;\r\n`);
  const notas = C.SYSTEMS.educacional.complement.find((k) => k.txt === 'SNOTAETAPA'); // filtro TIPOETAPA=N: as faltas (F) ficam fora
  assert.equal(C.computeComplement(notas, txt, rows, 7).inRm, 0);
  assert.equal(C.norm('8.0'), '8'); assert.equal(C.norm('07:00:00'), '07:00'); assert.equal(C.norm('02/03/2030'), '2030-03-02'); assert.equal(C.norm('001307057'), '1307057');
});

// ---------- Cliente do RM (RM simulado) ----------
test('RM: ciclo criar → executar → apagar, com releitura e foto inalterada', async () => {
  fake.consultas.clear(); fake.ops.length = 0;
  const before = await RM.snapshot(RMCONN);
  const r = await RM.extract(RMCONN, { table: 'STURMA', code: 'ZMV.STURMA', sentence: 'SELECT CODCOLIGADA, CODTURMA, NOME\nFROM STURMA\nWHERE STURMA.CODCOLIGADA = 7', coligada: 7 });
  assert.equal(r.rows.length, 2);
  assert.equal(fake.consultas.size, 0, 'a consulta temporária foi apagada');
  assert.deepEqual([...(await RM.snapshot(RMCONN))], [...before]);
  assert.deepEqual(fake.ops.filter((o) => o !== 'ReadRecord'), ['ReadView', 'SaveRecord', 'GET ZMV.STURMA', 'DeleteRecordByKey', 'ReadView']);
});

test('RM: falha ao executar ainda apaga a consulta; erro do RM com HTTP 200 (SOAP Fault) aparece', async () => {
  fake.consultas.clear(); fake.restFail = true;
  await assert.rejects(RM.extract(RMCONN, { table: 'STURMA', code: 'ZMV.STURMA', sentence: 'SELECT 1 AS X', coligada: 7 }), /HTTP 500/);
  fake.restFail = false;
  assert.equal(fake.consultas.size, 0);
  await assert.rejects(RM.soap(RMCONN, 'GetSchema', { DataServerName: 'X' }), /RM: operação GetSchema não simulada/);
});

test('RM: escrita travada (código, marcador, usuário) e operações de escrita fora da porta única', async () => {
  fake.consultas.clear();
  await assert.rejects(RM.write(RMCONN, 'SaveRecord', { code: 'CONSULTA.CLIENTE', table: 'X', sentence: 'SELECT 1' }), /fora do padrão/);
  await assert.rejects(RM.soap(RMCONN, 'DeleteRecordByKey', { PrimaryKey: '0;S;QUALQUER' }), /bloqueada/);
  await assert.rejects(RM.write(RMCONN, 'DeleteRecord', { code: 'ZMV.X' }), /bloqueada/);
  fake.consultas.set('ZMV.ALHEIA', { code: 'ZMV.ALHEIA', title: 'Consulta do cliente', sentence: 'SELECT 1', user: 'integracao' });
  await assert.rejects(RM.write(RMCONN, 'DeleteRecordByKey', { code: 'ZMV.ALHEIA' }), /não é desta ferramenta/);
  fake.consultas.set('ZMV.OUTRO', { code: 'ZMV.OUTRO', title: `${C.MARKER} X`, sentence: 'SELECT 1', user: 'outra.pessoa' });
  await assert.rejects(RM.write(RMCONN, 'DeleteRecordByKey', { code: 'ZMV.OUTRO' }), /outro usuário/);
  await assert.rejects(RM.extract(RMCONN, { table: 'ALHEIA', code: 'ZMV.ALHEIA', sentence: 'SELECT 1', coligada: 7 }), /não é desta ferramenta: nada foi feito/);
  assert.ok(fake.consultas.has('ZMV.ALHEIA') && fake.consultas.has('ZMV.OUTRO'), 'consultas que não são da ferramenta ficam intactas');
  // sobra da própria ferramenta (mesmo usuário): apagada antes de recriar
  fake.consultas.set('ZMV.STURMA', { code: 'ZMV.STURMA', title: `${C.MARKER} STURMA`, sentence: 'SELECT 0', user: 'integracao' });
  const r = await RM.extract(RMCONN, { table: 'STURMA', code: 'ZMV.STURMA', sentence: 'SELECT 1 AS X', coligada: 7 });
  assert.equal(r.rows.length, 2); assert.ok(!fake.consultas.has('ZMV.STURMA'));
  assert.throws(() => RM.cleanUrl('https://rm.exemplo.test:8051/caminho'), /sem caminho/);
  assert.equal(RM.cleanUrl('https://rm.exemplo.test:8051/'), 'https://rm.exemplo.test:8051');
  await assert.rejects(RM.snapshot({ ...RMCONN, password: 'errada' }), /401/);
  fake.consultas.clear();
});

test('RM: timeout NÃO repete a consulta; só repete quando o pedido nem chegou ao RM', async () => {
  fake.ops.length = 0; fake.hang = true;
  await assert.rejects(RM.execute(RMCONN, 'ZMV.STURMA', 7, 'S', { timeoutMs: 300, sleep: async () => { throw new Error('não devia repetir'); } }), /NÃO foi repetida/);
  fake.hang = false;
  assert.equal(fake.ops.filter((o) => o === 'GET ZMV.STURMA').length, 1, 'uma única chamada');
  // porta fechada (conexão recusada): o pedido não chegou ao RM → até 3 tentativas
  const net = require('net'); const srv = net.createServer(); await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const port = srv.address().port; await new Promise((r) => srv.close(r));
  let sleeps = 0;
  await assert.rejects(RM.execute({ ...RMCONN, url: `http://127.0.0.1:${port}` }, 'ZMV.STURMA', 7, 'S', { sleep: async () => { sleeps++; } }), /após 3 tentativas/);
  assert.equal(sleeps, 2);
  assert.ok(RM.NOT_SENT.has('ECONNREFUSED') && !RM.NOT_SENT.has('ECONNRESET'), 'conexão derrubada no meio não repete');
});

test('partes: contagem, faixas e sentenças sobre a consulta do modelo (todas as tabelas, colunas únicas)', () => {
  const s = C.systemOf('educacional');
  for (const t of s.tables) {
    const sql = C.renderRm(t, { coligada: 7, periods: '2030' });
    const cols = C.outputColumns(sql);
    assert.equal(new Set(cols).size, cols.length, `${t.table}: colunas repetidas impedem a tabela derivada`);
    const col = C.partColumnOf(s, t.table);
    if (col) assert.ok(cols.includes(col), `${t.table}: coluna de divisão ${col} precisa sair na consulta`);
    assert.ok(C.checkSelect(C.statsSql(sql, col)));
  }
  assert.deepEqual(C.outputColumns("SELECT A.X, CONVERT(VARCHAR(10), A.D, 23) AS D, B.[Y]\nFROM A JOIN (SELECT 1 AS Z FROM C) B ON 1 = 1"), ['X', 'D', 'Y']);
  const L = { rowsPerPart: 100, bigTable: 1000, maxParts: 500 };
  assert.deepEqual(C.planParts({ N: 100, NN: 100, LO: 1, HI: 100 }, 'ID', L), [{ kind: 'all' }], 'pequena: uma parte');
  assert.deepEqual(C.planParts({ N: 900 }, null, L), [{ kind: 'all' }], 'sem coluna: uma parte');
  assert.deepEqual(C.planParts({ N: 250, NN: 250, LO: 'A', HI: 'Z' }, 'ID', L), [{ kind: 'all' }], 'valores não inteiros: uma parte');
  assert.deepEqual(C.planParts({ N: 251, NN: 250, LO: 1, HI: 300 }, 'ID', L), [{ kind: 'range', lo: 1, hi: 100 }, { kind: 'range', lo: 101, hi: 200 }, { kind: 'range', lo: 201, hi: 300 }, { kind: 'null' }]);
  assert.equal(C.planParts({ N: 1e9, NN: 1e9, LO: 1, HI: 1e9 }, 'ID', L).length, 500, 'limite de partes');
  assert.equal(C.partSql('SELECT ID FROM T', 'ID', { kind: 'range', lo: 1, hi: 9 }), 'SELECT * FROM (\nSELECT ID FROM T\n) Q WHERE Q.ID BETWEEN 1 AND 9');
  assert.equal(C.statsSql('SELECT ID FROM T', 'ID'), 'SELECT COUNT(*) AS N, COUNT(Q.ID) AS NN, MIN(Q.ID) AS LO, MAX(Q.ID) AS HI FROM (\nSELECT ID FROM T\n) Q', 'SQL comum a SQL Server e Oracle');
  assert.throws(() => C.statsSql('SELECT ID FROM T', 'id; DROP'), /inválida/);
  assert.equal(C.partSql('SELECT ID FROM T', 'ID', { kind: 'all' }), 'SELECT ID FROM T');
  assert.throws(() => C.partSql('SELECT ID FROM T', 'ID]; DROP', { kind: 'null' }), /inválida/);
  assert.throws(() => C.partSql('SELECT ID FROM T', 'ID', { kind: 'range', lo: '1 OR 1=1', hi: 2 }), /inválida/);
});

// ---------- API (SQL Server simulado) ----------
const sim = { calls: [], current: { STURMA: 5, SFREQUENCIA: null } };
db.runWorker = async (op, args, opts = {}) => {
  sim.calls.push({ op, input: args.input, password: args.password });
  const id = { server: 'SRV', database: 'BASE_TESTE', login: 'migracao', version: 'teste' };
  if (op === 'tool:lv-precheck') return { identity: id, canCreate: true, canAlter: true, canInsert: true, canSelect: true, rm: Object.fromEntries(args.input.rmTables.map((t) => [t, sim.current[t] ?? null])), src: Object.fromEntries(args.input.sourceTables.map((t) => [t, 3])) };
  if (op === 'tool:lv-dump') { fs.writeFileSync(args.input.file, 'X\r\n'); return { rows: sim.current[args.input.table] || 0 }; }
  if (op === 'tool:lv-replace') { const d = JSON.parse(fs.readFileSync(args.input.rowsFile, 'utf8')); sim.written = { ...(sim.written || {}), [args.input.table]: d }; assert.ok(args.input.allowed.includes(args.input.table)); opts.onProgress && opts.onProgress(d.rows.length, d.rows.length); return { rows: d.rows.length }; }
  // validação simulada: devolve o que recebeu (coligadas, rmEmpty, skip) para os testes conferirem a ligação com a api
  if (op === 'tool:lv-validate') return args.input.items.map((i) => (i.skip ? { label: i.label, source: i.source, error: i.skip, skipped: true }
    : i.folha ? (() => {
      const cols = args.input.coligadas;
      const b = F.build(i.folha, { zCols: zColsOf(i.folha), rmCols: rmColsOf(i.folha), coligadas: cols, rules: i.rules, rmEmpty: !!i.rmEmpty });
      const miss = i.rmEmpty ? 3 : 0;
      return { label: i.label, source: i.source, folha: true, carga: 3, falta: miss, diverge: 0, missing: miss, excluded: 0, dupKeys: 0, rmEmpty: !!i.rmEmpty, scoped: !!cols,
        keyCols: b.keyCols, compared: b.compared, warnings: b.warnings, notes: b.notes, sql: b.sql.falta, sqlDiverge: b.sql.diverge, files: { falta: null, diverge: null, txt: [] },
        byColigada: cols ? cols.map((c) => ({ coligada: c, carga: c === cols[0] ? 3 : 0, missing: i.rmEmpty && c === cols[0] ? 3 : 0, falta: i.rmEmpty && c === cols[0] ? 3 : 0, diverge: 0 })) : null };
    })()
    : { label: i.label, source: i.source, carga: 3, missing: i.rmEmpty ? 3 : 0, file: null, rmEmpty: !!i.rmEmpty, scoped: !!args.input.coligadas,
      sql: i.rmEmpty ? C.allRowsSql(i.source, args.input.coligadas) : args.input.coligadas ? C.scopeValidation(i.sql, i.source, args.input.coligadas) : i.sql,
      byColigada: args.input.coligadas ? args.input.coligadas.map((c) => ({ coligada: c, carga: c === args.input.coligadas[0] ? 3 : 0, missing: i.rmEmpty && c === args.input.coligadas[0] ? 3 : 0 })) : null }));
  if (op === 'tool:lv-keys') return { rows: [{ CODFILIAL: 3, CODPERLET: '2030', CODTURMA: 'T1', CODCOLIGADA: 7 }] };
  // colunas (só leitura): carga = layout do modelo + colunas que o modelo não usa; cópia do RM = colunas do modelo (sem os campos a mais)
  if (op === 'tool:lv-columns') return Object.fromEntries(args.input.tables.map((t) => {
    const d = C.systemOf('folha').tables.find((x) => x.table === t || x.folha.source === t);
    if (!d) return [t, []];
    return [t, t === d.table ? (sim.noRmCopy ? [] : rmColsOf(d.folha)) : zColsOf(d.folha, [{ name: 'Observação da mudança', type: 'varchar' }, { name: 'NROPENSAO', type: 'int' }])];
  }));
  throw new Error(`op inesperada ${op}`);
};
db.assertReachable = async () => {};

const base = `http://localhost:${PORT}`;
const api = async (method, url, body) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Origin: base }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => ({})) };
};
const B = '/api/tools/load-validator';
async function waitJob(id) {
  for (let i = 0; i < 1200; i++) { const j = (await api('GET', `${B}/jobs/${id}`)).json; if (j.status !== 'running') return j; await new Promise((r) => setTimeout(r, 100)); } // até 2 min (suíte inteira em paralelo + DPAPI)
  throw new Error('trabalho não terminou');
}

test('API: conexão do RM com senha DPAPI (nunca devolvida), registro na lista de ferramentas', async () => {
  const tools = (await api('GET', '/api/tools')).json;
  assert.ok(tools.some((t) => t.id === 'load-validator'));
  const bad = await api('POST', `${B}/rm`, { name: 'RM', url: 'ftp://x', user: 'u', password: 'p' });
  assert.equal(bad.status, 400);
  const c = (await api('POST', `${B}/rm`, { name: 'RM Cliente Alfa', url: RMCONN.url, user: 'integracao', password: 'senha-ficticia' })).json;
  assert.equal(c.hasPassword, true); assert.equal(c.password, undefined); assert.equal(c.passwordEnc, undefined);
  const saved = store.data.tools.loadValidator.rm.find((x) => x.id === c.id);
  assert.ok(saved.passwordEnc && !saved.passwordEnc.includes('senha-ficticia'));
  const t = (await api('POST', `${B}/rm/${c.id}/test`)).json;
  assert.equal(t.ok, true);
  const st = (await api('GET', `${B}/state`)).json;
  assert.equal(st.rm[0].passwordEnc, undefined);
  const fo = st.systems.find((s) => s.id === 'folha');
  assert.deepEqual([fo.ready, fo.usesPeriods, fo.complementReady, fo.tables.length, fo.model.length], [true, false, false, 15, 15]);
  assert.ok(fo.model.every((t) => t.fields.some((f) => f.key) && !JSON.stringify(t).includes('SELECT')), 'modelo da tela: campos e modos, sem SQL');
  assert.deepEqual([st.systems[0].usesPeriods, st.systems[0].complementReady], [true, true]);
});

const conferir = async (req) => { const r = await api('POST', `${B}/precheck`, req); assert.equal(r.status, 200, JSON.stringify(r.json)); const j = await waitJob(r.json.jobId); assert.equal(j.status, 'done', JSON.stringify(j)); return j.result.plan; };
// Cada consulta no RM é um ciclo completo antes da próxima começar: SaveRecord → GET → DeleteRecordByKey, sem sobreposição.
const sequentialCycles = (ops) => {
  const w = ops.filter((o) => o === 'SaveRecord' || o.startsWith('GET ') || o === 'DeleteRecordByKey');
  for (let i = 0; i < w.length; i += 3) if (w[i] !== 'SaveRecord' || !String(w[i + 1]).startsWith('GET ') || w[i + 2] !== 'DeleteRecordByKey') return false;
  return w.length > 0 && w.length % 3 === 0;
};

test('API: conferir (contagem no RM) → executar em partes, uma consulta por vez → RM limpo, tabela substituída, validação e resumo', async (t) => {
  fake.consultas.clear(); sim.calls.length = 0;
  // 5 linhas com IDTURMADISC 1..5 + 1 sem valor; com 2 linhas por parte: faixas 1–2, 3–4, 5–5 e a parte "sem valor" = 4 partes
  fake.rows['ZMV.SFREQUENCIA'] = [1, 2, 3, 4, 5, null].map((id, i) => ({ IDTURMADISC: id, RA: String(i), DATA: '2030-03-02', PRESENCA: 'A' }));
  const limits = { ...C.LIMITS }; C.LIMITS.rowsPerPart = 2; C.LIMITS.bigTable = 5;
  t.after(() => Object.assign(C.LIMITS, limits));
  fake.ops.length = 0;
  const conn = (await api('POST', '/api/connections', { name: 'Migração', env: 'hml', server: '192.0.2.10', auth: 'sql', user: 'migracao', password: 'senha-ficticia' })).json;
  const rmId = store.data.tools.loadValidator.rm[0].id;
  const out = fs.mkdtempSync(path.join(tmp, 'saida-'));
  const req = { system: 'educacional', rmId, connectionId: conn.id, database: 'BASE_TESTE', coligada: 7, periods: '2030', tables: ['STURMA', 'SFREQUENCIA'], outDir: out };
  assert.equal((await api('POST', `${B}/precheck`, { ...req, periods: "2030'--" })).status, 400);
  assert.equal((await api('POST', `${B}/precheck`, { ...req, tables: ['ZMIGRA_SALUNO'] })).status, 400);
  const plan = await conferir(req);
  assert.equal(plan.canExecute, true);
  assert.deepEqual(plan.tables.map((x) => [x.table, x.code, x.current, x.rmRows, x.parts]), [['STURMA', 'ZMV.STURMA', 5, 2, 1], ['SFREQUENCIA', 'ZMV.SFREQUENCIA', null, 6, 4]]);
  assert.ok(plan.warnings.some((w) => /SFREQUENCIA: tabela grande \(6 linhas\), extraída em 4 partes/.test(w)), plan.warnings.join(' | '));
  assert.equal(fake.consultas.size, 0, 'as consultas de contagem foram apagadas');
  assert.ok(sequentialCycles(fake.ops), `conferência: uma consulta por vez (${fake.ops.join(', ')})`);
  fake.ops.length = 0; fake.sentences.length = 0;
  const noAuth = await api('POST', `${B}/plans/${plan.planId}/execute`, { hash: plan.hash });
  assert.equal(noAuth.json.code, 'LV_NOT_AUTHORIZED');
  const ask = await api('POST', `${B}/plans/${plan.planId}/execute`, { hash: plan.hash, authorized: true });
  assert.equal(ask.status, 409); assert.equal(ask.json.code, 'LV_CONFIRM'); assert.match(ask.json.error, /SUBSTITUIR 2 tabela/); assert.match(ask.json.error, /5 consulta\(s\) temporária\(s\) ZMV\.\*, uma por vez/);
  const go = await api('POST', `${B}/plans/${plan.planId}/execute`, { hash: plan.hash, authorized: true, confirmed: true });
  const job = await waitJob(go.json.jobId);
  assert.equal(job.status, 'done', JSON.stringify(job.log));
  assert.equal(fake.consultas.size, 0, 'nenhuma consulta temporária ficou no RM');
  assert.deepEqual(job.result.snapshot.leftovers, []);
  assert.deepEqual(job.result.extraction.map((e) => [e.table, e.rows]), [['STURMA', 2], ['SFREQUENCIA', 6]]);
  assert.equal(fake.ops.filter((o) => o === 'GET ZMV.SFREQUENCIA').length, 4, 'SFREQUENCIA em 4 partes');
  assert.ok(sequentialCycles(fake.ops), `execução: uma consulta por vez (${fake.ops.join(', ')})`);
  assert.deepEqual(fake.sentences.filter((s) => s.includes('SFREQUENCIA')).map((s) => (s.match(/WHERE Q\.IDTURMADISC (.*)$/) || [])[1]), ['BETWEEN 1 AND 2', 'BETWEEN 3 AND 4', 'BETWEEN 5 AND 5', 'IS NULL']);
  const ops = sim.calls.map((c) => c.op);
  assert.ok(ops.includes('tool:lv-dump'), 'cópia da tabela atual antes de substituir');
  assert.equal(ops.filter((o) => o === 'tool:lv-dump').length, 1, 'só a tabela que existia é copiada');
  assert.ok(fs.existsSync(path.join(job.result.dir, 'RESUMO.txt')));
  assert.match(fs.readFileSync(path.join(job.result.dir, 'RESUMO.txt'), 'utf8'), /STURMA\s+2\s+gravada/);
  assert.equal((await api('POST', `${B}/plans/${plan.planId}/execute`, { hash: plan.hash, authorized: true, confirmed: true })).json.code, 'LV_PLAN_EXPIRED', 'plano de uso único');
  assert.ok(!fs.readdirSync(os.tmpdir()).some((f) => f.startsWith('gp-lv-') && fs.existsSync(path.join(os.tmpdir(), f, 'STURMA.json'))), 'dados do RM em trânsito apagados');
});

test('API: só validar e gerar complemento (só leitura na base, arquivos numa pasta nova)', async () => {
  const conn = store.data.connections[0];
  const out = fs.mkdtempSync(path.join(tmp, 'saida-'));
  const v = await waitJob((await api('POST', `${B}/validate`, { system: 'educacional', connectionId: conn.id, database: 'BASE_TESTE', tables: ['STURMA'], outDir: out })).json.jobId);
  assert.equal(v.status, 'done'); assert.equal(v.result.validation[0].missing, 0);
  const txtDir = fs.mkdtempSync(path.join(tmp, 'txt-'));
  const f = (fil, perlet, turma) => { const a = Array(10).fill(''); a[5] = fil; a[7] = perlet; a[8] = turma; return a.join(';'); };
  fs.writeFileSync(path.join(txtDir, 'STURMA.txt'), `${f('3', '2030', 'T1')}\r\n${f('3', '2030', 'T2')}\r\n`);
  const c = await waitJob((await api('POST', `${B}/complement`, { system: 'educacional', connectionId: conn.id, database: 'BASE_TESTE', coligada: 7, txtDir, outDir: out })).json.jobId);
  assert.equal(c.status, 'done', JSON.stringify(c));
  const row = c.result.rows.find((r) => r.table === 'STURMA');
  assert.deepEqual([row.inRm, row.txtLines, row.toLoad], [1, 2, 1]);
  assert.equal(fs.readFileSync(path.join(c.result.dir, 'STURMA.txt'), 'utf8'), `${f('3', '2030', 'T2')}\r\n`);
  assert.equal(c.result.rows.find((r) => r.table === 'SALUNO').status, 'SEM TXT');
  assert.ok(sim.calls.filter((x) => x.op === 'tool:lv-replace').length === 2, 'complemento e validação não gravam na base');
});

test('API: dados do RM mudaram depois da conferência → a tabela não é gravada (a contagem tem de bater)', async () => {
  fake.consultas.clear(); sim.calls.length = 0;
  const conn = store.data.connections[0];
  const rmId = store.data.tools.loadValidator.rm[0].id;
  const out = fs.mkdtempSync(path.join(tmp, 'saida-'));
  const plan = await conferir({ system: 'educacional', rmId, connectionId: conn.id, database: 'BASE_TESTE', coligada: 7, periods: '', tables: ['STURMA'], outDir: out });
  assert.equal(plan.tables[0].rmRows, 2);
  fake.rows['ZMV.STURMA'].push({ CODCOLIGADA: 7, CODTURMA: 'T3', NOME: 'nova' });
  try {
    const go = await api('POST', `${B}/plans/${plan.planId}/execute`, { hash: plan.hash, authorized: true, confirmed: true });
    const job = await waitJob(go.json.jobId);
    assert.match(job.result.extraction[0].status, /NÃO GRAVADA.*os dados mudaram desde a conferência/);
    assert.equal(sim.calls.filter((x) => x.op === 'tool:lv-replace').length, 0, 'nada foi gravado na base');
    assert.equal(fake.consultas.size, 0);
  } finally { fake.rows['ZMV.STURMA'].pop(); }
});

// ---------- Gravação na base: em massa (bulk) com plano B (INSERT em lotes), driver simulado ----------
function fakeDriver({ failBulk = false, foreign = false } = {}) {
  const log = []; let rows = 0;
  class Transaction { async begin() { log.push('BEGIN'); } async commit() { log.push('COMMIT'); } async rollback() { log.push('ROLLBACK'); rows = 0; } }
  class Table { constructor(name) { this.name = name; this.columns = { list: [], add: (n, t, o) => this.columns.list.push({ n, t, o }) }; this.rows = []; this.rows.add = (...v) => this.rows.push(v); } }
  class Request {
    input() { return this; }
    async batch(sql) { log.push(sql.split(' (')[0]); if (/^DROP/.test(sql)) rows = 0; }
    async query(sql) { if (/sys\.columns/.test(sql)) { return { recordset: [{ n: foreign ? 5 : 0, other: foreign ? 2 : null }] }; } if (/COUNT_BIG/.test(sql)) return { recordset: [{ n: rows }] }; log.push('INSERT'); rows += (sql.match(/\(@lv/g) || []).length; return {}; }
    async bulk(t) { log.push(`BULK ${t.name} ${t.rows.length}`); if (failBulk) throw new Error('bulk não suportado'); rows += t.rows.length; }
  }
  const h = { sql: { Transaction, Table, Request, NVarChar: (n) => ({ n }), MAX: 'MAX' }, pool: {} };
  const core = { withPool: (c, p, fn) => fn(h), identity: async () => ({ database: 'BASE' }), friendly: (e) => e.message };
  return { core, log };
}

test('base: gravação em massa por padrão e plano B (lotes) quando o bulk é recusado, sempre numa transação', async () => {
  const file = path.join(tmp, 'rows.json');
  const data = { columns: ['RA', 'NOME'], rows: Array.from({ length: 45001 }, (_, i) => [String(i), i % 7 ? `N${i}` : null]) };
  fs.writeFileSync(file, JSON.stringify(data));
  const ctx = { progress: () => {}, isCancelled: () => false };
  const conn = { database: 'BASE' };
  const ok = fakeDriver();
  const r1 = await SQLM.replace(ok.core, conn, '', { table: 'SALUNO', rowsFile: file, allowed: ['SALUNO'] }, ctx);
  assert.deepEqual([r1.rows, r1.mode], [45001, 'bulk']);
  assert.deepEqual(ok.log.filter((x) => x.startsWith('BULK')), ['BULK [dbo].[SALUNO] 20000', 'BULK [dbo].[SALUNO] 20000', 'BULK [dbo].[SALUNO] 5001'], 'blocos de 20 mil');
  assert.ok(ok.log.includes('COMMIT') && !ok.log.includes('INSERT'));
  const bad = fakeDriver({ failBulk: true });
  const r2 = await SQLM.replace(bad.core, conn, '', { table: 'SALUNO', rowsFile: file, allowed: ['SALUNO'] }, ctx);
  assert.deepEqual([r2.rows, r2.mode, r2.bulkError], [45001, 'insert', 'bulk não suportado']);
  assert.deepEqual(bad.log.slice(0, 6), ['BEGIN', 'SET XACT_ABORT ON;', 'DROP TABLE IF EXISTS [dbo].[SALUNO]', 'CREATE TABLE [dbo].[SALUNO]', 'BULK [dbo].[SALUNO] 20000', 'ROLLBACK'], 'bulk recusado: transação desfeita antes do plano B');
  assert.equal(bad.log.filter((x) => x === 'COMMIT').length, 1);
  const forced = fakeDriver();
  assert.equal((await SQLM.replace(forced.core, conn, '', { table: 'SALUNO', rowsFile: file, allowed: ['SALUNO'], forceInsert: true }, ctx)).mode, 'insert');
  assert.ok(!forced.log.some((x) => x.startsWith('BULK')));
  await assert.rejects(SQLM.replace(ok.core, conn, '', { table: 'SALUNO', rowsFile: file, allowed: ['SALUNO'] }, { progress: () => {}, isCancelled: () => true }), /Cancelado/);
  await assert.rejects(SQLM.replace(ok.core, conn, '', { table: 'ZMIGRA_X', rowsFile: file, allowed: ['SALUNO'] }, ctx), /fora da lista/);
  // tabela com o mesmo nome que não é cópia da ferramenta (coluna que não é NVARCHAR): nada é apagado
  const foreign = fakeDriver({ foreign: true });
  await assert.rejects(SQLM.replace(foreign.core, conn, '', { table: 'SALUNO', rowsFile: file, allowed: ['SALUNO'] }, ctx), /não é uma cópia desta ferramenta/);
  assert.ok(!foreign.log.some((l) => /^DROP/.test(l)), 'não chegou ao DROP');
  assert.ok(foreign.log.includes('ROLLBACK'));
});

test('RM: a lista de consultas pede só as ZMV.* (leve para o RM.Host) e OutOfMemory do RM ganha orientação', async () => {
  fake.consultas.clear(); fake.filters.length = 0;
  fake.consultas.set('CLIENTE.01', { code: 'CLIENTE.01', title: 'Consulta do cliente', sentence: 'SELECT 1', user: 'outra.pessoa' });
  fake.consultas.set('ZMV.SOBRA', { code: 'ZMV.SOBRA', title: `${C.MARKER} X`, sentence: 'SELECT 1', user: 'integracao' });
  const snap = [...(await RM.snapshot(RMCONN))];
  assert.equal(fake.filters[0], "GCONSSQL.CODCOLIGADA = 0 AND GCONSSQL.CODSENTENCA LIKE 'ZMV.%'");
  assert.deepEqual(snap.map((k) => k.split('|')[2]), ['ZMV.SOBRA'], 'consultas do cliente nem são lidas');
  fake.consultas.clear();
  // erro real visto em 06/11/2026 (SOAP Fault do RM.Host sem memória)
  const http = require('http');
  const srv = http.createServer((q, s) => { s.writeHead(200); s.end('<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><s:Fault><faultcode>a:InternalServiceFault</faultcode><faultstring>Ocorreu um erro ao efetuar a leitura da visão: Exception of type \'System.OutOfMemoryException\' was thrown.</faultstring></s:Fault></s:Body></s:Envelope>'); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    await assert.rejects(RM.snapshot({ ...RMCONN, url: `http://127.0.0.1:${srv.address().port}` }), /OutOfMemoryException.*SEM MEMÓRIA\. Nada foi feito pela ferramenta/);
  } finally { srv.close(); }
});

// ---------- Folha (sistema P do RM): modelo gerado do "SQL - VERIFICA DIFERENÇA ENTRE RM E ORIGEM" ----------
// Sintaxe que só existe no SQL Server: nada disso pode ir ao RM pela Folha nem pela contagem/partes (RM pode ser Oracle).
const SQLSERVER_ONLY = /COUNT_BIG|\[|\)\s+AS\s+Q\b|CONVERT\(|\bTOP\s|ISNULL\(|GETDATE\(/i;

test('Folha: 15 tabelas, modelo estruturado (chave do RM + campos), coligada filtrada e SQL do RM neutro (SQL Server/Oracle)', () => {
  const s = C.systemOf('folha');
  assert.equal(s.codSistema, 'P');
  assert.deepEqual(s.tables.map((t) => t.table), ['PFUNC', 'PFDEPEND', 'PFUFERIAS', 'PFUFERIASPER', 'PFUFERIASRECIBO', 'PFUFERIASVERBAS', 'PFHSTSAL', 'PFHSTFCO', 'PFHSTSEC', 'PFHSTSIT', 'PFHSTCSD', 'PFHSTNDP', 'PFHSTAFT', 'PFPERFF', 'PFFINANC']);
  assert.deepEqual(s.complement, []);
  const codes = s.tables.map((t) => C.consultaCode(t.table));
  assert.equal(new Set(codes).size, codes.length);
  for (const t of s.tables) {
    const sql = C.renderRm(t, { coligada: 7, periods: '' });
    assert.match(sql, /\nWHERE CODCOLIGADA = 7$/, `${t.table}: coligada filtrada`);
    const cols = C.outputColumns(sql);
    assert.equal(new Set(cols).size, cols.length, t.table);
    assert.doesNotMatch(sql, SQLSERVER_ONLY, `${t.table}: consulta do RM com sintaxe só de SQL Server`);
    assert.deepEqual(cols, t.folha.fields.map((f) => f.rm), `${t.table}: o RM traz exatamente os campos comparados`);
    assert.deepEqual(t.validations.map((v) => [v.label, v.source, v.folha]), [[t.table, t.folha.source, true]]);
    assert.deepEqual(t.folha.fields.slice(0, 2).map((f) => [f.rm, f.key]), [['CODCOLIGADA', true], ['CHAPA', true]], `${t.table}: coligada e chapa são chave`);
    // a chave do cadastro (PFUNC) é a própria pessoa; nas outras, há chave além de coligada/chapa (separa FALTA × DIVERGE)
    assert.ok(t.folha.fields.filter((f) => f.key).length >= (t.table === 'PFUNC' ? 2 : 3), `${t.table}: chave além de coligada/chapa (separa FALTA × DIVERGE)`);
    const col = C.partColumnOf(s, t.table);
    if (col) {
      assert.ok(cols.includes(col), `${t.table}: coluna de divisão ${col}`);
      assert.doesNotMatch(C.statsSql(sql, col), SQLSERVER_ONLY);
      assert.doesNotMatch(C.partSql(sql, col, { kind: 'range', lo: 2020, hi: 2021 }), SQLSERVER_ONLY);
      assert.doesNotMatch(C.partSql(sql, col, { kind: 'null' }), SQLSERVER_ONLY);
    } else assert.doesNotMatch(C.statsSql(sql, null), SQLSERVER_ONLY);
  }
  const by = (t) => s.tables.find((x) => x.table === t).folha;
  assert.equal(by('PFHSTNDP').source, 'ZMIGRA_PFHSTNDEP', 'PFHSTNDP agora é validada (carga ZMIGRA_PFHSTNDEP)');
  assert.deepEqual(by('PFHSTSAL').fields.filter((f) => f.key).map((f) => f.rm), ['CODCOLIGADA', 'CHAPA', 'DTMUDANCA', 'NROSALARIO']);
  assert.deepEqual(by('PFFINANC').fields.filter((f) => f.key).map((f) => f.rm), ['CODCOLIGADA', 'CHAPA', 'ANOCOMP', 'MESCOMP', 'NROPERIODO', 'CODEVENTO']);
  assert.deepEqual(by('PFHSTSIT').fields.filter((f) => f.key).map((f) => f.rm), ['CODCOLIGADA', 'CHAPA', 'DATAMUDANCA', 'NOVASITUACAO'], 'mesmo dia, duas situações: o RM soma 1 minuto');
  assert.deepEqual([C.partColumnOf(s, 'PFFINANC'), C.partColumnOf(s, 'PFPERFF'), C.partColumnOf(s, 'PFHSTSAL')], ['ANOCOMP', 'ANOCOMP', null]);
});

// colunas como a base devolve (sys.columns): a carga no layout do TXT + CODCOLIGADA; a cópia do RM em NVARCHAR
const zColsOf = (def, extra = []) => [{ name: 'CODCOLIGADA', type: 'nvarchar' }, ...def.fields.filter((f) => f.rm !== 'CODCOLIGADA').map((f) => ({ name: f.src, type: f.kind === 'int' ? 'int' : 'varchar' })), ...extra];
const rmColsOf = (def) => def.fields.map((f) => ({ name: f.rm, type: 'nvarchar' }));
const folhaDef = (t) => C.systemOf('folha').tables.find((x) => x.table === t).folha;

test('Folha: FALTA × DIVERGE montados do modelo — só leitura, chave × valores, vazio = 0 em valores, datas pelo dia', () => {
  for (const t of C.systemOf('folha').tables) {
    const b = F.build(t.folha, { zCols: zColsOf(t.folha), rmCols: rmColsOf(t.folha), coligadas: [1, 2] });
    assert.equal(b.error, undefined, `${t.table}: ${b.error}`);
    for (const [k, q] of Object.entries(b.sql)) if (q) assert.ok(checkReadOnly(q).ok, `${t.table}.${k}`);
    assert.match(b.sql.falta, /WHERE NOT EXISTS \(SELECT 1 FROM R WHERE R\.\[LV~K1\] = Z\.\[LV~K1\] AND /, t.table);
    assert.match(b.sql.carga, /TRY_CAST\(Z0\.\[CODCOLIGADA\] AS INT\) IN \(1, 2\)/);
    assert.deepEqual(b.keyCols, t.folha.fields.filter((f) => f.key).map((f) => f.rm));
    assert.equal(b.txt.columns.includes('CODCOLIGADA'), false, 'TXT sem CODCOLIGADA (layout do Hop)');
    assert.equal(b.txt.pending, null);
  }
  const fin = F.build(folhaDef('PFFINANC'), { zCols: zColsOf(folhaDef('PFFINANC')), rmCols: rmColsOf(folhaDef('PFFINANC')), coligadas: [1] });
  assert.doesNotMatch(fin.sql.diverge, /CROSS APPLY|TOP 1/, 'sem laço por linha: a cópia do RM não tem índice');
  assert.match(fin.sql.diverge, /G AS \(SELECT DISTINCT [\s\S]*ROW_NUMBER\(\) OVER \(PARTITION BY [\s\S]*WHERE P\.\[LV~N\] = 1 AND P\.\[LV~S\] > 0/, 'melhor linha do RM por combinação, em conjunto');
  assert.match(fin.sql.diverge, /ABS\(ISNULL\(Z\.\[LV~V\d+\], 0\) - ISNULL\(R\.\[LV~V\d+\], 0\)\) <= 0\.000001/, 'valores: vazio = 0, sem ruído de ponto flutuante');
  assert.match(fin.sql.diverge, /AS \[RM VALOR\]/, 'valor do RM ao lado');
  assert.match(fin.sql.falta, /CASE WHEN SUBSTRING\(/, 'data texto: ISO (RM) ou ddmmaaaa (carga) → dia');
  assert.match(fin.sql.falta, /ORDER BY Z\.\[LV~COL\], Z\.\[CHAPA\], Z\.\[Ano de Competência\]/, 'ordem do pipeline do Hop');
  // RM sem linhas: toda a carga é FALTA, sem comparar e sem DIVERGE
  const empty = F.build(folhaDef('PFHSTSAL'), { zCols: zColsOf(folhaDef('PFHSTSAL')), coligadas: [2], rmEmpty: true });
  assert.doesNotMatch(empty.sql.falta, /NOT EXISTS/); assert.equal(empty.sql.diverge, null);
});

test('Folha: colunas tolerantes (acento/caixa), carga sem CODCOLIGADA, cópia antiga do RM e erros claros', () => {
  const rec = folhaDef('PFUFERIASRECIBO');
  const z = zColsOf(rec).map((c) => (c.name === 'Valor Líquido do Recibo de Férias' ? { ...c, name: 'Valor Líquido do Recibo de Fêrias' } : c.name === 'CHAPA' ? { ...c, name: 'Chapa' } : c));
  const b = F.build(rec, { zCols: z, rmCols: rmColsOf(rec), coligadas: [1] });
  assert.equal(b.error, undefined);
  assert.ok(b.compared.includes('LIQUIDO'), 'o erro de digitação do layout ("Fêrias") não derruba a validação');
  assert.ok(b.notes.some((n) => /Fêrias/.test(n)));
  // carga sem CODCOLIGADA: uma coligada só (literal validado)
  const sal = folhaDef('PFHSTSAL');
  const noCol = zColsOf(sal).filter((c) => c.name !== 'CODCOLIGADA');
  assert.match(F.build(sal, { zCols: noCol, rmCols: rmColsOf(sal), coligadas: [1, 2] }).error, /não tem a coluna CODCOLIGADA: informe UMA coligada/);
  const one = F.build(sal, { zCols: noCol, rmCols: rmColsOf(sal), coligadas: [5] });
  assert.match(one.sql.falta, /CAST\(5 AS INT\) AS \[LV~COL\]/);
  assert.equal(one.txt.columns.length, noCol.length);
  // cópia do RM sem NROSALARIO (extraída antes desta versão): compara sem ela e avisa
  const old = F.build(sal, { zCols: zColsOf(sal), rmCols: rmColsOf(sal).filter((c) => c.name !== 'NROSALARIO'), coligadas: [1] });
  assert.deepEqual(old.keyCols, ['CODCOLIGADA', 'CHAPA', 'DTMUDANCA']);
  assert.ok(old.warnings.some((w) => /não tem NROSALARIO \(chave\)/.test(w)));
  assert.match(F.build(sal, { zCols: zColsOf(sal).filter((c) => c.name !== 'Data de mudança (ddmmaaaa hh:mm:ss)'), rmCols: rmColsOf(sal), coligadas: [1] }).error, /não tem a\(s\) coluna\(s\) da chave/);
  assert.match(F.build(sal, { zCols: zColsOf(sal), rmCols: [], coligadas: [1] }).error, /cópia do RM \(dbo\.PFHSTSAL\) não existe/);
  assert.match(F.build(sal, { zCols: [], rmCols: rmColsOf(sal), coligadas: [1] }).error, /não existe na base/);
  // nome de coluna com "]" e aspas não escapa do SQL
  const evil = F.build(sal, { zCols: [...zColsOf(sal), { name: "x]; DROP TABLE PFHSTSAL --'", type: 'varchar' }], rmCols: rmColsOf(sal), coligadas: [1] });
  assert.ok(checkReadOnly(evil.sql.falta).ok); assert.ok(evil.sql.falta.includes("[x]]; DROP TABLE PFHSTSAL --']"));
});

test('Folha: regras por base — modos por campo, tolerância, zeros à esquerda, não comparar e linhas ignoradas; entrada inválida recusada', () => {
  const tables = C.systemOf('folha').tables;
  const r = F.cleanRules({ tables: {
    PFHSTFCO: { fields: { CODFUNCAO: { mode: 'ignorar' }, MOTIVO: { mode: 'exato' } } },
    PFFINANC: { fields: { VALOR: { mode: 'tolerancia', tol: '0,01' }, CODEVENTO: { mode: 'zeros' } }, exclude: [{ field: 'CODEVENTO', values: '0005, 0041 ,0005' }] },
    NAOEXISTE: { fields: { X: { mode: 'ignorar' } } } } }, tables);
  assert.deepEqual(r, { tables: { PFHSTFCO: { fields: { CODFUNCAO: { mode: 'ignorar' } } }, PFFINANC: { fields: { VALOR: { mode: 'tolerancia', tol: 0.01 }, CODEVENTO: { mode: 'zeros' } }, exclude: [{ field: 'CODEVENTO', values: ['0005', '0041'] }] } } }, 'só o que difere do padrão');
  for (const [bad, re] of [
    [{ PFHSTFCO: { fields: { DTMUDANCA: { mode: 'ignorar' } } } }, /não se aplica/],
    [{ PFFINANC: { fields: { CODEVENTO: { mode: 'tolerancia', tol: 1 } } } }, /não se aplica/],
    [{ PFFINANC: { fields: { VALOR: { mode: 'tolerancia', tol: 'x' } } } }, /tolerância/],
    [{ PFFINANC: { exclude: [{ field: 'CODEVENTO', values: ["1'); DROP TABLE X --"] }] } }, /inválido para exclusão/],
    [{ PFFINANC: { exclude: [{ field: 'NAO', values: ['1'] }] } }, /campo de exclusão desconhecido/],
  ]) assert.throws(() => F.cleanRules({ tables: bad }, tables), re);
  const fco = F.build(folhaDef('PFHSTFCO'), { zCols: zColsOf(folhaDef('PFHSTFCO')), rmCols: rmColsOf(folhaDef('PFHSTFCO')), coligadas: [1], rules: r });
  assert.deepEqual(fco.compared, ['MOTIVO'], 'CODFUNCAO não comparado');
  const fin = F.build(folhaDef('PFFINANC'), { zCols: zColsOf(folhaDef('PFFINANC')), rmCols: rmColsOf(folhaDef('PFFINANC')), coligadas: [1], rules: r });
  assert.match(fin.sql.diverge, /<= 0\.01\b/);
  assert.match(fin.sql.falta, /PATINDEX\(N'%\[\^0\]%'/, 'zeros à esquerda ignorados na chave de texto');
  assert.match(fin.sql.falta, /IS NULL OR [\s\S]* NOT IN \(N'0005', N'0041'\)\)/, 'linhas ignoradas (nulo nunca é ignorado)');
  assert.ok(checkReadOnly(fin.sql.excluded).ok);
  assert.deepEqual(F.describeRules(folhaDef('PFFINANC'), r), ['CODEVENTO: ignorar zeros à esquerda', 'VALOR: tolerância 0,01', 'ignora CODEVENTO em 0005, 0041']);
});

test('Folha: campos a mais por base — validados, na consulta do RM (neutra) e na comparação; ausentes viram aviso; nunca chave', () => {
  const tabs = C.systemOf('folha').tables;
  const fin = folhaDef('PFFINANC');
  const r = F.cleanRules({ tables: { PFFINANC: { extra: [{ rm: 'hora', src: 'Hora', kind: 'text' }, { rm: 'CODORIGEM', src: 'Origem do Movimento', kind: 'int' }, { rm: '', src: '' }],
    fields: { HORA: { mode: 'zeros' } }, exclude: [{ field: 'CODORIGEM', values: '9' }] } } }, tabs);
  assert.deepEqual(r.tables.PFFINANC.extra, [{ rm: 'HORA', src: 'Hora', kind: 'text' }, { rm: 'CODORIGEM', src: 'Origem do Movimento', kind: 'int' }], 'caixa alta; linha vazia ignorada');
  assert.deepEqual(r.tables.PFFINANC.fields, { HORA: { mode: 'zeros' } });
  assert.deepEqual(F.describeRules(fin, r).slice(0, 2), ['+ HORA × carga “Hora” (texto)', '+ CODORIGEM × carga “Origem do Movimento” (inteiro)']);
  // consulta do RM: o modelo sozinho continua igual; com os campos a mais, só acrescenta colunas (SQL comum, passa na trava)
  for (const t of tabs) assert.equal(F.rmSqlOf(t.table, t.folha.fields), t.rmSql, t.table);
  const sql = C.renderRm({ table: 'PFFINANC', rmSql: F.rmSqlOf('PFFINANC', F.withExtra(fin, r).fields) }, { coligada: 3 });
  assert.match(sql, /  VALORORIGINAL,\n  HORA,\n  CODORIGEM\nFROM PFFINANC\nWHERE CODCOLIGADA = 3$/);
  assert.equal(F.withExtra(fin, { tables: {} }), fin, 'sem regra = o próprio modelo');
  // comparação: entra como valor; FALTA × DIVERGE pela mesma chave
  const z = zColsOf(fin, [{ name: 'Hora', type: 'varchar' }, { name: 'Origem do Movimento', type: 'int' }]);
  const b = F.build(fin, { zCols: z, rmCols: [...rmColsOf(fin), { name: 'HORA', type: 'nvarchar' }, { name: 'CODORIGEM', type: 'nvarchar' }], coligadas: [1], rules: r });
  assert.deepEqual(b.keyCols, ['CODCOLIGADA', 'CHAPA', 'ANOCOMP', 'MESCOMP', 'NROPERIODO', 'CODEVENTO'], 'campo a mais nunca é chave');
  assert.ok(b.compared.includes('HORA (ignorar zeros à esquerda)') && b.compared.includes('CODORIGEM'), b.compared.join(', '));
  assert.match(b.sql.diverge, /AS \[RM HORA\][\s\S]*AS \[RM CODORIGEM\]/);
  assert.match(b.sql.falta, /\[Origem do Movimento\][\s\S]*NOT IN \(N'9'\)/, 'exclusão pelo campo a mais');
  for (const s of Object.values(b.sql).filter(Boolean)) assert.ok(checkReadOnly(s).ok);
  // cópia do RM antiga (sem a coluna) e carga sem a coluna: aviso, sem erro
  const old = F.build(fin, { zCols: z, rmCols: rmColsOf(fin), coligadas: [1], rules: r });
  assert.ok(old.warnings.some((w) => /a cópia do RM não tem HORA: campo não comparado — extraia a tabela do RM de novo/.test(w)), old.warnings.join(' | '));
  const noZ = F.build(fin, { zCols: zColsOf(fin), rmCols: rmColsOf(fin), coligadas: [1], rules: r });
  assert.ok(noZ.warnings.some((w) => /coluna “Hora” não existe na carga/.test(w)), noZ.warnings.join(' | '));
  // entrada inválida: nome do RM fora do padrão (nunca SQL), carga com colchete, tipo, repetido, já do modelo, limite
  const bad = (extra) => () => F.cleanRules({ tables: { PFFINANC: { extra } } }, tabs);
  assert.throws(bad([{ rm: 'HORA FROM X--', src: 'Hora', kind: 'text' }]), /coluna do RM “HORA FROM X--” inválida/);
  assert.throws(bad([{ rm: '1HORA', src: 'Hora', kind: 'text' }]), /inválida/);
  assert.throws(bad([{ rm: 'HORA', src: 'x]; DROP TABLE y', kind: 'text' }]), /informe a coluna da carga/);
  assert.throws(bad([{ rm: 'HORA', src: 'Hora', kind: 'xml' }]), /escolha o tipo/);
  assert.throws(bad([{ rm: 'VALOR', src: 'Valor', kind: 'num' }]), /VALOR já faz parte do modelo/);
  assert.throws(bad([{ rm: 'HORA', src: 'Hora', kind: 'text' }, { rm: 'HORA', src: 'Hora 2', kind: 'text' }]), /repetido/);
  assert.throws(bad(Array.from({ length: 16 }, (_, i) => ({ rm: `C${i}`, src: `c${i}`, kind: 'text' }))), /no máximo 15 campos a mais/);
  assert.throws(() => F.cleanRules({ tables: { PFFINANC: { extra: [{ rm: 'HORA', src: 'Hora', kind: 'text' }], fields: { HORA: { mode: 'tolerancia', tol: 1 } } } } }, tabs), /não se aplica/, 'modos pelo tipo do campo a mais');
});

test('Folha: escopo da migração — condições validadas, consulta do RM neutra, classificação só com as colunas na cópia', () => {
  const tabs = C.systemOf('folha').tables; const fin = folhaDef('PFFINANC');
  const one = (c) => F.cleanRules({ scope: [c] }, tabs);
  const r = one({ field: 'RECCREATEDBY', op: 'em', values: ' migra.um , MIGRA.UM, dominio\\ana ' });
  assert.deepEqual(r, { tables: {}, scope: [{ field: 'RECCREATEDBY', op: 'em', values: ['migra.um', 'dominio\\ana'] }] }, 'sem repetir (sem caixa)');
  assert.equal(F.describeScope(r), 'RECCREATEDBY é um destes migra.um, dominio\\ana');
  assert.deepEqual(F.cleanRules({ scope: [{ field: 'RECCREATEDBY', op: 'em', values: '' }] }, tabs), { tables: {} }, 'condição vazia = sem escopo');
  for (const bad of [{ field: 'NOME', op: 'em', values: 'x' }, { field: 'constructor', op: 'em', values: 'x' }, { field: 'RECCREATEDBY', op: 'toString', values: 'x' }, { field: 'RECCREATEDBY', op: 'ate', values: '01/01/2026' },
    { field: 'RECCREATEDON', op: 'ate', values: '31/02/2026' }, { field: 'RECCREATEDBY', op: 'em', values: ["x') OR 1=1--"] }]) assert.throws(() => one(bad), (e) => e.code === 'LV_RULES_INVALID', JSON.stringify(bad));
  // consulta do RM: só SELECT, com as colunas de quem criou/alterou; sem escopo é a do modelo
  assert.deepEqual(F.scopeCols({ tables: {} }), []);
  const rm = F.rmSqlOf('PFFINANC', fin.fields, F.scopeCols(r));
  assert.match(rm, /VALORORIGINAL,\n  RECCREATEDBY,\n  RECMODIFIEDBY\nFROM PFFINANC\nWHERE CODCOLIGADA = \{\{CODCOLIGADA\}\}$/);
  assert.ok(!SQLSERVER_ONLY.test(rm) && !/migra/i.test(rm), 'comum a SQL Server e Oracle; o usuário do filtro não vai ao RM');
  const z = zColsOf(fin);
  const plain = F.build(fin, { zCols: z, rmCols: rmColsOf(fin), coligadas: [1] });
  const lack = F.build(fin, { zCols: z, rmCols: rmColsOf(fin), coligadas: [1], rules: r });
  assert.equal(lack.owner, false); assert.equal(lack.sql.falta, plain.sql.falta); assert.equal(lack.sql.diverge, plain.sql.diverge); assert.match(lack.warnings.join(), /RECCREATEDBY.*não foi aplicado/);
  const on = F.build(fin, { zCols: z, rmCols: [...rmColsOf(fin), { name: 'RECCREATEDBY', type: 'nvarchar' }], coligadas: [1], rules: r });
  assert.equal(on.owner, true); assert.match(on.sql.falta, /IN \(N'MIGRA\.UM', N'DOMINIO\\ANA'\)/); assert.match(on.sql.falta, /\[LV~C\]/); assert.match(on.sql.diverge, /\[RM RECCREATEDBY\]/);
  const dt = F.build(fin, { zCols: z, rmCols: [...rmColsOf(fin), { name: 'RECCREATEDON', type: 'nvarchar' }], coligadas: [1], rules: one({ field: 'RECCREATEDON', op: 'ate', values: '30/09/2026' }) });
  assert.match(dt.sql.falta, /<= CONVERT\(DATE, N'20260930', 112\)/);
  assert.equal(F.build(fin, { zCols: z, coligadas: [1], rmEmpty: true, rules: r }).owner, false, 'RM sem linhas: tudo é FALTA');
});

test('API Folha: escopo da migração salvo por base, entra na consulta do RM ao Conferir e some ao voltar ao padrão', async (t) => {
  t.after(() => api('PUT', `${B}/folha/rules`, { database: 'BASE_TESTE', rules: { tables: {} } }));
  const scope = [{ field: 'RECCREATEDBY', op: 'em', values: 'usuario.migracao' }];
  const put = await api('PUT', `${B}/folha/rules`, { database: 'BASE_TESTE', rules: { tables: {}, scope } });
  assert.equal(put.status, 200, JSON.stringify(put.json)); assert.deepEqual(put.json.rules.scope, [{ ...scope[0], values: ['usuario.migracao'] }]);
  assert.equal((await api('PUT', `${B}/folha/rules`, { database: 'BASE_TESTE', rules: { scope: [{ field: 'X; DROP', op: 'em', values: 'a' }] } })).status, 400);
  const conn = store.data.connections[0];
  const sq = await api('POST', `${B}/folha/sql`, { connectionId: conn.id, database: 'BASE_TESTE', table: 'PFHSTSAL', coligadas: '7' });
  assert.equal(sq.status, 200, JSON.stringify(sq.json)); assert.match(sq.json.sql.rm, /RECCREATEDBY,\s+RECMODIFIEDBY\s+FROM PFHSTSAL/); assert.match(sq.json.text, /escopo: .*usuario\.migracao/);
  const back = await api('PUT', `${B}/folha/rules`, { database: 'BASE_TESTE', rules: { tables: {} } });
  assert.equal(back.json.rules.scope, undefined);
});

test('Folha: leitura em fluxo não perde linha — driver que descarta na pausa nunca é pausado; leitura incompleta é erro', async () => {
  const { EventEmitter } = require('events'); const { streamRows } = require('../src/tools/load-validator/sql');
  // imita o msnodesqlv8: linha que chega com a leitura pausada some
  const fake = (n, sent) => { const r = new EventEmitter(); r.paused = false; r.pause = () => { r.paused = true; }; r.resume = () => { r.paused = false; };
    r.query = () => setImmediate(() => { r.emit('recordset', [{ name: 'A' }]); for (let i = 0; i < n; i++) if (!r.paused) r.emit('row', [i]); r.emit('done', { rowsAffected: sent }); }); return r; };
  const full = new Map([['csv', Object.assign(new EventEmitter(), { writableNeedDrain: true })]]); // disco atrasado
  assert.equal((await streamRows(fake(50, []), 'x', () => {}, full)).rows, 50);
  await assert.rejects(streamRows(fake(50, [50]), 'x', () => {}, new Map([['csv', Object.assign(new EventEmitter(), { writableNeedDrain: true })]]), null, true), /leitura incompleta da base \(1 de 50/);
  assert.equal((await streamRows(fake(3, [3]), 'x', () => {}, new Map(), null, true)).rows, 3);
});

test('Folha: TXT no layout do Hop — Double do Java, aspas só quando precisa, CRLF, nome por coligada', () => {
  assert.deepEqual(['0', 1, 3304.8, 0.0005, 12345678.9, -2, 1e-7].map(F.javaDouble), ['0.0', '1.0', '3304.8', '5.0E-4', '1.23456789E7', '-2.0', '1.0E-7']);
  assert.deepEqual(F.txtLine([' 0001 ', 12, 3304.8, null, 'a;b', 'o "x" y'], ['text', 'int', 'double', 'text', 'text', 'text']), { line: '0001;12;3304.8;;"a;b";"o ""x"" y"\r\n', enclosed: 2 });
  assert.deepEqual(F.txtName('ZMIGRA_PFHSTNDEP', 3), { folder: 'COL_3', file: 'PFHSTNDEP_COL_3.txt' });
  assert.throws(() => F.txtName('X;DROP', 1), /inválida/);
  assert.equal(F.txtType('date'), null, 'data sem conversão conferida: TXT fica pendente');
});

test('API Folha: conferir → executar no sistema P, uma consulta por vez, PFFINANC em partes por ANOCOMP, sem complemento', async (t) => {
  fake.consultas.clear(); fake.ops.length = 0; fake.urls.length = 0; sim.calls.length = 0;
  fake.rows['ZMV.PFFINANC'] = [2021, 2022, 2023, 2024, 2025].flatMap((ano) => [1, 2].map((m) => ({ CODCOLIGADA: 7, CHAPA: '0001', ANOCOMP: ano, MESCOMP: m, NROPERIODO: 1, CODEVENTO: '001', DTPAGTO: `${ano}-0${m}-05 00:00:00`, REF: 30, VALOR: 1234.5, VALORORIGINAL: 1234.5 })));
  // 1ª linha com NRODEPENDSALFAM nulo: o RM real deixa o campo fora do JSON — a coluna não pode sumir da cópia
  fake.rows['ZMV.PFHSTNDP'] = [{ CODCOLIGADA: 7, CHAPA: '0001', DTMUDANCA: '2024-01-01 00:00:00', NRODEPENDIRRF: 1, NRODEPENDSALFAM: null }, { CODCOLIGADA: 7, CHAPA: '0002', DTMUDANCA: '2024-02-01 00:00:00', NRODEPENDIRRF: 0, NRODEPENDSALFAM: 2 }];
  const limits = { ...C.LIMITS }; C.LIMITS.rowsPerPart = 4;
  t.after(() => Object.assign(C.LIMITS, limits));
  const conn = store.data.connections[0];
  const rmId = store.data.tools.loadValidator.rm[0].id;
  const out = fs.mkdtempSync(path.join(tmp, 'saida-'));
  const plan = await conferir({ system: 'folha', rmId, connectionId: conn.id, database: 'BASE_TESTE', coligada: 7, periods: '', tables: ['PFHSTNDP', 'PFFINANC'], outDir: out });
  assert.deepEqual(plan.tables.map((x) => [x.table, x.rmRows, x.parts]), [['PFHSTNDP', 2, 1], ['PFFINANC', 10, 3]]);
  assert.ok(!plan.warnings.some((w) => /não tem consulta de validação/.test(w)), plan.warnings.join(' | '));
  assert.deepEqual(plan.tables.map((x) => x.validations.map((v) => v.source)), [['ZMIGRA_PFHSTNDEP'], ['ZMIGRA_PFFINANC']]);
  assert.ok(fake.urls.every((u) => /\/0\/P\?context=CODCOLIGADA%3D7$/.test(u)), `sistema P e coligada 7: ${fake.urls.join(' ')}`);
  fake.ops.length = 0; fake.sentences.length = 0;
  const go = await api('POST', `${B}/plans/${plan.planId}/execute`, { hash: plan.hash, authorized: true, confirmed: true });
  const job = await waitJob(go.json.jobId);
  assert.equal(job.status, 'done', JSON.stringify(job.log));
  assert.deepEqual(job.result.extraction.map((e) => [e.table, e.rows]), [['PFHSTNDP', 2], ['PFFINANC', 10]]);
  { // colunas da cópia = as da consulta (na ordem), mesmo com o campo fora do JSON na 1ª linha; ausente = NULL
    const w = sim.written.PFHSTNDP; const at = w.columns.indexOf('NRODEPENDSALFAM');
    assert.ok(at >= 0, `coluna mantida: ${w.columns.join(', ')}`);
    assert.deepEqual(w.rows.map((r) => r[at]), [null, '2']);
    assert.equal(w.columns[0].toUpperCase(), 'CODCOLIGADA');
  }
  assert.ok(sequentialCycles(fake.ops), `uma consulta por vez (${fake.ops.join(', ')})`);
  assert.deepEqual(fake.sentences.filter((s) => s.includes('FROM PFFINANC')).map((s) => (s.match(/WHERE Q\.ANOCOMP (.*)$/) || [])[1]), ['BETWEEN 2021 AND 2022', 'BETWEEN 2023 AND 2024', 'BETWEEN 2025 AND 2025']);
  assert.equal(fake.consultas.size, 0, 'nada sobrou no RM');
  assert.deepEqual(job.result.validation.map((v) => [v.label, v.folha]), [['PFHSTNDP', true], ['PFFINANC', true]], 'todas as tabelas da Folha são validadas');
  const val = sim.calls.find((c) => c.op === 'tool:lv-validate').input;
  assert.ok(val.items.every((i) => i.folha && i.dir === job.result.dir && !i.sql), 'a Folha vai ao worker como modelo (sem SQL pronto)');
  const comp = await api('POST', `${B}/complement`, { system: 'folha', connectionId: conn.id, database: 'BASE_TESTE', coligada: 7, txtDir: out, outDir: out });
  assert.equal(comp.json.code, 'LV_NO_COMPLEMENT');
});

test('API Folha: campos a mais — colunas detectadas (só leitura), SQL visível sem salvar, e o campo salvo entra na consulta do RM ao Conferir', async (t) => {
  fake.consultas.clear(); fake.ops.length = 0; fake.sentences.length = 0; sim.calls.length = 0;
  t.after(async () => { sim.noRmCopy = false; await api('PUT', `${B}/folha/rules`, { database: 'BASE_TESTE', rules: { tables: {} } }); });
  const conn = store.data.connections[0];
  const rmId = store.data.tools.loadValidator.rm[0].id;
  // colunas: as que o modelo não usa aparecem livres, com sugestão de coluna do RM e tipo
  const cols = await api('POST', `${B}/folha/columns`, { connectionId: conn.id, database: 'BASE_TESTE', table: 'PFHSTNDP' });
  assert.equal(cols.status, 200, JSON.stringify(cols.json));
  assert.equal(cols.json.rmCopy, true);
  const free = Object.fromEntries(cols.json.zCols.filter((c) => !c.used).map((c) => [c.name, c.suggest]));
  assert.deepEqual(free.NROPENSAO, { rm: 'NROPENSAO', kind: 'int' });
  assert.equal(free['Observação da mudança'].kind, 'text');
  assert.ok(cols.json.zCols.some((c) => c.used && c.name === 'Número de dep. que incidem no IRRF'), 'campos do modelo marcados como usados');
  assert.equal(sim.calls.find((c) => c.op === 'tool:lv-columns').input.tables.join(), 'ZMIGRA_PFHSTNDEP,PFHSTNDP');
  assert.equal((await api('POST', `${B}/folha/columns`, { connectionId: conn.id, database: 'BASE_TESTE', table: 'PFXYZ; DROP' })).status, 400);
  // SQL com regras da tela (não salvas): o campo a mais aparece na consulta do RM e no DIVERGE; tudo passa na trava de SELECT
  const extra = [{ rm: 'NROPENSAO', src: 'NROPENSAO', kind: 'int' }];
  const sq = await api('POST', `${B}/folha/sql`, { connectionId: conn.id, database: 'BASE_TESTE', table: 'PFHSTNDP', coligadas: '7', rules: { tables: { PFHSTNDP: { extra } } } });
  assert.equal(sq.status, 200, JSON.stringify(sq.json));
  assert.match(sq.json.text, /-- 1\. Consulta no RM[^\n]*\n[\s\S]*NROPENSAO[\s\S]*-- 2\. FALTA[\s\S]*-- 3\. DIVERGE/);
  assert.match(sq.json.sql.rm, /NROPENSAO[\s\S]*FROM PFHSTNDP\s+WHERE CODCOLIGADA = 7/);
  assert.match(sq.json.sql.diverge, /NROPENSAO/);
  assert.ok(sq.json.rules.some((r) => /\+ NROPENSAO/.test(r)), sq.json.rules.join(' | '));
  for (const s of [sq.json.sql.falta, sq.json.sql.diverge, sq.json.sql.carga]) if (s) assert.ok(checkReadOnly(s).ok, s);
  assert.equal(sq.json.keyCols.includes('NROPENSAO'), false, 'campo a mais nunca é chave');
  assert.equal(store.data.tools.loadValidator.folhaRules?.base_teste, undefined, 'ver o SQL não salva nada');
  // sem cópia do RM: colunas supostas como texto e o aviso no cabeçalho
  sim.noRmCopy = true;
  const sq2 = await api('POST', `${B}/folha/sql`, { connectionId: conn.id, database: 'BASE_TESTE', table: 'PFHSTNDP' });
  assert.equal(sq2.status, 200, JSON.stringify(sq2.json));
  assert.match(sq2.json.text, /cópia do RM ainda não existe/);
  assert.match(sq2.json.text, /coligada de exemplo: 1/);
  sim.noRmCopy = false;
  // entrada inválida: coluna do RM com SQL, tabela desconhecida
  assert.equal((await api('POST', `${B}/folha/sql`, { connectionId: conn.id, database: 'BASE_TESTE', table: 'PFHSTNDP', rules: { tables: { PFHSTNDP: { extra: [{ rm: 'X); DROP TABLE Y--', src: 'NROPENSAO', kind: 'int' }] } } } })).status, 400);
  assert.equal((await api('POST', `${B}/folha/sql`, { connectionId: conn.id, database: 'BASE_TESTE', table: 'NADA' })).status, 400);
  // salvo nas regras da base → a consulta do RM ao Conferir traz a coluna a mais
  const put = await api('PUT', `${B}/folha/rules`, { database: 'BASE_TESTE', rules: { tables: { PFHSTNDP: { extra } } } });
  assert.equal(put.status, 200, JSON.stringify(put.json));
  assert.deepEqual(put.json.rules.tables.PFHSTNDP.extra, extra);
  fake.rows['ZMV.PFHSTNDP'] = [{ CODCOLIGADA: 7, CHAPA: '0001', DTMUDANCA: '2024-01-01 00:00:00', NRODEPENDIRRF: 1, NRODEPENDSALFAM: 0, NROPENSAO: 2 }];
  const out = fs.mkdtempSync(path.join(tmp, 'saida-'));
  const plan = await conferir({ system: 'folha', rmId, connectionId: conn.id, database: 'BASE_TESTE', coligada: 7, periods: '', tables: ['PFHSTNDP'], outDir: out });
  assert.deepEqual(plan.tables.map((x) => [x.table, x.rmRows]), [['PFHSTNDP', 1]]);
  assert.ok(fake.sentences.some((s) => /NROPENSAO[\s\S]*FROM PFHSTNDP/.test(s)), fake.sentences.join('\n---\n'));
  assert.equal(fake.consultas.size, 0, 'nada sobrou no RM');
});

test('RM: teste de conexão no sistema da Folha (P) só procura ZMV.TESTE e chama a API, sem criar nada', async () => {
  fake.consultas.clear(); fake.ops.length = 0; fake.urls.length = 0;
  const r = await RM.test(RMCONN, 'P');
  assert.equal(r.ok, true);
  assert.deepEqual(fake.ops, ['ReadRecord', 'GET ZMV.TESTE']);
  assert.match(fake.urls[0], /\/ZMV\.TESTE\/0\/P$/);
  assert.equal(fake.consultas.size, 0);
  await assert.rejects(RM.test(RMCONN, 'P; X'), /Sistema inválido/);
});

test('RM sobre ORACLE (BOA LOCAÇÃO): Folha confere e extrai; sintaxe só de SQL Server recebe o ORA-00936 real e a orientação', async (t) => {
  fake.consultas.clear(); fake.ops.length = 0; sim.calls.length = 0; fake.oracle = true;
  t.after(() => { fake.oracle = false; });
  // erro real de 09/11/2026: o que a versão anterior mandava (COUNT_BIG / AS Q) é recusado e a consulta é apagada mesmo assim
  await assert.rejects(RM.extract(RMCONN, { table: 'PFHSTSAL', code: 'ZMV.PFHSTSAL', sentence: 'SELECT COUNT_BIG(*) AS N FROM (\nSELECT CHAPA FROM PFHSTSAL\n) AS Q', coligada: 2, codSistema: 'P' }),
    /HTTP 404.*ORA-00936.*ORACLE e recusou a consulta.*nada foi lido nem gravado/);
  assert.equal(fake.consultas.size, 0, 'consulta recusada também é apagada');
  // agora: contagem e extração da Folha passam no "Oracle"
  fake.rows['ZMV.PFHSTSAL'] = [{ CODCOLIGADA: 2, CHAPA: '00001', DTMUDANCA: '2024-03-05T00:00:00-03:00', MOTIVO: '01', SALARIO: 2500.1 }];
  const conn = store.data.connections[0];
  const rmId = store.data.tools.loadValidator.rm[0].id;
  const out = fs.mkdtempSync(path.join(tmp, 'saida-'));
  const plan = await conferir({ system: 'folha', rmId, connectionId: conn.id, database: 'BASE_TESTE', coligada: 2, periods: '', tables: ['PFHSTSAL'], outDir: out });
  assert.deepEqual(plan.tables.map((x) => [x.table, x.rmRows, x.parts, x.countError]), [['PFHSTSAL', 1, 1, null]]);
  assert.equal(plan.canExecute, true);
  const go = await api('POST', `${B}/plans/${plan.planId}/execute`, { hash: plan.hash, authorized: true, confirmed: true });
  const job = await waitJob(go.json.jobId);
  assert.equal(job.status, 'done', JSON.stringify(job.log));
  assert.deepEqual(job.result.extraction.map((e) => [e.table, e.rows]), [['PFHSTSAL', 1]]);
  assert.equal(fake.consultas.size, 0);
});

test('API: várias coligadas no RM e na validação; RM vazio nas coligadas = nada subiu; tabela não atualizada não é validada contra cópia antiga', async (t) => {
  fake.consultas.clear(); fake.ops.length = 0; fake.urls.length = 0; sim.calls.length = 0;
  // PFHSTSAL: RM sem linhas nas coligadas (como a BOA LOCAÇÃO em 09/11/2026) e a base com uma cópia antiga (5 linhas)
  fake.rows['ZMV.PFHSTSAL'] = [];
  fake.rows['ZMV.PFHSTFCO'] = [{ CODCOLIGADA: 1, CHAPA: '1', DTMUDANCA: '2024-01-01T00:00:00-03:00', MOTIVO: '01', CODFUNCAO: '10' }];
  sim.current.PFHSTSAL = 5; sim.current.PFHSTFCO = null;
  t.after(() => { delete sim.current.PFHSTSAL; delete sim.current.PFHSTFCO; });
  const conn = store.data.connections[0];
  const rmId = store.data.tools.loadValidator.rm[0].id;
  const out = fs.mkdtempSync(path.join(tmp, 'saida-'));
  const plan = await conferir({ system: 'folha', rmId, connectionId: conn.id, database: 'BASE_TESTE', coligadas: '2, 1, 9', periods: '', tables: ['PFHSTSAL', 'PFHSTFCO'], outDir: out });
  assert.deepEqual(plan.params.coligadas, [1, 2, 9]);
  fake.sentences.length = 0;
  const go = await api('POST', `${B}/plans/${plan.planId}/execute`, { hash: plan.hash, authorized: true, confirmed: true });
  const job = await waitJob(go.json.jobId);
  assert.equal(job.status, 'done', JSON.stringify(job.log));
  assert.ok(fake.sentences.every((s) => /WHERE CODCOLIGADA IN \(1, 2, 9\)/.test(s)), 'o RM recebe só as coligadas escolhidas');
  assert.match(job.result.extraction[0].status, /RM SEM LINHAS.*cópia anterior \(5 linhas\) foi mantida.*a validação considera que nada desta carga subiu/);
  assert.equal(job.result.extraction[0].state, 'empty');
  const val = sim.calls.find((c) => c.op === 'tool:lv-validate').input;
  assert.deepEqual(val.coligadas, [1, 2, 9]);
  assert.deepEqual(val.items.map((i) => [i.label, !!i.rmEmpty, !!i.skip]), [['PFHSTSAL', true, false], ['PFHSTFCO', false, false]]);
  assert.deepEqual(job.result.validation.map((v) => [v.label, v.carga, v.missing]), [['PFHSTSAL', 3, 3], ['PFHSTFCO', 3, 0]]);
  const resumo = fs.readFileSync(path.join(job.result.dir, 'RESUMO.txt'), 'utf8');
  assert.match(resumo, /coligada\(s\) 1, 2, 9/);
  assert.match(resumo, /RM sem linhas nas coligadas: nada desta carga subiu/);
  assert.match(resumo, /falta 0 · diverge 0/);
  assert.match(resumo, /coligada 1\s+3\s+3\s+0\.0/);
  // SQL para o SSMS: contexto + USE + a consulta exata (com as coligadas); RM sem linhas traz a comparação do modelo comentada
  const fco = job.result.validation.find((v) => v.label === 'PFHSTFCO');
  assert.match(fco.sqlText, /^-- Validação de Carga · PFHSTFCO/);
  assert.match(fco.sqlText, /coligada\(s\) 1, 2, 9/);
  assert.match(fco.sqlText, /RM: dbo\.PFHSTFCO = cópia do RM gravada nesta base por esta execução/);
  assert.match(fco.sqlText, /USE \[BASE_TESTE\];\r\nGO\r\n\r\n-- FALTA[^\n]*\r\nWITH Z AS \([\s\S]*TRY_CAST\(Z0\.\[CODCOLIGADA\] AS INT\) IN \(1, 2, 9\)[\s\S]*\r\nGO\r\n\r\n-- DIVERGE[\s\S]*CAMPOS DIVERGENTES[\s\S]*\r\nGO/);
  assert.match(fco.sqlText, /-- Chave: CODCOLIGADA \+ CHAPA \+ DTMUDANCA · comparados: MOTIVO, CODFUNCAO/);
  const sal = job.result.validation.find((v) => v.label === 'PFHSTSAL');
  assert.match(sal.sqlText, /toda a carga delas é FALTA/);
  assert.doesNotMatch(sal.sqlText, /NOT EXISTS|-- DIVERGE/);
  const arq = fs.readFileSync(path.join(job.result.dir, 'CONSULTAS_VALIDACAO.sql'), 'utf8');
  assert.ok(arq.includes('-- Validação de Carga · PFHSTSAL') && arq.includes('-- Validação de Carga · PFHSTFCO'), 'arquivo com todas as consultas');
  // erro no RM numa tabela: ela NÃO é validada (a cópia na base seria de outra hora)
  fake.consultas.clear(); sim.calls.length = 0; fake.restFail = true;
  t.after(() => { fake.restFail = false; });
  const plan2 = await (async () => { fake.restFail = false; const p = await conferir({ system: 'folha', rmId, connectionId: conn.id, database: 'BASE_TESTE', coligadas: '1', periods: '', tables: ['PFHSTFCO'], outDir: out }); fake.restFail = true; return p; })();
  const job2 = await waitJob((await api('POST', `${B}/plans/${plan2.planId}/execute`, { hash: plan2.hash, authorized: true, confirmed: true })).json.jobId);
  fake.restFail = false;
  assert.equal(job2.result.validation[0].skipped, true);
  assert.match(job2.result.validation[0].error, /NÃO VALIDADA: a tabela PFHSTFCO do RM não foi atualizada nesta execução/);
  // complemento: uma coligada por vez
  const comp = await api('POST', `${B}/complement`, { system: 'educacional', connectionId: conn.id, database: 'BASE_TESTE', coligadas: '1, 2', txtDir: out, outDir: out });
  assert.equal(comp.json.code, 'LV_ONE_COLIGADA');
});

test('API: RM sem linhas e sem cópia anterior não é erro (nada a gravar; validação = nada subiu) e a pasta ValidacaoCarga ganha .gitignore', async () => {
  fake.consultas.clear(); sim.calls.length = 0;
  fake.rows['ZMV.PFHSTNDP'] = []; // RM sem linhas e a base sem a tabela (sim.current não tem PFHSTNDP → null)
  const conn = store.data.connections[0];
  const rmId = store.data.tools.loadValidator.rm[0].id;
  const out = fs.mkdtempSync(path.join(tmp, 'saida-'));
  const plan = await conferir({ system: 'folha', rmId, connectionId: conn.id, database: 'BASE_TESTE', coligadas: '2', periods: '', tables: ['PFHSTNDP', 'PFHSTSAL'], outDir: out });
  fake.rows['ZMV.PFHSTSAL'] = [];
  const job = await waitJob((await api('POST', `${B}/plans/${plan.planId}/execute`, { hash: plan.hash, authorized: true, confirmed: true })).json.jobId);
  assert.equal(job.status, 'done', JSON.stringify(job.log));
  assert.deepEqual(job.result.extraction.map((e) => [e.table, e.state]), [['PFHSTSAL', 'empty'], ['PFHSTNDP', 'empty']], 'ordem do modelo');
  assert.match(job.result.extraction.find((e) => e.table === 'PFHSTNDP').status, /RM SEM LINHAS.*nenhuma cópia foi criada/);
  assert.equal(sim.calls.filter((x) => x.op === 'tool:lv-replace').length, 0, 'nada foi gravado na base');
  assert.deepEqual(job.result.validation.map((v) => [v.label, v.rmEmpty]), [['PFHSTSAL', true], ['PFHSTNDP', true]], 'RM sem linhas: toda a carga das duas é FALTA');
  const gi = path.join(out, 'ValidacaoCarga', '.gitignore');
  assert.ok(fs.existsSync(gi)); assert.match(fs.readFileSync(gi, 'utf8'), /^\*$/m, 'ignora tudo: dados do cliente nunca vão para um commit');
});

// ---------- Folha: PFUNC (regras de importação) e ajuste de data — regras puras, sem banco ----------
test('extração: colunas da sentença do RM (nome, apelido, tabela.coluna); expressão ou * = só as que vierem nas linhas', () => {
  const { selectCols } = require('../src/tools/load-validator/api');
  assert.deepEqual(selectCols('SELECT\n  CODCOLIGADA,\n  CHAPA,\n  FIMPRAZOCONTR\nFROM PFUNC\nWHERE CODCOLIGADA = 1'), ['CODCOLIGADA', 'CHAPA', 'FIMPRAZOCONTR']);
  assert.deepEqual(selectCols('SELECT F.CHAPA, F.NOME AS NOMEFUNC FROM PFUNC F'), ['CHAPA', 'NOMEFUNC']);
  assert.equal(selectCols('SELECT * FROM PFUNC'), null);
  assert.equal(selectCols('SELECT COUNT(*) AS N FROM PFUNC'), null);
  assert.equal(selectCols('nada'), null);
});

test('folha: DIVERGE em planilha — gravada em fluxo, aba cheia continua na seguinte, sem caractere que quebra o arquivo', async () => {
  const X = require('../src/tools/load-validator/xlsx-out');
  const ExcelJS = require('exceljs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lv-xlsx-'));
  try {
    const rows = path.join(dir, 'r.tmp'); const fvr = path.join(dir, 'f.tmp');
    fs.writeFileSync(rows, [JSON.stringify(['1', '000001', null, 'a\u0001b']), '["1","000002","x","y"]', '', '["2","000003","z",null]'].join('\n'));
    fs.writeFileSync(fvr, `${JSON.stringify(['1', '000001', 'NOME', "UPDATE PFUNC SET NOME = 'X' WHERE CHAPA = '000001';"])}\n`);
    const file = path.join(dir, 'DIVERGE_T.xlsx');
    const c = await X.writeSheets(file, [{ name: 'Diverge', head: ['CODCOLIGADA', 'CHAPA', 'A', 'B'], rowsFile: rows }, { name: 'Fórmula Visual', head: ['CODCOLIGADA', 'CHAPA', 'CAMPOS DIVERGENTES', 'FORMULA_VISUAL'], rowsFile: fvr, widths: [12, 12, 28, 160] }], { maxRows: 2 });
    assert.deepEqual(c, [{ name: 'Diverge', rows: 3, sheets: 2 }, { name: 'Fórmula Visual', rows: 1, sheets: 1 }]);
    const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(file);
    assert.deepEqual(wb.worksheets.map((w) => [w.name, w.rowCount]), [['Diverge', 3], ['Diverge (2)', 2], ['Fórmula Visual', 2]]);
    const d = wb.getWorksheet('Diverge');
    assert.deepEqual(d.getRow(1).values.slice(1), ['CODCOLIGADA', 'CHAPA', 'A', 'B']); assert.equal(d.getRow(1).getCell(1).font.bold, true); assert.equal(d.getRow(1).getCell(1).fill.fgColor.argb, 'FF002233', 'cabeçalho no azul-marinho TOTVS');
    assert.equal(d.getRow(2).getCell(2).value, '000001', 'código com zero à esquerda fica texto');
    assert.equal(d.getRow(2).getCell(4).value, 'ab', 'caractere de controle sai');
    assert.equal(wb.getWorksheet('Diverge (2)').getRow(2).getCell(1).value, '2', 'cada aba com o cabeçalho');
    assert.match(wb.getWorksheet('Fórmula Visual').getRow(2).getCell(4).value, /^UPDATE PFUNC/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('folha: Fórmula Visual de correção — regra, SQL só de leitura e UPDATE de 1 linha protegido', () => {
  const FOLHA = require('../src/tools/load-validator/catalog-folha');
  const T = FOLHA.TABLES;
  // regra: só campo de valor comparado, e com o banco do RM escolhido
  assert.throws(() => F.cleanRules({ tables: { PFUNC: { fields: { CHAPA: { fv: true } } } } }, T), /não corrige campo da chave/);
  assert.throws(() => F.cleanRules({ rmDb: 'oracle', tables: { PFUNC: { fields: { NOME: { mode: 'ignorar', fv: true } } } } }, T), /não comparar/);
  assert.throws(() => F.cleanRules({ tables: { PFUNC: { fields: { NOME: { fv: true } } } } }, T), /Escolha o banco do RM/);
  assert.throws(() => F.cleanRules({ rmDb: 'db2', tables: {} }, T), /Banco do RM inválido/);
  const ok = F.cleanRules({ rmDb: 'oracle', tables: { PFUNC: { fields: { FIMPRAZOCONTR: { fv: true }, TIPOCONTRATOPRAZO: { mode: 'exato', fv: true }, NOME: { mode: 'exato' } } } } }, T);
  assert.deepEqual(ok, { rmDb: 'oracle', tables: { PFUNC: { fields: { FIMPRAZOCONTR: { fv: true }, TIPOCONTRATOPRAZO: { fv: true } } } } });
  assert.match(F.describeRules({ table: 'PFUNC' }, ok).join('|'), /FIMPRAZOCONTR: corrigir no RM \(Fórmula Visual Oracle\)/);
  // montagem: colunas da fórmula no fim do DIVERGE (fora do CSV), SQL continua só de leitura
  const pf = T.find((t) => t.table === 'PFUNC').folha; const nv = (a) => a.map((name) => ({ name, type: 'nvarchar' }));
  const zCols = nv(['CODCOLIGADA', ...pf.fields.slice(1).map((f) => f.src)]); const rmCols = nv(pf.fields.map((f) => f.rm));
  const b = F.build(pf, { zCols, rmCols, rules: ok, coligadas: [1] });
  assert.deepEqual(b.fv, { db: 'oracle', table: 'PFUNC', keys: [{ rm: 'CODCOLIGADA', kind: 'int' }, { rm: 'CHAPA', kind: 'text' }], fields: [{ rm: 'FIMPRAZOCONTR', kind: 'date' }, { rm: 'TIPOCONTRATOPRAZO', kind: 'text' }] });
  assert.match(b.sql.diverge, /\[LV~Q CHAPA\][\s\S]*\[LV~QO FIMPRAZOCONTR\][\s\S]*\[LV~QN TIPOCONTRATOPRAZO\]/);
  assert.doesNotMatch(b.sql.diverge, /\b(INSERT|UPDATE|DELETE|DROP|ALTER|EXEC)\b/i);
  assert.equal(F.build(pf, { zCols, rmCols, rules: { tables: ok.tables }, coligadas: [1] }).fv, null, 'sem banco: sem fórmula');
  // UPDATE: chave do RM, valor da carga, conferência do valor atual, 1 linha ou nada; ':' e '"' viram CHR
  const row = { keys: ['1', '000001'], now: ['2004-11-23T00:00:00-03:00', 'E'], want: [null, ''], diff: new Set(['FIMPRAZOCONTR', 'TIPOCONTRATOPRAZO', 'NOME']) };
  assert.equal(F.fvStatement(b.fv, row).text, "UPDATE PFUNC SET FIMPRAZOCONTR = NULL, TIPOCONTRATOPRAZO = NULL WHERE CODCOLIGADA = 1 AND CHAPA = '000001' AND TRUNC(FIMPRAZOCONTR) = TO_DATE('20041123', 'YYYYMMDD') AND TIPOCONTRATOPRAZO = 'E'; IF SQL%ROWCOUNT <> 1 THEN RAISE_APPLICATION_ERROR(-20001, 'PFUNC 1 000001 mudou no RM. Nada foi alterado.'); END IF;");
  const ss = F.fvStatement({ ...b.fv, db: 'sqlserver' }, { ...row, now: ['', 'E'], want: ['05032024', "D'X:Y\"Z"] }).text;
  assert.equal(ss, "UPDATE PFUNC SET FIMPRAZOCONTR = DATEFROMPARTS(2024, 3, 5), TIPOCONTRATOPRAZO = N'D''X' + NCHAR(58) + N'Y' + NCHAR(34) + N'Z' WHERE CODCOLIGADA = 1 AND CHAPA = N'000001' AND FIMPRAZOCONTR IS NULL AND TIPOCONTRATOPRAZO = N'E'; IF @@ROWCOUNT <> 1 THROW 50001, N'PFUNC 1 000001 mudou no RM. Nada foi alterado.', 1;");
  assert.doesNotMatch(ss.replace(/NCHAR\(58\)/g, ''), /[:"]/); // nada de ':' nem '"' no texto da fórmula
  assert.deepEqual(F.fvStatement(b.fv, { ...row, diff: new Set(['NOME']) }), { text: '' }, 'só campo marcado que divergiu');
  assert.match(F.fvStatement(b.fv, { ...row, want: ['31/02/2024', 'E'] }).error, /FIMPRAZOCONTR: valor da carga não reconhecido/);
  assert.match(F.fvStatement(b.fv, { ...row, keys: ['1', ''] }).error, /chave CHAPA/);
  // número: vazio = 0 (como na comparação); data com hora fica exata
  const fin = { db: 'oracle', table: 'PFFINANC', keys: [{ rm: 'CODCOLIGADA', kind: 'int' }], fields: [{ rm: 'VALOR', kind: 'num' }, { rm: 'DTPAGTO', kind: 'date' }] };
  assert.equal(F.fvStatement(fin, { keys: ['2'], now: ['', '2018-06-27T10:30:00'], want: ['', '31032018'], diff: new Set(['VALOR', 'DTPAGTO']) }).text,
    "UPDATE PFFINANC SET VALOR = 0, DTPAGTO = TO_DATE('20180331', 'YYYYMMDD') WHERE CODCOLIGADA = 2 AND (VALOR IS NULL OR VALOR = 0) AND DTPAGTO = TO_DATE('20180627 103000', 'YYYYMMDD HH24MISS'); IF SQL%ROWCOUNT <> 1 THEN RAISE_APPLICATION_ERROR(-20001, 'PFFINANC 2 mudou no RM. Nada foi alterado.'); END IF;");
});

test('folha: PFUNC no modelo, regras conferidas no RM e na carga, e ajuste de data validado', () => {
  const FOLHA = require('../src/tools/load-validator/catalog-folha');
  const pf = FOLHA.TABLES.find((t) => t.table === 'PFUNC');
  assert.ok(pf && pf.folha.checks.length >= 20, 'PFUNC com regras');
  assert.deepEqual(pf.folha.fields.filter((f) => f.key).map((f) => f.rm), ['CODCOLIGADA', 'CHAPA']);
  assert.match(pf.rmSql, /^SELECT\n {2}CODCOLIGADA,\n {2}CHAPA,[\s\S]*\nFROM PFUNC\nWHERE CODCOLIGADA = \{\{CODCOLIGADA\}\}$/);
  // regra mal formada no modelo é recusada ao carregar
  const fields = pf.folha.fields;
  assert.throws(() => F.cleanChecks('PFUNC', fields, [{ label: 'x', when: [['parecido', 'NOME']] }]), /condição parecido/);
  assert.throws(() => F.cleanChecks('PFUNC', fields, [{ label: 'x', when: [['vazio', 'COLUNA_QUE_NAO_EXISTE']] }]), /não está no modelo/);
  assert.throws(() => F.cleanChecks('PFUNC', fields, [{ label: 'x', when: [['em', 'CODTIPO', []]] }]), /lista inválida/);
  // condição: valores só como literal escapado, número como número
  const kind = (c) => fields.find((f) => f.rm === c).kind;
  const cond = F.checkCond({ when: [['igual', 'CODSITUACAO', "D'"], ['igual', 'TEMPRAZOCONTR', 1], ['antes', 'DATADEMISSAO', 'DATAADMISSAO']] }, (c) => `X.[${c}]`, kind);
  assert.match(cond, /X\.\[CODSITUACAO\] = N'D'''/); assert.match(cond, /ISNULL\(X\.\[TEMPRAZOCONTR\], 0\) = 1/); assert.match(cond, /TRY_CONVERT\(DATE, RIGHT\(X\.\[DATADEMISSAO\], 4\)/);
  // ajuste de data: só campo de data que não é chave; tabela e colunas válidas e diferentes
  const T = FOLHA.TABLES;
  const ok = F.cleanRules({ tables: { PFFINANC: { dateFix: { field: 'dtpagto', table: 'ZAPOIO_DATA', wrong: 'DATA_PROVISORIA', right: 'DATA_CORRETA' } } } }, T);
  assert.deepEqual(ok.tables.PFFINANC.dateFix, { field: 'DTPAGTO', table: 'ZAPOIO_DATA', wrong: 'DATA_PROVISORIA', right: 'DATA_CORRETA' });
  assert.deepEqual(F.cleanRules({ tables: { PFFINANC: { dateFix: { field: 'DTPAGTO', table: '', wrong: '', right: '' } } } }, T), { tables: {} }, 'vazio = sem ajuste');
  assert.throws(() => F.cleanRules({ tables: { PFFINANC: { dateFix: { field: 'VALOR', table: 'ZAPOIO', wrong: 'A', right: 'B' } } } }, T), /campo de data que não é chave/);
  assert.throws(() => F.cleanRules({ tables: { PFFINANC: { dateFix: { field: 'DTPAGTO', table: 'Z; DROP TABLE X', wrong: 'A', right: 'B' } } } }, T), /tabela de ajuste/);
  assert.throws(() => F.cleanRules({ tables: { PFFINANC: { dateFix: { field: 'DTPAGTO', table: 'ZAPOIO', wrong: 'Data', right: 'DATA' } } } }, T), /têm de ser diferentes/);
  assert.match(F.describeRules({ table: 'PFFINANC' }, ok).join(), /DTPAGTO: data corrigida pela ZAPOIO_DATA/);
  // montagem: sem a tabela de apoio na base, avisa e compara como antes (nada de consulta de ajuste)
  const fin = T.find((t) => t.table === 'PFFINANC').folha; const nv = (a) => a.map((name) => ({ name, type: 'nvarchar' }));
  const zCols = nv(['CODCOLIGADA', ...fin.fields.slice(1).map((f) => f.src)]); const rmCols = nv(fin.fields.map((f) => f.rm));
  const off = F.build(fin, { zCols, rmCols, rules: ok, fixCols: [] });
  assert.ok(off.warnings.some((w) => /ajuste de data não aplicado: a tabela ZAPOIO_DATA não existe/.test(w)));
  assert.equal(off.sql.dateFix, undefined); assert.doesNotMatch(off.sql.diverge, /LV~F/);
  const on = F.build(fin, { zCols, rmCols, rules: ok, fixCols: nv(['CODCOLIGADA', 'CHAPA', 'ANOCOMP', 'MESCOMP', 'NROPERIODO', 'CODEVENTO', 'DATA_PROVISORIA', 'DATA_CORRETA']) });
  assert.deepEqual(on.warnings, []); assert.match(on.sql.diverge, /LV~F/); assert.match(on.sql.falta, /LEFT JOIN DF ON/);
  for (const k of ['dateFix', 'dateFixList', 'fixDup']) assert.doesNotMatch(on.sql[k], /\b(INSERT|UPDATE|DELETE|DROP|ALTER|EXEC)\b/i, k);
  // PFUNC sem uma coluna da regra na cópia do RM: a regra não é conferida e o aviso diz o que falta
  const pfz = nv(['CODCOLIGADA', ...fields.slice(1).map((f) => f.src)]);
  const b = F.build(pf.folha, { zCols: pfz, rmCols: nv(fields.map((f) => f.rm).filter((c) => c !== 'CODSECAO')), coligadas: [1] });
  assert.ok(b.warnings.some((w) => /Sem seção \(falta CODSECAO na cópia do RM\)/.test(w)), b.warnings.join('|'));
  assert.ok(b.checks.rules.length === pf.folha.checks.length - 1);
  assert.match(b.sql.checks, /UNION ALL/); assert.doesNotMatch(b.sql.checks, /\b(INSERT|UPDATE|DELETE|DROP|ALTER|EXEC)\b/i);
});
