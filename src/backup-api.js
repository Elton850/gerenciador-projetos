// Rotas de Backup e Restauração (Configurações → Backup e Restauração). Regras em src/backup.js.
//   GET  /api/backup/info      último backup exportado e pastas usadas
//   POST /api/backup/export    { password?, includeCredentials?, path?, destination?, parts? } → grava o .gpbackup (sem path: "Salvar
//                              como" do Windows; destination 'channel': <canal>\backups\<computador>\, sempre com senha; parts: partes
//                              do backup — config/projects/hours, padrão todas)
//   POST /api/backup/inspect   { path? | channelId?, password? } → valida o arquivo e devolve o resumo (sem path: seletor do Windows).
//                              channelId = id relativo de um backup do canal (nunca caminho). Nada é gravado.
//   POST /api/backup/import    { token, parts? } → backup automático do estado atual → substitui tudo (ou só as partes escolhidas,
//                              mantendo o resto deste computador) → confere → (falhou? volta)
//   GET  /api/backup/missing   caminhos de disco cadastrados que não existem nesta máquina
//   POST /api/backup/remap     { from, to? } → troca o caminho (e o que estiver dentro dele) em todo o cadastro
//   GET  /api/backup/channel   backups no canal (todos os computadores) + ajustes do backup automático
//   PUT  /api/backup/channel-settings { auto, keep, times?, days?, parts?, password?, clearPassword? } → backup automático no canal nos
//                              horários/dias escolhidos (sem horários: uma vez por dia), com as partes escolhidas (senha guardada pela
//                              DPAPI só neste usuário do Windows; nunca devolvida, auditada nem gravada em claro)
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const B = require('./backup');
const BC = require('./backup-channel');
const { requireChannelDir } = require('./channel');
const { pickFile, pickSaveFile, pickFolder } = require('./dialogs');
const { httpError, str } = require('./util');

const MAX_BACKUP_BYTES = 1.5 * 1024 * 1024 * 1024;
const PENDING_TTL_MS = 30 * 60 * 1000;
const AUTO_CHECK_MS = 60 * 1000; // confere a cada minuto se chegou um horário do backup automático (só compara datas; leve)
const AUTO_FIRST_MS = 2 * 60 * 1000; // primeira conferência 2 min depois de abrir (não pesa na abertura)
const AUTO_RETRY_MS = 30 * 60 * 1000; // falhou ao gerar/gravar: espera 30 min antes de tentar de novo (não refaz o backup a cada minuto)

function mount(app, { store, audit, dataDir, protect, unprotect, backupsDir, appVersion = '', autoTimer = true }) {
  const backups = backupsDir || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'GerenciadorProjetos', 'backups');
  let pending = null; // pacote validado aguardando confirmação (app de um usuário só: um por vez)
  let working = false; // backup no canal (manual/automático) ou importação em andamento: um por vez

  const checkPassword = (p) => {
    if (!p) return '';
    if (typeof p !== 'string' || p.length < 10 || p.length > 200) throw httpError(400, 'A senha do backup precisa ter de 10 a 200 caracteres.', { code: 'WEAK_PASSWORD' });
    return p;
  };
  const writeAtomic = BC.writeAtomic;
  const channel = () => store.data.settings?.updateChannel || '';
  // Canal escolhido e acessível (Drive aberto); senão um erro claro, sem criar pasta nenhuma.
  function channelDir() {
    try { requireChannelDir(channel(), 'Escolha a pasta de publicação (Configurações → Atualizações) para salvar backups no canal.'); } catch (e) { throw httpError(400, e.message, { code: e.code }); }
    return channel();
  }
  const cfg = () => store.data.settings?.backupChannel || {};
  const setCfg = (patch) => { store.data.settings = { ...(store.data.settings || {}), backupChannel: { ...cfg(), ...patch } }; store.save(); };
  const autoParts = (c) => { try { return B.cleanParts(c.parts); } catch { return [...B.PARTS]; } };
  const autoTimes = (c) => (Array.isArray(c.times) ? c.times : []);
  const autoDays = (c) => (Array.isArray(c.days) && c.days.length ? c.days : [...BC.ALL_DAYS]);
  const publicCfg = () => {
    const c = cfg(); const times = autoTimes(c);
    const next = c.auto && times.length ? BC.nextSlot(new Date(), times, autoDays(c)) : null;
    return { auto: !!c.auto, keep: BC.cleanKeep(c.keep ?? BC.KEEP_DEFAULT), hasPassword: !!c.passwordEnc, includeCredentials: !!c.includeCredentials,
      times, days: autoDays(c), parts: autoParts(c), nextAt: next ? next.toISOString() : null,
      lastAutoAt: c.lastAutoAt || null, lastAutoFile: c.lastAutoFile || null, lastAutoError: c.lastAutoError || null, lastChannelAt: c.lastChannelAt || null, lastChannelFile: c.lastChannelFile || null };
  };

  app.get('/api/backup/info', (req, res) => {
    const s = store.data.settings || {};
    res.json({ lastBackupAt: s.lastBackupAt || null, lastBackupFile: s.lastBackupFile || null, lastBackupAppVersion: s.lastBackupAppVersion || null,
      appVersion, schemaVersion: store.data.schemaVersion ?? null, dataDir, backupsDir: backups,
      channel: channel(), channelExists: !!channel() && fs.existsSync(channel()), computer: BC.computerFolder(), channelBackup: publicCfg() });
  });

  app.post('/api/backup/export', async (req, res) => {
    const password = checkPassword(req.body?.password);
    const includeCredentials = !!req.body?.includeCredentials;
    if (includeCredentials && !password) throw httpError(400, 'Para incluir as senhas das conexões, proteja o backup com senha.', { code: 'PASSWORD_REQUIRED' });
    const toChannel = req.body?.destination === 'channel';
    const parts = B.cleanParts(req.body?.parts);
    const suffix = B.isFull(parts) ? '' : `-${parts.map((p) => B.PART_FILE[p]).join('_')}`;
    // A pasta do canal pode ser compartilhada com a equipe (configurações): backup lá só cifrado.
    if (toChannel && !password) throw httpError(400, 'Backup no canal precisa de senha: a pasta de publicação pode ser compartilhada com outras pessoas.', { code: 'PASSWORD_REQUIRED' });
    const now = new Date();
    let file;
    if (toChannel) {
      const dir = BC.targetDir(channelDir());
      file = path.join(dir, BC.fileName(false, B.stamp(now), parts));
      if (working) throw httpError(409, 'Já existe um backup em andamento. Aguarde terminar.', { code: 'BACKUP_BUSY' });
    } else {
      const name = `GerenciadorProjetos-Backup-${now.toISOString().slice(0, 10)}${suffix}.gpbackup`;
      file = str(req.body?.path, 600);
      if (!file) file = await pickSaveFile({ title: 'Salvar backup completo', fileName: name, filter: 'gpbackup' });
      if (!file) return res.json({ canceled: true });
      if (!path.isAbsolute(file)) throw httpError(400, 'Caminho inválido.');
      if (!/\.gpbackup$/i.test(file)) file += '.gpbackup';
    }
    working = true;
    let out;
    try {
      out = await B.createBackup({ dataDir, state: store.data, password, includeCredentials, unprotect, appVersion, prefs: req.body?.prefs, parts, now });
      writeAtomic(file, out.buffer);
    } finally { working = false; }
    store.data.settings = { ...(store.data.settings || {}), lastBackupAt: now.toISOString(), lastBackupFile: path.basename(file), lastBackupAppVersion: appVersion };
    if (toChannel) store.data.settings.backupChannel = { ...cfg(), lastChannelAt: now.toISOString(), lastChannelFile: path.basename(file) };
    store.save();
    audit.log({ action: toChannel ? 'backup-canal-salvo' : 'backup-exportado', protegido: !!password, senhasIncluidas: out.manifest.includesCredentials, arquivos: out.manifest.files.length, partes: B.partsLabel(parts) });
    res.json({ file, size: out.buffer.length, encrypted: !!password, includesCredentials: out.manifest.includesCredentials, sections: out.manifest.sections, parts, credentialProblems: out.credentialProblems.length, channel: toChannel });
  });

  app.post('/api/backup/inspect', async (req, res) => {
    let file = null;
    if (req.body?.channelId) {
      try { file = BC.resolveId(channelDir(), str(req.body.channelId, 300)); } catch (e) { throw httpError(e.status || 400, e.message, { code: e.code }); }
    } else {
      file = str(req.body?.path, 600);
      if (!file) file = await pickFile({ title: 'Selecione o arquivo de backup', filter: 'gpbackup' });
      if (!file) return res.json({ canceled: true });
    }
    let st;
    try { st = fs.statSync(file); } catch { throw httpError(404, 'Arquivo não encontrado.'); }
    if (!st.isFile() || st.size > MAX_BACKUP_BYTES) throw httpError(400, 'Arquivo inválido ou grande demais para um backup.');
    const buf = fs.readFileSync(file);
    const pkg = await B.readBackup(buf, typeof req.body?.password === 'string' ? req.body.password : '');
    const where = req.body?.channelId ? { channelId: req.body.channelId } : { path: file };
    if (pkg.needsPassword) return res.json({ ...where, needsPassword: true });
    const token = crypto.randomBytes(16).toString('hex');
    pending = { token, pkg, file, at: Date.now() };
    res.json({ ...where, token, fileName: path.basename(file), ...B.preview(pkg) });
  });

  app.post('/api/backup/import', async (req, res) => {
    if (!pending || pending.token !== req.body?.token || Date.now() - pending.at > PENDING_TTL_MS) throw httpError(409, 'Selecione e valide o arquivo de backup de novo.', { code: 'BACKUP_NOT_VALIDATED' });
    if (working) throw httpError(409, 'Há um backup no canal em andamento. Aguarde terminar e importe de novo.', { code: 'BACKUP_BUSY' });
    const { pkg, file } = pending;
    // partes a restaurar: as escolhidas (padrão: todas as do backup). Todas as partes = substitui tudo (caminho de sempre).
    let parts;
    try { parts = req.body?.parts === undefined ? [...pkg.parts] : B.cleanParts(req.body.parts); } catch (e) { throw httpError(400, e.message, { code: e.code }); }
    if (!parts.every((p) => pkg.parts.includes(p))) throw httpError(400, 'Este backup não contém todas as partes escolhidas.', { code: 'PARTS_NOT_IN_BACKUP' });
    const full = B.isFull(parts);
    if (!full && !B.preview(pkg).partialRestore) throw httpError(400, 'Este backup é de outro esquema de dados: restaure-o por completo (todas as partes).', { code: 'PARTIAL_SCHEMA' });
    pending = null;
    working = true;
    try {
      // 1. backup automático do estado atual (desta máquina: as senhas DPAPI continuam valendo aqui)
      fs.mkdirSync(backups, { recursive: true });
      const now = new Date();
      const safety = path.join(backups, `antes-importacao-${B.stamp(now)}.gpbackup`);
      const snap = await B.createBackup({ dataDir, state: store.data, localSnapshot: true, unprotect, appVersion, now });
      writeAtomic(safety, snap.buffer);
      // 2. monta, confere e troca as pastas (tudo, ou só as partes escolhidas sobre os dados atuais)
      const { previous, restoredDocs, expected } = full ? await B.stageAndSwap({ dataDir, pkg, protect, now })
        : await B.stageAndSwapParts({ dataDir, pkg, parts, current: store.data, protect, now });
      // 3. confere o que ficou no disco (antes de migrar) e recarrega (aplica migrações de esquema, se o backup for de versão anterior);
      //    qualquer falha volta ao estado anterior
      let check;
      try {
        const onDisk = JSON.parse(fs.readFileSync(path.join(dataDir, 'projects.json'), 'utf8'));
        check = full ? B.compareAfterImport(dataDir, onDisk, pkg) : B.compareAfterParts(dataDir, onDisk, expected, parts);
        if (check.diffs.length) throw new Error(`${check.diffs.length} diferença(s) depois da importação`);
        store.reload();
      } catch (e) {
        B.rollbackImport(dataDir, previous);
        store.reload();
        throw httpError(500, `A importação foi desfeita e os dados anteriores foram mantidos (${e.message}).`, { code: 'IMPORT_ROLLED_BACK' });
      }
      if (previous) fs.rmSync(previous, { recursive: true, force: true });
      audit.log({ action: 'backup-importado', arquivo: path.basename(file), partes: B.partsLabel(parts), projetos: store.data.projects.length, copiaDeSeguranca: path.basename(safety) });
      res.json({ ok: true, parts, full, safetyBackup: safety, comparison: check, restoredDocuments: restoredDocs.length, prefs: parts.includes('config') ? pkg.prefs || {} : {},
        migrationsApplied: store.lastMigration?.applied || [],
        missingPaths: B.missingPaths(store.data), connectionsWithoutPassword: B.connectionsWithoutPassword(store.data) });
    } finally { working = false; }
  });

  app.get('/api/backup/missing', (req, res) => res.json({ missingPaths: B.missingPaths(store.data) }));

  app.post('/api/backup/remap', async (req, res) => {
    const from = str(req.body?.from, 400);
    if (!from || !path.isAbsolute(from)) throw httpError(400, 'Informe o caminho a trocar.');
    let to = str(req.body?.to, 400);
    if (!to) to = await pickFolder({ title: `Nova pasta para: ${from}` });
    if (!to) return res.json({ canceled: true });
    if (!path.isAbsolute(to)) throw httpError(400, 'Caminho inválido.');
    const changed = B.remapPaths(store.data, from, to);
    store.save();
    audit.log({ action: 'caminhos-trocados', alteracoes: changed });
    res.json({ changed, missingPaths: B.missingPaths(store.data) });
  });

  // ---------- Backup no canal ----------
  app.get('/api/backup/channel', (req, res) => {
    const dir = channel();
    const exists = !!dir && fs.existsSync(dir);
    res.json({ channel: dir, channelExists: exists, computer: BC.computerFolder(), settings: publicCfg(),
      backups: exists ? BC.list(dir, { isEncrypted: B.isEncrypted }) : [] });
  });

  app.put('/api/backup/channel-settings', async (req, res) => {
    const b = req.body || {};
    const patch = { keep: BC.cleanKeep(b.keep ?? cfg().keep ?? BC.KEEP_DEFAULT), includeCredentials: !!b.includeCredentials, lastAutoErrorAt: null };
    try {
      if (b.times !== undefined) patch.times = BC.cleanTimes(b.times);
      if (b.days !== undefined) patch.days = BC.cleanDays(b.days);
      if (b.parts !== undefined) patch.parts = B.cleanParts(b.parts);
    } catch (e) { throw httpError(400, e.message, { code: e.code }); }
    if (b.clearPassword) patch.passwordEnc = null;
    if (b.password) patch.passwordEnc = await protect(checkPassword(String(b.password)));
    const hasPassword = patch.passwordEnc !== undefined ? !!patch.passwordEnc : !!cfg().passwordEnc;
    patch.auto = !!b.auto;
    if (patch.auto && !hasPassword) throw httpError(400, 'Para o backup automático no canal, defina a senha dos backups (eles são sempre cifrados).', { code: 'PASSWORD_REQUIRED' });
    if (patch.auto) channelDir(); // o canal precisa estar escolhido e acessível agora
    setCfg(patch);
    const now = { ...cfg(), ...patch };
    audit.log({ action: 'backup-canal-ajustado', automatico: patch.auto, manter: patch.keep, horarios: autoTimes(now).join(', ') || 'uma vez por dia', dias: autoDays(now).length === 7 ? 'todos' : autoDays(now).join(','), partes: B.partsLabel(autoParts(now)), senhaDefinida: hasPassword, senhasIncluidas: patch.includeCredentials });
    res.json({ settings: publicCfg() });
  });

  // Backup automático no canal: roda sozinho quando ligado (confere 2 min depois de abrir e a cada minuto; faz nos horários escolhidos
  // ou, sem horários, uma vez por dia), com a senha guardada pela DPAPI. Canal inacessível (Drive fechado) = tenta de novo depois;
  // erro fica em lastAutoError (mostrado na tela).
  async function autoTick(now = new Date()) {
    const c = cfg();
    if (working || !BC.autoDue(c, now.getTime())) return { skipped: true };
    if (c.lastAutoErrorAt && now.getTime() - Date.parse(c.lastAutoErrorAt) < AUTO_RETRY_MS && now.getTime() >= Date.parse(c.lastAutoErrorAt)) return { skipped: true, reason: 'espera' };
    const dir = channel();
    if (!dir || !fs.existsSync(dir)) { if (c.lastAutoError !== 'canal inacessível') setCfg({ lastAutoError: 'canal inacessível' }); return { skipped: true, reason: 'canal' }; }
    working = true;
    try {
      let password;
      try { password = await unprotect(c.passwordEnc); } catch { setCfg({ lastAutoError: 'senha dos backups ilegível neste usuário do Windows: defina de novo', lastAutoErrorAt: now.toISOString() }); return { error: true }; }
      const parts = autoParts(c);
      const out = await B.createBackup({ dataDir, state: store.data, password, includeCredentials: !!c.includeCredentials, unprotect, appVersion, parts, now });
      const file = path.join(BC.targetDir(dir, { auto: true }), BC.fileName(true, B.stamp(now), parts));
      BC.writeAtomic(file, out.buffer);
      const removed = BC.pruneAuto(dir, c.keep ?? BC.KEEP_DEFAULT);
      setCfg({ lastAutoAt: now.toISOString(), lastAutoFile: path.basename(file), lastAutoError: null, lastAutoErrorAt: null });
      audit.log({ action: 'backup-canal-automatico', arquivos: out.manifest.files.length, partes: B.partsLabel(parts), removidosAntigos: removed.length });
      return { file, removed };
    } catch (e) {
      setCfg({ lastAutoError: String(e.message || e).slice(0, 200), lastAutoErrorAt: now.toISOString() });
      return { error: true };
    } finally { working = false; }
  }
  if (autoTimer) {
    setTimeout(() => autoTick().catch(() => {}), AUTO_FIRST_MS).unref();
    setInterval(() => autoTick().catch(() => {}), AUTO_CHECK_MS).unref();
  }
  return { autoTick };
}

module.exports = { mount };
