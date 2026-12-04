// Backup no CANAL (pasta de publicação, ex.: Google Drive): o .gpbackup vai direto para <canal>\backups\<computador>\, sem salvar e
// copiar à mão. A pasta do canal pode ser compartilhada (configurações da equipe), então backup no canal é SEMPRE cifrado com senha.
//   manual:     <canal>\backups\<COMPUTADOR>\GerenciadorProjetos-Backup-<data-hora>.gpbackup   (nunca apagado pelo app)
//   automático: <canal>\backups\<COMPUTADOR>\auto\GerenciadorProjetos-Auto-<data-hora>.gpbackup (mantém os N mais novos)
// Restaurar do canal: a tela escolhe pelo id relativo ("backups/PC/arquivo.gpbackup"), nunca por caminho do disco.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = 'backups';
const AUTO = 'auto';
const KEEP_DEFAULT = 10;
const KEEP_MIN = 3;
const KEEP_MAX = 60;
const AUTO_EVERY_MS = 20 * 3600 * 1000; // "diário": 20 h entre automáticos (o app pode abrir em horários diferentes)
const FILE_RE = /^GerenciadorProjetos-(Backup|Auto)-\d{8}-\d{6}\.gpbackup$/;
const ID_RE = /^backups\/([A-Za-z0-9._-]{1,64})\/(?:(auto)\/)?(GerenciadorProjetos-(?:Backup|Auto)-\d{8}-\d{6}\.gpbackup)$/;

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });

// Nome da pasta deste computador: só letras, números, ponto, hífen e sublinhado.
function computerFolder(name = os.hostname()) {
  const s = String(name || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._-]+|[._-]+$/g, '').slice(0, 64);
  return s || 'COMPUTADOR';
}

function cleanKeep(v) {
  const n = Number(v);
  if (!Number.isInteger(n)) return KEEP_DEFAULT;
  return Math.min(KEEP_MAX, Math.max(KEEP_MIN, n));
}

// Pasta de destino dentro do canal (criada se faltar). O canal em si precisa existir (Drive aberto): nunca é criado aqui.
function targetDir(channelDir, { auto = false, computer = computerFolder() } = {}) {
  const dir = path.join(channelDir, ROOT, computerFolder(computer), ...(auto ? [AUTO] : []));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
const fileName = (auto, stamp) => `GerenciadorProjetos-${auto ? 'Auto' : 'Backup'}-${stamp}.gpbackup`;

// Id relativo → caminho no canal. Só nomes no formato do app, dentro de <canal>\backups (nada de "..", barra invertida ou absoluto).
function resolveId(channelDir, id) {
  const m = ID_RE.exec(String(id || ''));
  if (!m) throw fail(400, 'BACKUP_ID_INVALID', 'Backup do canal inválido.');
  const root = path.resolve(channelDir, ROOT);
  const full = path.resolve(root, m[1], ...(m[2] ? [m[2]] : []), m[3]);
  if (!full.startsWith(root + path.sep)) throw fail(400, 'BACKUP_ID_INVALID', 'Backup do canal inválido.');
  return full;
}

// Lista os backups do canal (todos os computadores), do mais novo para o mais antigo. encrypted = cabeçalho do arquivo cifrado.
function list(channelDir, { isEncrypted, limit = 100 } = {}) {
  const root = path.join(channelDir, ROOT);
  const out = [];
  let computers = [];
  try { computers = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && /^[A-Za-z0-9._-]{1,64}$/.test(d.name)).map((d) => d.name); } catch { return []; }
  for (const pc of computers) {
    for (const auto of [false, true]) {
      const dir = path.join(root, pc, ...(auto ? [AUTO] : []));
      let names = [];
      try { names = fs.readdirSync(dir).filter((n) => FILE_RE.test(n)); } catch { continue; }
      for (const n of names) {
        let st; try { st = fs.statSync(path.join(dir, n)); } catch { continue; }
        if (!st.isFile()) continue;
        let encrypted = null;
        if (isEncrypted) {
          try { const fd = fs.openSync(path.join(dir, n), 'r'); const b = Buffer.alloc(32); const r = fs.readSync(fd, b, 0, 32, 0); fs.closeSync(fd); encrypted = isEncrypted(b.subarray(0, r)); } catch { /* ilegível: fica null */ }
        }
        out.push({ id: `${ROOT}/${pc}/${auto ? `${AUTO}/` : ''}${n}`, computer: pc, name: n, auto, size: st.size, modifiedAt: st.mtime.toISOString(), encrypted });
      }
    }
  }
  const when = (x) => x.name.slice(-24); // "20261204-101500.gpbackup": data-hora no próprio nome
  return out.sort((a, b) => (when(a) < when(b) ? 1 : when(a) > when(b) ? -1 : 0)).slice(0, limit);
}

// Mantém só os `keep` automáticos mais novos deste computador. Os manuais nunca são apagados pelo app.
function pruneAuto(channelDir, keep, computer = computerFolder()) {
  const dir = path.join(channelDir, ROOT, computerFolder(computer), AUTO);
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => /^GerenciadorProjetos-Auto-\d{8}-\d{6}\.gpbackup$/.test(n)).sort().reverse(); } catch { return []; }
  const removed = [];
  for (const n of names.slice(cleanKeep(keep))) { try { fs.rmSync(path.join(dir, n), { force: true }); removed.push(n); } catch { /* fica para a próxima */ } }
  return removed;
}

// Gravação atômica no canal (arquivo temporário + rename): o Drive nunca sincroniza um backup pela metade.
function writeAtomic(file, buf) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, file);
}

// Hora de fazer o automático? (ligado, canal acessível e o último tem mais de AUTO_EVERY_MS)
function autoDue(cfg, now = Date.now()) {
  if (!cfg || !cfg.auto || !cfg.passwordEnc) return false;
  const last = cfg.lastAutoAt ? Date.parse(cfg.lastAutoAt) : 0;
  return !Number.isFinite(last) || now - last >= AUTO_EVERY_MS;
}

module.exports = { ROOT, AUTO, KEEP_DEFAULT, KEEP_MIN, KEEP_MAX, AUTO_EVERY_MS, computerFolder, cleanKeep, targetDir, fileName, resolveId, list, pruneAuto, writeAtomic, autoDue };
