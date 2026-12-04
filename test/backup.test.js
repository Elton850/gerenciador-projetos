// Backup e Restauração: exportar tudo para um .gpbackup e importar (substituindo tudo) — inclusive numa "máquina" vazia.
// Cobre: manifesto, checksums, arquivos físicos (evidências, imagens, scripts e versões, horas, documentos), horas, projetos,
// configurações, senha do pacote (AES-256-GCM), senhas DPAPI (abertas só em memória e protegidas de novo), backup corrompido,
// versão incompatível, backup automático antes de importar, desfazer (rollback), caminhos inexistentes e nenhuma perda de dados.
// Tudo em pasta temporária; dados fictícios.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const JSZip = require('jszip');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-backup-'));
const PORT = 4470;
const DATA = path.join(tmp, 'data');
const EXT = path.join(tmp, 'externo'); // arquivos fora da pasta de dados (documento cadastrado)
Object.assign(process.env, { PORT: String(PORT), GP_DATA_DIR: DATA, GP_BACKUP_DIR: path.join(tmp, 'backups'), GP_BACKUP_AUTO: '0' });
const CANAL = path.join(tmp, 'canal'); // pasta de publicação fictícia (nunca o canal real)

const CANARY = 'Projeto Canario Backup';
const SQL_PASS = 'Senha-Banco-Ficticia-42';
const PKG_PASS = 'Senha-Do-Backup-2026';
const w = (rel, content) => { const f = path.join(DATA, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, content); };

fs.mkdirSync(EXT, { recursive: true });
fs.writeFileSync(path.join(EXT, 'Manual.pdf'), 'conteudo-do-manual');
w('evidencias/projeto-canario/01-inicio/ev1_print.png', crypto.randomBytes(3000));
w('evidencias/.removidas/antiga.txt', 'evidencia removida (nada é apagado)');
w('evidencias/comunicacoes/imagens/img1_logo.png', crypto.randomBytes(500));
w('evidencias/horas/2026-10/nota1_anexo.txt', 'anexo das horas');
w('scripts/carga.sql', 'select 1;\r\n');
w('scripts/.versoes/carga__20261001-120000.sql', 'select 0;\r\n');
w('audit.log', '{"at":"2026-10-01T00:00:00Z","action":"teste"}\n');
w('projects.json', JSON.stringify({
  version: 1, settings: { warnDays: 5 },
  projects: [{ id: 'p1', name: CANARY, description: 'desc', rootDir: 'X:\\NaoExiste\\Cliente', bases: [{ id: 'b1', name: 'Base', directory: 'X:\\NaoExiste\\Cliente\\bases' }], deparas: [], milestones: [], contacts: [{ id: 'k1', name: 'Contato Ficticio', email: 'contato@exemplo.test' }] }],
  coordinators: [{ id: 'c1', name: 'Coordenadora Ficticia', role: 'Coord', email: 'coord@exemplo.test', phone: '', notes: '' }],
  documents: [{ id: 'd1', title: 'Manual', kind: 'documento', stageId: null, description: '', source: { type: 'file', path: path.join(EXT, 'Manual.pdf') } },
    { id: 'd2', title: 'Site', kind: 'modelo', stageId: null, description: '', source: { type: 'link', url: 'https://exemplo.test' } }],
  scripts: [{ id: 's1', name: 'Carga', description: '', file: 'carga.sql', createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z' }],
  emailImages: [{ id: 'img1', name: 'logo.png', file: 'comunicacoes/imagens/img1_logo.png', mime: 'image/png', size: 500, at: '2026-10-01T00:00:00Z' }],
  timeEntries: [{ id: 't1', projectId: 'p1', projectName: CANARY, date: '2026-10-01', startMin: 480, endMin: 600, pausedMin: 0, activity: 'Carga', note: '', source: 'manual', createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z' }],
  timeNotes: [{ id: 'n1', date: '2026-10-01', text: 'observação das horas', evidences: [{ id: 'e1', name: 'anexo.txt', file: 'horas/2026-10/nota1_anexo.txt' }] }],
  workspace: { root: 'X:\\NaoExiste', aliases: {} },
}));

const { app, store } = require('../server');
const B = require('../src/backup');
const { unprotect } = require('../src/secrets');
const { Store } = require('../src/store');

const base = `http://localhost:${PORT}`;
const api = async (method, url, body) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Origin: base }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => ({})) };
};
const ok = (r) => { assert.ok(r.status < 300, `HTTP ${r.status}: ${JSON.stringify(r.json)}`); return r.json; };
const out = (name) => path.join(tmp, name);
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const tree = (dir) => { const m = {}; (function go(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) go(p); else if (!/^projects\.json\./.test(e.name)) m[path.relative(dir, p).split(path.sep).join('/')] = sha(fs.readFileSync(p)); } })(dir); return m; };
const withoutSecrets = (s) => JSON.parse(JSON.stringify(s, (k, v) => (k === 'passwordEnc' || k === 'lastBackupAt' || k === 'lastBackupFile' ? undefined : v)));

let server;
test.before(async () => {
  server = app.listen(PORT, '127.0.0.1');
  ok(await api('POST', '/api/connections', { name: 'Banco Ficticio', env: 'dev', server: '192.0.2.10', database: 'DB', auth: 'sql', user: 'usr', password: SQL_PASS }));
});
test.after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('exportar (sem senha): um arquivo ZIP com manifesto, checksums e todos os arquivos físicos; sem senhas DPAPI', async () => {
  const r = ok(await api('POST', '/api/backup/export', { path: out('plano.gpbackup') }));
  assert.equal(r.encrypted, false);
  const buf = fs.readFileSync(r.file);
  const zip = await JSZip.loadAsync(buf);
  const m = JSON.parse(await zip.file('manifest.json').async('string'));
  assert.equal(m.format, 'GerenciadorProjetosBackup'); assert.equal(m.version, 1); assert.ok(m.createdAt);
  const names = m.files.map((f) => f.path);
  for (const f of ['data/projects.json', 'data/audit.log', 'data/evidencias/projeto-canario/01-inicio/ev1_print.png', 'data/evidencias/.removidas/antiga.txt',
    'data/evidencias/comunicacoes/imagens/img1_logo.png', 'data/evidencias/horas/2026-10/nota1_anexo.txt', 'data/scripts/carga.sql',
    'data/scripts/.versoes/carga__20261001-120000.sql', 'documentos/d1/Manual.pdf']) assert.ok(names.includes(f), f);
  assert.ok(!names.some((n) => /projects\.json\.bak/.test(n)), 'cópias .bak não entram');
  for (const f of m.files) assert.equal(sha(await zip.file(f.path).async('nodebuffer')), f.sha256, f.path);
  const state = JSON.parse(await zip.file('data/projects.json').async('string'));
  assert.equal(state.connections.length, 1); assert.equal(state.connections[0].passwordEnc, undefined, 'blob DPAPI não sai da máquina');
  assert.equal(zip.file('credenciais.json'), null);
  assert.deepEqual([m.sections.projects, m.sections.scripts, m.sections.timeEntries, m.sections.timeNotes, m.sections.documents, m.sections.coordinators, m.sections.projectContacts], [1, 1, 1, 1, 2, 1, 1]);
  assert.equal(ok(await api('GET', '/api/backup/info')).lastBackupFile, 'plano.gpbackup');
});

test('exportar protegido: AES-256-GCM (nada legível no arquivo); senhas das conexões só com senha do pacote', async () => {
  assert.equal((await api('POST', '/api/backup/export', { path: out('x.gpbackup'), includeCredentials: true })).json.code, 'PASSWORD_REQUIRED');
  assert.equal((await api('POST', '/api/backup/export', { path: out('x.gpbackup'), password: 'curta' })).json.code, 'WEAK_PASSWORD');
  const r = ok(await api('POST', '/api/backup/export', { path: out('cifrado.gpbackup'), password: PKG_PASS, includeCredentials: true }));
  assert.equal(r.encrypted, true); assert.equal(r.includesCredentials, true);
  const buf = fs.readFileSync(r.file);
  assert.ok(B.isEncrypted(buf));
  for (const s of [CANARY, SQL_PASS, 'Coordenadora', 'PK\u0003\u0004', PKG_PASS]) assert.ok(!buf.includes(Buffer.from(s)), `não pode aparecer: ${s}`);
});

test('validar: senha errada, arquivo corrompido, manifesto adulterado, versão incompatível e arquivo que não é backup são recusados', async () => {
  assert.equal(ok(await api('POST', '/api/backup/inspect', { path: out('cifrado.gpbackup') })).needsPassword, true);
  assert.equal((await api('POST', '/api/backup/inspect', { path: out('cifrado.gpbackup'), password: 'Senha-Errada-123' })).json.code, 'BAD_PASSWORD');
  const enc = fs.readFileSync(out('cifrado.gpbackup')); enc[enc.length - 40] ^= 0xff; fs.writeFileSync(out('cifrado-ruim.gpbackup'), enc);
  assert.equal((await api('POST', '/api/backup/inspect', { path: out('cifrado-ruim.gpbackup'), password: PKG_PASS })).json.code, 'BAD_PASSWORD');

  const zip = await JSZip.loadAsync(fs.readFileSync(out('plano.gpbackup')));
  zip.file('data/scripts/carga.sql', 'drop table x;'); // conteúdo trocado sem atualizar o manifesto
  fs.writeFileSync(out('adulterado.gpbackup'), await zip.generateAsync({ type: 'nodebuffer' }));
  const a = await api('POST', '/api/backup/inspect', { path: out('adulterado.gpbackup') });
  assert.equal(a.json.code, 'CORRUPTED'); assert.match(a.json.error, /não confere/);

  const z2 = await JSZip.loadAsync(fs.readFileSync(out('plano.gpbackup')));
  z2.file('../fora.txt', 'x');
  fs.writeFileSync(out('fuga.gpbackup'), await z2.generateAsync({ type: 'nodebuffer' }));
  assert.equal((await api('POST', '/api/backup/inspect', { path: out('fuga.gpbackup') })).json.code, 'CORRUPTED');

  const z3 = await JSZip.loadAsync(fs.readFileSync(out('plano.gpbackup')));
  const m = JSON.parse(await z3.file('manifest.json').async('string')); m.version = 3; z3.file('manifest.json', JSON.stringify(m));
  fs.writeFileSync(out('futuro.gpbackup'), await z3.generateAsync({ type: 'nodebuffer' }));
  const f = await api('POST', '/api/backup/inspect', { path: out('futuro.gpbackup') });
  assert.equal(f.json.code, 'INCOMPATIBLE'); assert.match(f.json.error, /versão 3/);

  const plain = fs.readFileSync(out('plano.gpbackup')); const cut = plain.subarray(0, Math.floor(plain.length / 2));
  fs.writeFileSync(out('truncado.gpbackup'), cut);
  assert.equal((await api('POST', '/api/backup/inspect', { path: out('truncado.gpbackup') })).json.code, 'CORRUPTED');
  fs.writeFileSync(out('texto.gpbackup'), 'não sou um backup');
  assert.equal((await api('POST', '/api/backup/inspect', { path: out('texto.gpbackup') })).json.code, 'NOT_BACKUP');
});

test('importar sem validar antes é recusado', async () => {
  assert.equal((await api('POST', '/api/backup/import', { token: 'qualquer' })).json.code, 'BACKUP_NOT_VALIDATED');
});

test('importar (substitui tudo): resumo antes, backup automático do estado atual, 0 diferenças, senhas protegidas de novo pela DPAPI', async () => {
  const expected = withoutSecrets(store.data);
  const expectedFiles = tree(DATA);
  // muda o estado depois do backup: a importação precisa voltar exatamente ao que foi exportado
  ok(await api('POST', '/api/projects', { name: 'Projeto Criado Depois' }));
  fs.writeFileSync(path.join(DATA, 'scripts', 'carga.sql'), 'alterado depois');
  const p = ok(await api('POST', '/api/backup/inspect', { path: out('cifrado.gpbackup'), password: PKG_PASS }));
  assert.equal(p.sections.projects, 1); assert.equal(p.encrypted, true); assert.equal(p.includesCredentials, true);
  assert.deepEqual(p.connectionsWithoutPassword, []);
  const r = ok(await api('POST', '/api/backup/import', { token: p.token }));
  assert.equal(r.comparison.diffs.length, 0);
  assert.ok(fs.existsSync(r.safetyBackup) && /antes-importacao-/.test(r.safetyBackup), 'backup automático do estado anterior');
  assert.deepEqual(withoutSecrets(store.data), expected, 'nenhuma perda de dados');
  const files = tree(DATA); delete files['projects.json']; delete expectedFiles['projects.json'];
  delete files['audit.log']; delete expectedFiles['audit.log']; // a importação registra a própria linha na auditoria
  assert.deepEqual(files, expectedFiles);
  const c = store.data.connections[0];
  assert.match(c.passwordEnc, /^AQAAANCMnd8BFdERjHoAwE/, 'senha protegida de novo com DPAPI');
  assert.equal(await unprotect(c.passwordEnc), SQL_PASS);
  assert.ok(!fs.readdirSync(tmp).some((n) => /^data\.(importando|anterior|falhou)-/.test(n)), 'sem pastas temporárias sobrando');
  // o backup automático restaura o estado de antes (inclusive o projeto criado depois)
  const s = ok(await api('POST', '/api/backup/inspect', { path: r.safetyBackup }));
  assert.equal(s.sections.projects, 2); assert.equal(s.localSnapshot, true);
});

test('caminhos de disco: preservados; os que não existem aparecem para trocar (o que está dentro é ajustado junto)', async () => {
  const miss = ok(await api('GET', '/api/backup/missing')).missingPaths;
  assert.ok(miss.includes('X:\\NaoExiste'), JSON.stringify(miss));
  assert.ok(!miss.includes('X:\\NaoExiste\\Cliente'), 'o de dentro some da lista (trocar o de cima corrige)');
  const novo = path.join(tmp, 'Projetos');
  fs.mkdirSync(path.join(novo, 'Cliente', 'bases'), { recursive: true });
  const r = ok(await api('POST', '/api/backup/remap', { from: 'X:\\NaoExiste', to: novo }));
  assert.equal(r.changed, 3);
  assert.deepEqual(r.missingPaths, []);
  assert.equal(store.project('p1').rootDir, path.join(novo, 'Cliente'));
  assert.equal(store.project('p1').bases[0].directory, path.join(novo, 'Cliente', 'bases'));
  assert.equal(store.data.workspace.root, novo);
  assert.equal(store.project('p1').description, 'desc', 'texto livre não é tocado');
});

test('falha depois de trocar as pastas: volta tudo ao estado anterior (rollback)', async () => {
  const before = JSON.stringify(withoutSecrets(store.data)); const beforeFiles = tree(DATA);
  const p = ok(await api('POST', '/api/backup/inspect', { path: out('plano.gpbackup') }));
  const real = B.compareAfterImport;
  B.compareAfterImport = () => ({ before: {}, after: {}, diffs: [{ section: 'simulada' }] });
  try {
    const r = await api('POST', '/api/backup/import', { token: p.token });
    assert.equal(r.status, 500); assert.equal(r.json.code, 'IMPORT_ROLLED_BACK');
  } finally { B.compareAfterImport = real; }
  assert.equal(JSON.stringify(withoutSecrets(store.data)), before);
  const after = tree(DATA); delete after['audit.log']; delete beforeFiles['audit.log'];
  assert.deepEqual(after, beforeFiles);
  assert.ok(!fs.readdirSync(tmp).some((n) => /^data\.(importando|anterior|falhou)-/.test(n)));
});

test('falha antes de trocar (ex.: DPAPI indisponível): nada muda e a pasta temporária é removida', async () => {
  const before = tree(DATA);
  const pkg = await B.readBackup(fs.readFileSync(out('cifrado.gpbackup')), PKG_PASS);
  await assert.rejects(B.stageAndSwap({ dataDir: DATA, pkg, protect: async () => { throw new Error('DPAPI indisponível'); } }), /nada foi alterado/);
  assert.deepEqual(tree(DATA), before);
  assert.ok(!fs.readdirSync(tmp).some((n) => /^data\.importando-/.test(n)));
});

test('máquina nova (pasta vazia): importa tudo; documento cujo caminho não existe vem para a pasta de dados; sem senha no pacote, a conexão pede a senha de novo', async () => {
  const machineB = path.join(tmp, 'maquinaB', 'data');
  fs.renameSync(path.join(EXT, 'Manual.pdf'), path.join(EXT, 'Manual-movido.pdf')); // na máquina B o caminho original não existe
  const pkg = await B.readBackup(fs.readFileSync(out('plano.gpbackup')));
  assert.deepEqual(B.preview(pkg).connectionsWithoutPassword, ['Banco Ficticio']);
  const { restoredDocs } = await B.stageAndSwap({ dataDir: machineB, pkg, protect: async () => assert.fail('sem senhas no pacote') });
  assert.deepEqual(restoredDocs, ['d1']);
  const s = new Store(machineB);
  assert.equal(s.project('p1').name, CANARY);
  assert.equal(s.data.timeEntries.length, 1); assert.equal(s.data.timeNotes[0].text, 'observação das horas');
  assert.equal(s.data.settings.warnDays, 5);
  const doc = s.data.documents.find((d) => d.id === 'd1');
  assert.equal(doc.source.path, path.join(machineB, 'documentos', 'd1', 'Manual.pdf'));
  assert.equal(fs.readFileSync(doc.source.path, 'utf8'), 'conteudo-do-manual');
  assert.equal(s.data.connections[0].passwordEnc, undefined);
  assert.deepEqual(B.connectionsWithoutPassword(s.data), ['Banco Ficticio']);
  const cmp = B.compareAfterImport(machineB, s.data, pkg);
  assert.deepEqual(cmp.diffs, []);
  assert.equal(fs.readFileSync(path.join(machineB, 'evidencias', 'horas', '2026-10', 'nota1_anexo.txt'), 'utf8'), 'anexo das horas');
  assert.ok(fs.existsSync(path.join(machineB, 'scripts', '.versoes', 'carga__20261001-120000.sql')));
});

test('backup de máquina que já recebeu documento restaurado (data/documentos + documentos/ no pacote): importa em outra sem EEXIST', async () => {
  const machineB = path.join(tmp, 'maquinaB', 'data');
  const sB = new Store(machineB);
  const { buffer } = await B.createBackup({ dataDir: machineB, state: sB.data, unprotect });
  const pkg = await B.readBackup(buffer);
  assert.ok(pkg.files.has('data/documentos/d1/Manual.pdf') && pkg.files.has('documentos/d1/Manual.pdf'));
  const machineC = path.join(tmp, 'maquinaC', 'data');
  fs.renameSync(machineB, path.join(tmp, 'maquinaB', 'data-fora')); // na máquina C o caminho da máquina B não existe
  try {
    const { restoredDocs } = await B.stageAndSwap({ dataDir: machineC, pkg, protect: async () => assert.fail('sem senhas no pacote') });
    assert.deepEqual(restoredDocs, ['d1']);
    const s = new Store(machineC);
    const doc = s.data.documents.find((d) => d.id === 'd1');
    assert.equal(doc.source.path, path.join(machineC, 'documentos', 'd1', 'Manual.pdf'));
    assert.equal(fs.readFileSync(doc.source.path, 'utf8'), 'conteudo-do-manual');
    assert.deepEqual(B.compareAfterImport(machineC, s.data, pkg).diffs, []);
  } finally { fs.renameSync(path.join(tmp, 'maquinaB', 'data-fora'), machineB); }
});

test('versão do backup: manifesto traz versão do app e do esquema; preferências da tela vão e voltam; backup de versão mais nova é recusado', async () => {
  const prefs = { 'gp-theme': 'dark', 'gp-ui': '{"menuMin":true}', 'gp-lastdir': '{"x":"C:\\pasta"}' };
  ok(await api('POST', '/api/backup/export', { path: out('prefs.gpbackup'), prefs }));
  const zip = await JSZip.loadAsync(fs.readFileSync(out('prefs.gpbackup')));
  const m = JSON.parse(await zip.file('manifest.json').async('string'));
  assert.equal(m.appVersion, require('../package.json').version);
  assert.equal(m.schemaVersion, require('../src/migrations').SCHEMA_VERSION);
  const p = JSON.parse(await zip.file('preferencias.json').async('string'));
  assert.deepEqual(p, { 'gp-theme': 'dark', 'gp-ui': '{"menuMin":true}' }, 'últimas pastas (caminhos desta máquina) não vão');
  const info = ok(await api('GET', '/api/backup/info'));
  assert.equal(info.lastBackupAppVersion, require('../package.json').version);

  // backup gerado por uma versão mais nova (esquema maior): recusado com mensagem clara
  const state = JSON.parse(await zip.file('data/projects.json').async('string'));
  state.schemaVersion = 99;
  const buf = Buffer.from(JSON.stringify(state, null, 2));
  zip.file('data/projects.json', buf);
  const f = m.files.find((x) => x.path === 'data/projects.json'); f.size = buf.length; f.sha256 = require('crypto').createHash('sha256').update(buf).digest('hex');
  zip.file('manifest.json', JSON.stringify(m));
  fs.writeFileSync(out('futuro-esquema.gpbackup'), await zip.generateAsync({ type: 'nodebuffer' }));
  const r = await api('POST', '/api/backup/inspect', { path: out('futuro-esquema.gpbackup') });
  assert.equal(r.json.code, 'INCOMPATIBLE'); assert.match(r.json.error, /versão mais nova/);
});

test('backup de versão anterior (sem esquema): importa e aplica as migrações; preferências voltam para a tela', async () => {
  const zip = await JSZip.loadAsync(fs.readFileSync(out('prefs.gpbackup')));
  const m = JSON.parse(await zip.file('manifest.json').async('string'));
  const state = JSON.parse(await zip.file('data/projects.json').async('string'));
  delete state.schemaVersion; delete state.migrations;
  const buf = Buffer.from(JSON.stringify(state, null, 2));
  zip.file('data/projects.json', buf);
  const f = m.files.find((x) => x.path === 'data/projects.json'); f.size = buf.length; f.sha256 = require('crypto').createHash('sha256').update(buf).digest('hex');
  zip.file('manifest.json', JSON.stringify(m));
  fs.writeFileSync(out('antigo.gpbackup'), await zip.generateAsync({ type: 'nodebuffer' }));
  const p = ok(await api('POST', '/api/backup/inspect', { path: out('antigo.gpbackup') }));
  assert.equal(p.schemaVersion, 0); assert.deepEqual(p.migrationsNeeded, [1]);
  const r = ok(await api('POST', '/api/backup/import', { token: p.token }));
  assert.deepEqual(r.migrationsApplied, [1]);
  assert.equal(store.data.schemaVersion, 1);
  assert.deepEqual(r.prefs, { 'gp-theme': 'dark', 'gp-ui': '{"menuMin":true}' });
  assert.equal(r.comparison.diffs.length, 0);
});

// ---------- Backup no canal (pasta de publicação fictícia) ----------
const BC = require('../src/backup-channel');

test('canal: sem pasta escolhida ou inacessível → erro claro; nada é criado', async () => {
  store.data.settings.updateChannel = ''; store.save();
  let r = await api('POST', '/api/backup/export', { destination: 'channel', password: PKG_PASS });
  assert.equal(r.json.code, 'CHANNEL_MISSING');
  store.data.settings.updateChannel = CANAL; store.save(); // ainda não existe (Drive "fechado")
  r = await api('POST', '/api/backup/export', { destination: 'channel', password: PKG_PASS });
  assert.equal(r.json.code, 'CHANNEL_NOT_FOUND');
  assert.ok(!fs.existsSync(CANAL), 'o app nunca cria a pasta do canal');
  const ch = ok(await api('GET', '/api/backup/channel'));
  assert.equal(ch.channelExists, false); assert.deepEqual(ch.backups, []);
});

test('canal: salvar exige senha; grava cifrado em backups\\<computador>\\ e aparece na lista', async () => {
  fs.mkdirSync(CANAL, { recursive: true });
  assert.equal((await api('POST', '/api/backup/export', { destination: 'channel' })).json.code, 'PASSWORD_REQUIRED');
  assert.equal((await api('POST', '/api/backup/export', { destination: 'channel', password: 'curta' })).json.code, 'WEAK_PASSWORD');
  const r = ok(await api('POST', '/api/backup/export', { destination: 'channel', password: PKG_PASS }));
  assert.equal(r.channel, true); assert.equal(r.encrypted, true);
  assert.equal(path.dirname(r.file), path.join(CANAL, 'backups', BC.computerFolder()));
  assert.match(path.basename(r.file), /^GerenciadorProjetos-Backup-\d{8}-\d{6}\.gpbackup$/);
  const buf = fs.readFileSync(r.file);
  assert.ok(B.isEncrypted(buf)); assert.ok(!buf.includes(Buffer.from(CANARY)));
  assert.ok(!fs.readdirSync(path.dirname(r.file)).some((n) => n.endsWith('.tmp')), 'sem temporário sobrando');
  const ch = ok(await api('GET', '/api/backup/channel'));
  assert.equal(ch.backups.length, 1);
  assert.deepEqual([ch.backups[0].computer, ch.backups[0].auto, ch.backups[0].encrypted], [BC.computerFolder(), false, true]);
  assert.equal(ch.settings.lastChannelFile, path.basename(r.file));
  assert.ok(!JSON.stringify(ch.backups).includes(JSON.stringify(CANAL).slice(1, -1)), 'a lista não expõe caminho absoluto');
});

test('canal: restaurar pelo id (com senha) importa; id fora do padrão / com ".." é recusado', async () => {
  const ch = ok(await api('GET', '/api/backup/channel'));
  const id = ch.backups[0].id;
  for (const bad of ['../projects.json', 'backups/../../x.gpbackup', 'backups/PC/../../GerenciadorProjetos-Backup-20260101-000000.gpbackup', 'C:\\x.gpbackup', `backups\\${BC.computerFolder()}\\${ch.backups[0].name}`]) {
    assert.equal((await api('POST', '/api/backup/inspect', { channelId: bad })).json.code, 'BACKUP_ID_INVALID', bad);
  }
  let r = ok(await api('POST', '/api/backup/inspect', { channelId: id }));
  assert.equal(r.needsPassword, true); assert.equal(r.channelId, id); assert.equal(r.path, undefined, 'não devolve caminho do disco');
  assert.equal((await api('POST', '/api/backup/inspect', { channelId: id, password: 'Senha-Errada-123' })).json.code, 'BAD_PASSWORD');
  r = ok(await api('POST', '/api/backup/inspect', { channelId: id, password: PKG_PASS }));
  assert.equal(r.sections.projects, 1);
  const done = ok(await api('POST', '/api/backup/import', { token: r.token }));
  assert.equal(done.comparison.diffs.length, 0);
  assert.equal(store.data.projects[0].name, CANARY);
});

test('canal: backup automático diário — senha guardada pela DPAPI (nunca devolvida), mantém os N mais novos, manuais intocados', async () => {
  assert.equal((await api('PUT', '/api/backup/channel-settings', { auto: true })).json.code, 'PASSWORD_REQUIRED');
  let s = ok(await api('PUT', '/api/backup/channel-settings', { auto: true, keep: 1, password: PKG_PASS })).settings;
  assert.deepEqual([s.auto, s.keep, s.hasPassword], [true, BC.KEEP_MIN, true], 'keep fica entre 3 e 60');
  assert.ok(!JSON.stringify(s).includes(PKG_PASS));
  assert.ok(!fs.readFileSync(path.join(DATA, 'projects.json'), 'utf8').includes(PKG_PASS), 'senha não fica em texto no projects.json');
  const tick = app.locals.backupAutoTick;
  const t0 = Date.parse('2026-12-01T08:00:00Z');
  const made = [];
  for (let i = 0; i < 5; i++) {
    const r = await tick(new Date(t0 + i * 24 * 3600 * 1000));
    assert.ok(r.file, JSON.stringify(r)); made.push(path.basename(r.file));
    assert.equal((await tick(new Date(t0 + i * 24 * 3600 * 1000 + 3600 * 1000))).skipped, true, 'uma vez por dia');
  }
  const autoDir = path.join(CANAL, 'backups', BC.computerFolder(), 'auto');
  assert.deepEqual(fs.readdirSync(autoDir).sort(), made.slice(-3).sort(), 'só os 3 mais novos');
  assert.equal(fs.readdirSync(path.dirname(autoDir)).filter((n) => n.endsWith('.gpbackup')).length, 1, 'o manual continua lá');
  // o automático abre com a senha definida
  const pkg = await B.readBackup(fs.readFileSync(path.join(autoDir, made[4])), PKG_PASS);
  assert.equal(pkg.needsPassword, undefined); assert.equal(pkg.manifest.sections.projects, 1);
  s = ok(await api('GET', '/api/backup/channel')).settings;
  assert.equal(s.lastAutoFile, made[4]); assert.equal(s.lastAutoError, null);
  // canal inacessível: não grava, registra o motivo e tenta de novo depois
  const away = CANAL + '-fora';
  fs.renameSync(CANAL, away);
  assert.equal((await tick(new Date(t0 + 6 * 24 * 3600 * 1000))).reason, 'canal');
  assert.equal(ok(await api('GET', '/api/backup/channel')).settings.lastAutoError, 'canal inacessível');
  fs.renameSync(away, CANAL);
  assert.ok((await tick(new Date(t0 + 6 * 24 * 3600 * 1000))).file);
  // desligar e trocar keep sem reenviar a senha mantém a senha
  s = ok(await api('PUT', '/api/backup/channel-settings', { auto: false, keep: 20 })).settings;
  assert.deepEqual([s.auto, s.keep, s.hasPassword], [false, 20, true]);
  assert.equal((await tick(new Date(t0 + 9 * 24 * 3600 * 1000))).skipped, true, 'desligado não roda');
  s = ok(await api('PUT', '/api/backup/channel-settings', { auto: false, clearPassword: true })).settings;
  assert.equal(s.hasPassword, false);
});

test('canal: nome da pasta do computador é seguro; lista ignora arquivos fora do padrão', () => {
  assert.equal(BC.computerFolder('PC Elton/..\\x'), 'PC_Elton_.._x');
  assert.equal(BC.computerFolder('..'), 'COMPUTADOR');
  assert.equal(BC.computerFolder('Notebook-São'), 'Notebook-Sao');
  const pc = path.join(CANAL, 'backups', 'OUTRO');
  fs.mkdirSync(pc, { recursive: true });
  fs.writeFileSync(path.join(pc, 'GerenciadorProjetos-Backup-20261202-101500.gpbackup'), 'x');
  fs.writeFileSync(path.join(pc, 'qualquer.gpbackup'), 'x');
  fs.writeFileSync(path.join(pc, 'GerenciadorProjetos-Backup-20261202-101500.gpbackup.123.tmp'), 'x');
  const l = BC.list(CANAL, { isEncrypted: B.isEncrypted }).filter((b) => b.computer === 'OUTRO');
  assert.deepEqual(l.map((b) => [b.name, b.encrypted]), [['GerenciadorProjetos-Backup-20261202-101500.gpbackup', false]]);
});

// ---------- Partes do backup (v1.30.0) e horários do automático ----------
test('backup parcial: só as partes escolhidas (estado e arquivos), formato 2 (versões antigas recusam), nome com sufixo', async () => {
  assert.equal((await api('POST', '/api/backup/export', { path: out('nada.gpbackup'), parts: [] })).json.code, 'PARTS_EMPTY');
  const r = ok(await api('POST', '/api/backup/export', { path: out('so-horas.gpbackup'), password: PKG_PASS, parts: ['hours', 'xyz'] }));
  assert.deepEqual(r.parts, ['hours']);
  const pkg = await B.readBackup(fs.readFileSync(r.file), PKG_PASS);
  assert.equal(pkg.manifest.version, 2, 'parcial = formato 2: o app de antes recusa (ele substituiria tudo)');
  assert.deepEqual(pkg.parts, ['hours']);
  assert.deepEqual(Object.keys(pkg.state).filter((k) => !['version', 'schemaVersion', 'migrations'].includes(k)).sort(), ['hours', 'timeEntries', 'timeNotes', 'timers']);
  const names = [...pkg.files.keys()];
  assert.ok(names.includes('data/evidencias/horas/2026-10/nota1_anexo.txt'));
  assert.ok(!names.some((n) => /scripts\/|audit\.log|documentos\/|comunicacoes|projeto-canario|preferencias|credenciais/.test(n)), names.join(', '));
  assert.equal(pkg.manifest.sections.projects, undefined); assert.equal(pkg.manifest.sections.timeEntries, store.data.timeEntries.length);
  const full = ok(await api('POST', '/api/backup/export', { path: out('tudo-v130.gpbackup'), parts: ['config', 'projects', 'hours'] }));
  assert.equal((await B.readBackup(fs.readFileSync(full.file))).manifest.version, 1, 'completo continua no formato 1 (abre nas versões anteriores)');
  // pacote parcial adulterado (traz algo fora das partes que declara) é recusado
  ok(await api('POST', '/api/backup/export', { path: out('so-horas-plano.gpbackup'), parts: ['hours'] }));
  const zip = await JSZip.loadAsync(fs.readFileSync(out('so-horas-plano.gpbackup')));
  const m = JSON.parse(await zip.file('manifest.json').async('string'));
  const st = JSON.parse(await zip.file('data/projects.json').async('string')); st.coordinators = [{ id: 'intruso' }];
  const buf = Buffer.from(JSON.stringify(st)); zip.file('data/projects.json', buf);
  const f = m.files.find((x) => x.path === 'data/projects.json'); f.size = buf.length; f.sha256 = sha(buf);
  zip.file('manifest.json', JSON.stringify(m));
  await assert.rejects(B.readBackup(await zip.generateAsync({ type: 'nodebuffer' })), /fora das partes/);
});

test('restaurar parcial: só as horas voltam ao backup; projetos, configurações e arquivos das outras partes ficam como estão; 0 diferenças', async () => {
  const cn = store.data.connections[0]; // a restauração do canal (backup sem senhas) deixou a conexão sem senha: define de novo
  ok(await api('PUT', `/api/connections/${cn.id}`, { name: cn.name, env: cn.env, server: cn.server, database: cn.database, auth: cn.auth, user: cn.user, password: SQL_PASS }));
  const bk = ok(await api('POST', '/api/backup/export', { path: out('base-parcial.gpbackup'), password: PKG_PASS, includeCredentials: true }));
  const horasAntes = JSON.parse(JSON.stringify(store.data.timeEntries));
  // depois do backup: muda as três partes
  ok(await api('POST', '/api/projects', { name: 'Projeto Novo Depois Do Backup' }));
  store.data.coordinators.push({ id: 'c2', name: 'Coordenador Novo', role: '', email: '', phone: '', notes: '' });
  store.data.timeEntries.push({ ...store.data.timeEntries[0], id: 't-depois', date: '2026-11-02' });
  store.save();
  w('scripts/novo-depois.sql', 'select 2;'); w('evidencias/horas/2026-11/depois.txt', 'anexo novo');
  const connPass = store.data.connections[0].passwordEnc;
  const p = ok(await api('POST', '/api/backup/inspect', { path: bk.file, password: PKG_PASS }));
  assert.deepEqual([p.parts, p.full, p.partialRestore], [['config', 'projects', 'hours'], true, true]);
  assert.equal((await api('POST', '/api/backup/import', { token: p.token, parts: [] })).json.code, 'PARTS_EMPTY');
  const r = ok(await api('POST', '/api/backup/import', { token: p.token, parts: ['hours'] }));
  assert.deepEqual([r.parts, r.full, r.comparison.diffs.length], [['hours'], false, 0], JSON.stringify(r.comparison.diffs));
  assert.ok(Object.keys(r.comparison.before).includes('timeEntries') && !Object.keys(r.comparison.before).includes('projects'), 'resumo só das partes restauradas');
  assert.deepEqual(store.data.timeEntries, horasAntes, 'horas = as do backup');
  assert.ok(store.data.projects.some((x) => x.name === 'Projeto Novo Depois Do Backup'), 'projetos deste computador ficaram');
  assert.ok(store.data.coordinators.some((c) => c.id === 'c2'), 'configurações deste computador ficaram');
  assert.equal(store.data.connections[0].passwordEnc, connPass, 'senha da conexão (configuração) intocada');
  assert.ok(fs.existsSync(path.join(DATA, 'scripts', 'novo-depois.sql')), 'arquivos de projetos ficaram');
  assert.ok(!fs.existsSync(path.join(DATA, 'evidencias', 'horas', '2026-11', 'depois.txt')), 'arquivos das horas = os do backup');
  assert.ok(fs.existsSync(path.join(DATA, 'evidencias', 'horas', '2026-10', 'nota1_anexo.txt')));
  assert.ok(fs.existsSync(r.safetyBackup), 'backup completo do estado anterior antes de restaurar');
  assert.ok(!fs.readdirSync(tmp).some((n) => /^data\.(importando|anterior|falhou)-/.test(n)), 'sem pastas temporárias sobrando');
  // backup só de horas: restaurar "projetos" é recusado; o padrão restaura só o que ele tem
  const h = ok(await api('POST', '/api/backup/inspect', { path: out('so-horas.gpbackup'), password: PKG_PASS }));
  assert.deepEqual([h.parts, h.full], [['hours'], false]);
  assert.equal((await api('POST', '/api/backup/import', { token: h.token, parts: ['projects'] })).json.code, 'PARTS_NOT_IN_BACKUP');
  const h2 = ok(await api('POST', '/api/backup/inspect', { path: out('so-horas.gpbackup'), password: PKG_PASS }));
  const projetos = store.data.projects.length;
  assert.equal(ok(await api('POST', '/api/backup/import', { token: h2.token })).comparison.diffs.length, 0);
  assert.equal(store.data.projects.length, projetos, 'backup só de horas não mexe nos projetos');
  // restaurar só configurações: os documentos e preferências vêm; as horas e projetos ficam
  store.data.timeEntries.push({ ...store.data.timeEntries[0], id: 't-fica', date: '2026-11-03' }); store.save();
  const c = ok(await api('POST', '/api/backup/inspect', { path: bk.file, password: PKG_PASS }));
  const rc = ok(await api('POST', '/api/backup/import', { token: c.token, parts: ['config'] }));
  assert.equal(rc.comparison.diffs.length, 0, JSON.stringify(rc.comparison.diffs));
  assert.ok(!store.data.coordinators.some((x) => x.id === 'c2'), 'configurações = as do backup');
  assert.ok(store.data.timeEntries.some((x) => x.id === 't-fica'), 'horas deste computador ficaram');
  assert.match(store.data.connections[0].passwordEnc, /^AQAAANCMnd8BFdERjHoAwE/); assert.equal(await unprotect(store.data.connections[0].passwordEnc), SQL_PASS, 'senha da conexão veio do backup, protegida de novo');
});

test('restaurar parcial: falha depois de trocar volta tudo; backup de outro esquema só restaura completo', async () => {
  const antes = JSON.stringify(withoutSecrets(store.data)); const arquivos = tree(DATA); delete arquivos['audit.log'];
  const pkg = await B.readBackup(fs.readFileSync(out('so-horas.gpbackup')), PKG_PASS);
  // esquema diferente: recusa a restauração parcial
  const velho = { ...pkg, state: { ...pkg.state, schemaVersion: 0 } };
  await assert.rejects(B.stageAndSwapParts({ dataDir: DATA, pkg: velho, parts: ['hours'], current: store.data, protect: async (x) => x }), /outro esquema/);
  assert.equal(B.preview(velho).partialRestore, false);
  // a troca acontece e a conferência acusa diferença → desfaz
  const r = await B.stageAndSwapParts({ dataDir: DATA, pkg, parts: ['hours'], current: store.data, protect: async (x) => x });
  r.expected.sections.timeEntries += 1; // força a diferença
  const check = B.compareAfterParts(DATA, JSON.parse(fs.readFileSync(path.join(DATA, 'projects.json'), 'utf8')), r.expected, ['hours']);
  assert.ok(check.diffs.length);
  assert.ok(B.rollbackImport(DATA, r.previous));
  store.reload();
  assert.equal(JSON.stringify(withoutSecrets(store.data)), antes);
  const depois = tree(DATA); delete depois['audit.log'];
  assert.deepEqual(depois, arquivos, 'arquivos como antes');
});

test('automático nos horários escolhidos: dias da semana, faz o atrasado ao abrir (uma vez), partes no nome e no pacote', async () => {
  assert.deepEqual(BC.cleanTimes('18:30, 9:05 12:00, 12:00'), ['09:05', '12:00', '18:30']);
  assert.deepEqual(BC.cleanTimes(''), []);
  assert.throws(() => BC.cleanTimes('25:00'), /Horário inválido/);
  assert.throws(() => BC.cleanTimes('12:00; DROP'), /Horário inválido/);
  assert.throws(() => BC.cleanDays([]), /pelo menos um dia/);
  assert.deepEqual(BC.cleanDays([6, 1, 9, '3']), [1, 3, 6]);
  // sexta 04/12/2026 (hora local deste computador)
  const sex13 = new Date(2026, 11, 4, 13, 0);
  assert.equal(BC.lastSlot(sex13, ['12:00', '18:00']).getHours(), 12);
  assert.equal(BC.nextSlot(sex13, ['12:00', '18:00']).getHours(), 18);
  assert.equal(BC.lastSlot(sex13, ['12:00'], [1]).getDate(), 30, 'só segunda: a última foi 30/11');
  assert.equal(BC.nextSlot(sex13, ['12:00'], [1]).getDate(), 7, 'só segunda: a próxima é 07/12');
  const cfg = { auto: true, passwordEnc: 'x', times: ['12:00', '18:00'], lastAutoAt: new Date(2026, 11, 4, 12, 0, 30).toISOString() };
  assert.equal(BC.autoDue(cfg, sex13.getTime()), false, 'o das 12:00 já foi feito');
  assert.equal(BC.autoDue(cfg, new Date(2026, 11, 4, 18, 0, 5).getTime()), true, 'chegou 18:00');
  assert.equal(BC.autoDue({ ...cfg, lastAutoAt: new Date(2026, 11, 1, 18, 0).toISOString() }, sex13.getTime()), true, 'app fechado vários horários: faz um ao abrir');
  // pela API: horários inválidos recusados; partes e horários gravados
  assert.equal((await api('PUT', '/api/backup/channel-settings', { auto: true, password: PKG_PASS, times: '8h' })).json.code, 'BACKUP_TIME_INVALID');
  assert.equal((await api('PUT', '/api/backup/channel-settings', { auto: true, password: PKG_PASS, times: '08:00', days: [] })).json.code, 'BACKUP_DAYS_EMPTY');
  const s = ok(await api('PUT', '/api/backup/channel-settings', { auto: true, keep: 5, password: PKG_PASS, times: '08:00, 17:30', days: [1, 2, 3, 4, 5], parts: ['projects', 'hours'] })).settings;
  assert.deepEqual([s.times, s.days, s.parts], [['08:00', '17:30'], [1, 2, 3, 4, 5], ['projects', 'hours']]);
  assert.ok(s.nextAt, 'próximo horário para a tela');
  const st = store.data.settings.backupChannel; st.lastAutoAt = new Date(2026, 11, 4, 8, 0, 10).toISOString(); st.lastAutoErrorAt = null; store.save();
  const tick = app.locals.backupAutoTick;
  assert.equal((await tick(new Date(2026, 11, 4, 12, 0))).skipped, true, 'entre 08:00 e 17:30: nada');
  const r = await tick(new Date(2026, 11, 4, 17, 31));
  assert.match(path.basename(r.file), /^GerenciadorProjetos-Auto-20261204-173100-projetos_horas\.gpbackup$/);
  assert.equal((await tick(new Date(2026, 11, 4, 17, 45))).skipped, true, 'uma vez por horário');
  assert.equal((await tick(new Date(2026, 11, 5, 9, 0))).skipped, true, 'sábado não está marcado');
  assert.ok((await tick(new Date(2026, 11, 7, 8, 1))).file, 'segunda 08:00');
  const pkg = await B.readBackup(fs.readFileSync(r.file), PKG_PASS);
  assert.deepEqual(pkg.parts, ['projects', 'hours']);
  const list = ok(await api('GET', '/api/backup/channel')).backups.filter((b) => b.auto);
  assert.deepEqual(list[0].parts, ['projects', 'hours'], 'a lista mostra as partes pelo nome');
  // falhou ao gravar: espera 30 min antes de tentar de novo
  store.data.settings.backupChannel.lastAutoErrorAt = new Date(2026, 11, 8, 8, 0).toISOString(); store.save();
  assert.equal((await tick(new Date(2026, 11, 8, 8, 10))).reason, 'espera');
  ok(await api('PUT', '/api/backup/channel-settings', { auto: false, clearPassword: true, times: '', parts: ['config', 'projects', 'hours'] }));
});
