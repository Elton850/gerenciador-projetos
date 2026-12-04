// Backup no CANAL (pasta de publicação, ex.: Google Drive): o .gpbackup vai direto para <canal>\backups\<computador>\, sem salvar e
// copiar à mão. A pasta do canal pode ser compartilhada (configurações da equipe), então backup no canal é SEMPRE cifrado com senha.
//   manual:     <canal>\backups\<COMPUTADOR>\GerenciadorProjetos-Backup-<data-hora>.gpbackup   (nunca apagado pelo app)
//   automático: <canal>\backups\<COMPUTADOR>\auto\GerenciadorProjetos-Auto-<data-hora>.gpbackup (mantém os N mais novos)
//   parcial:    ...-<data-hora>-<partes>.gpbackup (ex.: -horas, -projetos_horas): só as partes escolhidas (src/backup.js PARTS)
//   quando:     nos horários escolhidos (ex.: 12:00 e 18:00), nos dias da semana marcados; app fechado no horário = faz ao abrir.
//               Sem horários: uma vez por dia (o comportamento das versões anteriores).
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
const AUTO_EVERY_MS = 20 * 3600 * 1000; // sem horários ("diário"): 20 h entre automáticos (o app pode abrir em horários diferentes)
const MAX_TIMES = 12;
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6]; // domingo = 0 (Date.getDay)
const TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const PART_CODES = { config: 'config', projetos: 'projects', horas: 'hours' };
const SUFFIX = '(?:-(?:config|projetos|horas)(?:_(?:config|projetos|horas)){0,2})?';
const FILE_RE = new RegExp(`^GerenciadorProjetos-(Backup|Auto)-\\d{8}-\\d{6}${SUFFIX}\\.gpbackup$`);
const AUTO_FILE_RE = new RegExp(`^GerenciadorProjetos-Auto-\\d{8}-\\d{6}${SUFFIX}\\.gpbackup$`);
const ID_RE = new RegExp(`^backups/([A-Za-z0-9._-]{1,64})/(?:(auto)/)?(GerenciadorProjetos-(?:Backup|Auto)-\\d{8}-\\d{6}${SUFFIX}\\.gpbackup)$`);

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
// parts: partes do backup (null/todas = completo, sem sufixo; nomes iguais aos das versões anteriores)
const CODE_OF = { config: 'config', projects: 'projetos', hours: 'horas' };
function fileName(auto, stamp, parts = null) {
  const full = !parts || ['config', 'projects', 'hours'].every((p) => parts.includes(p));
  return `GerenciadorProjetos-${auto ? 'Auto' : 'Backup'}-${stamp}${full ? '' : `-${parts.map((p) => CODE_OF[p]).join('_')}`}.gpbackup`;
}
// Partes pelo nome do arquivo (para a lista, sem abrir o backup cifrado): null = completo.
function partsOfName(name) {
  const m = /-\d{8}-\d{6}-([a-z_]+)\.gpbackup$/.exec(name);
  return m ? m[1].split('_').map((c) => PART_CODES[c]).filter(Boolean) : null;
}
const stampOf = (name) => (/-(\d{8}-\d{6})(?:-[a-z_]+)?\.gpbackup$/.exec(name) || [])[1] || '';

// ---------- horários ----------
// "12:00, 18:30" ou ['12:00'] → ['12:00', '18:30'] (ordenados, sem repetir). Vazio = sem horários (uma vez por dia).
function cleanTimes(v) {
  const list = (Array.isArray(v) ? v : String(v ?? '').split(/[,;\s]+/)).map((x) => String(x).trim()).filter(Boolean);
  const out = new Set();
  for (const t of list) {
    const m = TIME_RE.exec(t);
    if (!m) throw fail(400, 'BACKUP_TIME_INVALID', `Horário inválido: “${t.slice(0, 20)}”. Use HH:MM (ex.: 12:00, 18:30).`);
    out.add(`${m[1].padStart(2, '0')}:${m[2]}`);
  }
  if (out.size > MAX_TIMES) throw fail(400, 'BACKUP_TIME_INVALID', `No máximo ${MAX_TIMES} horários por dia.`);
  return [...out].sort();
}
function cleanDays(v) {
  if (v === undefined || v === null) return [...ALL_DAYS];
  const out = ALL_DAYS.filter((d) => (Array.isArray(v) ? v : []).map(Number).includes(d));
  if (!out.length) throw fail(400, 'BACKUP_DAYS_EMPTY', 'Escolha pelo menos um dia da semana para o backup automático.');
  return out;
}
const at = (base, t) => { const [hh, mm] = t.split(':').map(Number); const d = new Date(base); d.setHours(hh, mm, 0, 0); return d; };
// Último horário programado que já passou (até 7 dias para trás), no fuso deste computador.
function lastSlot(now, times, days = ALL_DAYS) {
  for (let back = 0; back <= 7; back++) {
    const day = new Date(now); day.setDate(day.getDate() - back);
    if (!days.includes(day.getDay())) continue;
    for (const t of [...times].sort().reverse()) { const s = at(day, t); if (s <= now) return s; }
  }
  return null;
}
// Próximo horário programado (para mostrar na tela).
function nextSlot(now, times, days = ALL_DAYS) {
  for (let ahead = 0; ahead <= 7; ahead++) {
    const day = new Date(now); day.setDate(day.getDate() + ahead);
    if (!days.includes(day.getDay())) continue;
    for (const t of [...times].sort()) { const s = at(day, t); if (s > now) return s; }
  }
  return null;
}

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
      try { names = fs.readdirSync(dir).filter((n) => FILE_RE.test(n) && (auto ? AUTO_FILE_RE.test(n) : true)); } catch { continue; }
      for (const n of names) {
        let st; try { st = fs.statSync(path.join(dir, n)); } catch { continue; }
        if (!st.isFile()) continue;
        let encrypted = null;
        if (isEncrypted) {
          try { const fd = fs.openSync(path.join(dir, n), 'r'); const b = Buffer.alloc(32); const r = fs.readSync(fd, b, 0, 32, 0); fs.closeSync(fd); encrypted = isEncrypted(b.subarray(0, r)); } catch { /* ilegível: fica null */ }
        }
        out.push({ id: `${ROOT}/${pc}/${auto ? `${AUTO}/` : ''}${n}`, computer: pc, name: n, auto, parts: partsOfName(n), size: st.size, modifiedAt: st.mtime.toISOString(), encrypted });
      }
    }
  }
  const when = (x) => stampOf(x.name); // "20261204-101500": data-hora no próprio nome
  return out.sort((a, b) => (when(a) < when(b) ? 1 : when(a) > when(b) ? -1 : 0)).slice(0, limit);
}

// Mantém só os `keep` automáticos mais novos deste computador. Os manuais nunca são apagados pelo app.
function pruneAuto(channelDir, keep, computer = computerFolder()) {
  const dir = path.join(channelDir, ROOT, computerFolder(computer), AUTO);
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => AUTO_FILE_RE.test(n)).sort((a, b) => (stampOf(a) < stampOf(b) ? 1 : -1)); } catch { return []; }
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

// Hora de fazer o automático? Ligado e com senha; com horários: o último horário programado que já passou é mais novo que o último
// automático (app fechado no horário = faz ao abrir, uma vez só). Sem horários: mais de AUTO_EVERY_MS desde o último.
function autoDue(cfg, now = Date.now()) {
  if (!cfg || !cfg.auto || !cfg.passwordEnc) return false;
  const last = cfg.lastAutoAt ? Date.parse(cfg.lastAutoAt) : 0;
  const times = Array.isArray(cfg.times) ? cfg.times : [];
  if (!times.length) return !Number.isFinite(last) || now - last >= AUTO_EVERY_MS;
  const slot = lastSlot(new Date(now), times, Array.isArray(cfg.days) && cfg.days.length ? cfg.days : ALL_DAYS);
  return !!slot && (!Number.isFinite(last) || last < slot.getTime());
}

module.exports = { ROOT, AUTO, KEEP_DEFAULT, KEEP_MIN, KEEP_MAX, AUTO_EVERY_MS, MAX_TIMES, ALL_DAYS, computerFolder, cleanKeep, cleanTimes, cleanDays, lastSlot, nextSlot,
  targetDir, fileName, partsOfName, resolveId, list, pruneAuto, writeAtomic, autoDue };
