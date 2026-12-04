'use strict';
// Configurações → Backup e Restauração: exportar tudo para um arquivo .gpbackup e importar (substitui os dados atuais).
// A tela só pede e mostra; validação, cifra, backup automático e desfazer ficam no servidor (src/backup.js).

const BACKUP_LABELS = [
  ['projects', 'Projetos'], ['projectChecklists', 'Checklists dos projetos'], ['cycles', 'Ciclos'], ['stages', 'Estágios'],
  ['checklists', 'Checklists (modelos)'], ['checklistItems', 'Itens de checklist (modelos)'], ['coordinators', 'Responsáveis'],
  ['projectContacts', 'Contatos dos projetos'], ['connections', 'Conexões'], ['emailTemplates', 'Modelos de e-mail'],
  ['emailGenerations', 'Comunicações geradas'], ['documents', 'Documentos e modelos'], ['scripts', 'Scripts SQL'],
  ['evidenceFiles', 'Arquivos de evidências e imagens'], ['scriptFiles', 'Arquivos de scripts (com versões)'], ['documentFiles', 'Arquivos de documentos'],
  ['timeEntries', 'Apontamentos de horas'], ['timeNotes', 'Observações das horas'],
  ['reminders', 'Lembretes'], ['milestoneReminders', 'Lembretes de prazos do cronograma'],
];

// Partes do backup (mesma lista do servidor: src/backup.js PARTS). Backup parcial leva só as marcadas; restaurar parcial troca só
// as marcadas e mantém o resto deste computador.
const BACKUP_PARTS = [
  ['config', 'Configurações e cadastros', 'ciclos, estágios, checklists (modelos), responsáveis, conexões, documentos e modelos, ferramentas, preferências da tela e auditoria'],
  ['projects', 'Projetos', 'projetos (cronograma, checklists, contatos, bases), scripts SQL, evidências, lembretes e comunicações/documentos gerados'],
  ['hours', 'Controle de Horas', 'apontamentos, jornada, cronômetros, observações e anexos das horas'],
];
const BACKUP_PART_LABEL = Object.fromEntries(BACKUP_PARTS.map(([k, l]) => [k, l]));
const backupPartsText = (parts) => (!parts || BACKUP_PARTS.every(([k]) => parts.includes(k)) ? 'Tudo' : parts.map((k) => BACKUP_PART_LABEL[k]).join(' + '));
// Caixas das partes. available: as que podem ser marcadas (ex.: as que o backup tem). onChange: avisa a tela.
function backupPartsPicker({ selected = BACKUP_PARTS.map(([k]) => k), available = null, onChange = null } = {}) {
  const boxes = BACKUP_PARTS.map(([k, label, hint]) => {
    const can = !available || available.includes(k);
    const box = h('input', { type: 'checkbox', checked: can && selected.includes(k), disabled: !can });
    box.onchange = () => onChange && onChange();
    return { k, box, el: h('label', { class: `inline small${can ? '' : ' muted'}`, title: hint }, box, h('span', null, h('b', null, label), h('span', { class: 'muted' }, ` — ${can ? hint : 'não está neste backup'}`))) };
  });
  return {
    el: h('div', { class: 'stack bk-parts' }, boxes.map((b) => b.el)),
    value: () => boxes.filter((b) => b.box.checked).map((b) => b.k),
    set: (list) => boxes.forEach((b) => { if (!b.box.disabled) b.box.checked = list.includes(b.k); }),
  };
}
const BACKUP_DAYS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

// Preferências da tela que vão no backup (mesma lista do servidor: src/backup.js PREF_KEYS).
const BACKUP_PREF_KEYS = ['gp-ui', 'gp-theme', 'gp-nav-w', 'gp-wm-prefs', 'gp-run-target'];

function backupSummaryTable(sections, after) {
  return h('table', { class: 'compact' },
    h('thead', null, h('tr', null, h('th', null, 'Conteúdo'), h('th', null, after ? 'No backup' : 'Quantidade'), after ? h('th', null, 'Importado') : null)),
    h('tbody', null, BACKUP_LABELS.filter(([k]) => sections[k] !== undefined).map(([k, label]) => h('tr', null, h('td', null, label), h('td', null, String(sections[k])),
      after ? h('td', null, after[k] === sections[k] ? String(after[k]) : h('span', { class: 'pill overdue' }, String(after[k]))) : null))));
}

function backupExportCard() {
  const info = h('div', { class: 'cfg-path small muted' }, 'Carregando…');
  const chInfo = h('div', { class: 'small muted' });
  let chOk = false;
  api('GET', '/api/backup/info').then((r) => {
    info.textContent = r.lastBackupAt ? `Último backup: ${fmtDateTime(r.lastBackupAt)}${r.lastBackupFile ? ` — ${r.lastBackupFile}` : ''}${r.lastBackupAppVersion ? ` (aplicativo ${r.lastBackupAppVersion})` : ''}` : 'Nenhum backup exportado ainda.';
    chOk = !!(r.channel && r.channelExists);
    chInfo.replaceChildren(...(chOk ? ['No canal: ', h('span', { class: 'mono' }, `${r.channel}\\backups\\${r.computer}`)]
      : r.channel ? [`⚠ Pasta de publicação não encontrada (${r.channel}). O Google Drive está aberto?`]
        : ['Para salvar no canal, escolha a pasta de publicação em ', h('a', { href: '#/settings/atualizacoes' }, 'Atualizações'), '.']));
    chBtn.disabled = !chOk;
  }).catch(() => { info.textContent = ''; });
  const protectBox = h('input', { type: 'checkbox', checked: true });
  const p1 = h('input', { type: 'password', autocomplete: 'new-password', maxlength: 200 });
  const p2 = h('input', { type: 'password', autocomplete: 'new-password', maxlength: 200 });
  const credBox = h('input', { type: 'checkbox' });
  const pwArea = h('div', { class: 'cfg-fields' },
    h('div', { class: 'cols2' }, field('Senha do backup', p1, 'Mínimo de 10 caracteres. Ela não é guardada: sem ela o backup não abre.'), field('Repita a senha', p2)),
    h('label', { class: 'inline small' }, credBox, h('span', null, 'Incluir as senhas das conexões de banco (vão cifradas dentro do backup e são protegidas de novo na outra máquina)')));
  protectBox.onchange = () => { pwArea.style.display = protectBox.checked ? '' : 'none'; if (!protectBox.checked) credBox.checked = false; };
  const parts = backupPartsPicker({ onChange: () => { btn.textContent = parts.value().length === 3 ? 'Exportar tudo' : 'Exportar selecionado'; } });
  const btn = h('button', { class: 'btn primary' }, 'Exportar tudo');
  const chBtn = h('button', { class: 'btn', disabled: true, title: 'Grava o backup direto na pasta de publicação (ex.: Google Drive), sem copiar à mão. Sempre com senha.' }, 'Salvar no canal');
  const run = (b, toChannel) => busy(b, async () => {
    if (toChannel && !protectBox.checked) throw new Error('Backup no canal precisa de senha: a pasta de publicação pode ser compartilhada. Marque "Proteger backup com senha".');
    const password = protectBox.checked ? p1.value : '';
    if (protectBox.checked && password !== p2.value) throw new Error('As duas senhas não conferem.');
    if (protectBox.checked && password.length < 10) throw new Error('A senha do backup precisa ter pelo menos 10 caracteres.');
    if (!parts.value().length) throw new Error('Marque pelo menos uma parte para o backup.');
    toast(toChannel ? 'Salvando backup no canal…' : 'Preparando backup…');
    const prefs = {};
    for (const k of BACKUP_PREF_KEYS) { try { const v = localStorage.getItem(k); if (v !== null) prefs[k] = v; } catch { /* */ } }
    const r = await api('POST', '/api/backup/export', { password, includeCredentials: credBox.checked, prefs, parts: parts.value(), ...(toChannel ? { destination: 'channel' } : {}) });
    if (r.canceled) return;
    p1.value = ''; p2.value = '';
    toast('Backup criado com sucesso.');
    info.textContent = `Último backup: ${fmtDateTime(new Date().toISOString())} — ${r.file}`;
    openModal({ title: 'Backup criado com sucesso', body: [
      h('p', null, h('span', { class: 'mono' }, r.file), ` (${fmtSize(r.size)})`),
      h('p', { class: 'small muted' }, `Conteúdo: ${backupPartsText(r.parts)}. `, r.encrypted ? `Protegido com senha${r.includesCredentials ? ', com as senhas das conexões' : ''}.` : 'Sem senha: guarde o arquivo em local seguro (ele contém os seus dados).'),
      r.credentialProblems ? h('p', { class: 'small' }, `⚠ ${plural(r.credentialProblems, 'senha não pôde ser lida', 'senhas não puderam ser lidas')} neste computador e ficou de fora.`) : null,
      backupSummaryTable(r.sections)] });
  }, toChannel ? 'Salvando no canal…' : 'Preparando backup…');
  btn.onclick = () => run(btn, false);
  chBtn.onclick = () => run(chBtn, true);
  return cfgCard('Backup',
    h('p', { class: 'cfg-intro' }, 'Gera UM arquivo .gpbackup com as partes marcadas (todas = tudo: projetos, ciclos, checklists, configurações, contatos, comunicações, documentos, scripts com versões, evidências, horas e auditoria). "Salvar no canal" grava direto na pasta de publicação (Google Drive), sem copiar à mão; "Exportar" pergunta onde salvar.'),
    info,
    h('div', { class: 'cfg-section' }, h('div', { class: 'small muted' }, 'O que salvar'), parts.el),
    h('div', { class: 'cfg-section' }, h('label', { class: 'inline' }, protectBox, h('span', null, 'Proteger backup com senha (recomendado)')), pwArea),
    h('div', { class: 'cfg-actions' }, btn, chBtn, chInfo));
}

// Backup automático no canal: nos horários/dias escolhidos (sem horários: uma vez por dia; app fechado no horário = faz ao abrir), cifrado com a senha guardada pela DPAPI deste usuário do Windows,
// em <canal>\backups\<computador>\auto\, mantendo os N mais novos. Os manuais nunca são apagados pelo app.
function backupChannelCard() {
  const status = h('div', { class: 'small muted' }, 'Carregando…');
  const autoBox = h('input', { type: 'checkbox' });
  const keep = h('input', { type: 'number', min: 3, max: 60, step: 1, value: 10, style: 'width:6em' });
  const credBox = h('input', { type: 'checkbox' });
  const p1 = h('input', { type: 'password', autocomplete: 'new-password', maxlength: 200 });
  const p2 = h('input', { type: 'password', autocomplete: 'new-password', maxlength: 200 });
  const pwHint = h('span');
  const times = h('input', { type: 'text', class: 'bk-times', maxlength: 120, placeholder: 'ex.: 12:00, 18:00' });
  const dayBoxes = BACKUP_DAYS.map((d, i) => ({ i, box: h('input', { type: 'checkbox', checked: true }), d }));
  const parts = backupPartsPicker();
  let cur = null;
  const draw = (r) => {
    cur = r;
    const s = r.settings;
    autoBox.checked = s.auto; keep.value = s.keep; credBox.checked = s.includeCredentials;
    times.value = (s.times || []).join(', ');
    for (const d of dayBoxes) d.box.checked = (s.days || [0, 1, 2, 3, 4, 5, 6]).includes(d.i);
    parts.set(s.parts || BACKUP_PARTS.map(([k]) => k));
    pwHint.textContent = s.hasPassword ? 'Senha definida (guardada protegida neste usuário do Windows). Preencha só para trocar.' : 'Mínimo de 10 caracteres. Anote: sem ela o backup não abre em outra máquina.';
    const lines = [];
    if (!r.channel) lines.push(['Escolha a pasta de publicação em ', h('a', { href: '#/settings/atualizacoes' }, 'Atualizações'), ' para usar o backup no canal.']);
    else if (!r.channelExists) lines.push([`⚠ Pasta de publicação não encontrada (${r.channel}). O Google Drive está aberto?`]);
    if (s.lastAutoAt) lines.push([`Último automático: ${fmtDateTime(s.lastAutoAt)} — `, h('span', { class: 'mono' }, s.lastAutoFile || '')]);
    else if (s.auto && !(s.times || []).length) lines.push(['Primeiro automático: alguns minutos depois de abrir o aplicativo.']);
    if (s.auto) lines.push([`Quando: ${(s.times || []).length ? `às ${s.times.join(', ')}${(s.days || []).length < 7 ? ` (${s.days.map((d) => BACKUP_DAYS[d]).join(', ')})` : ''}` : 'uma vez por dia, com o app aberto'} · conteúdo: ${backupPartsText(s.parts)}${s.nextAt ? ` · próximo: ${fmtDateTime(s.nextAt)}` : ''}`]);
    if (s.lastAutoError) lines.push([h('span', { class: 'pill overdue' }, 'Falhou'), ` ${s.lastAutoError}`]);
    status.replaceChildren(...lines.map((l) => h('div', null, ...l)));
  };
  const load = () => api('GET', '/api/backup/channel').then(draw).catch((e) => { status.textContent = e.message; });
  load();
  const save = h('button', { class: 'btn primary' }, 'Salvar');
  save.onclick = () => busy(save, async () => {
    const days = dayBoxes.filter((d) => d.box.checked).map((d) => d.i);
    if (!days.length) throw new Error('Marque pelo menos um dia da semana.');
    if (!parts.value().length) throw new Error('Marque pelo menos uma parte para o backup automático.');
    const body = { auto: autoBox.checked, keep: Number(keep.value), includeCredentials: credBox.checked, times: times.value, days, parts: parts.value() };
    if (p1.value || p2.value) {
      if (p1.value !== p2.value) throw new Error('As duas senhas não conferem.');
      if (p1.value.length < 10) throw new Error('A senha dos backups precisa ter pelo menos 10 caracteres.');
      body.password = p1.value;
    }
    if (body.auto && !body.password && !cur?.settings.hasPassword) throw new Error('Defina a senha dos backups automáticos.');
    const r = await api('PUT', '/api/backup/channel-settings', body);
    p1.value = ''; p2.value = '';
    draw({ ...cur, settings: r.settings });
    toast(r.settings.auto ? 'Backup automático no canal ligado.' : 'Configuração salva.');
  });
  return cfgCard('Backup automático no canal',
    h('p', { class: 'cfg-intro' }, 'Nos horários escolhidos (ou uma vez por dia, sem horários), com o aplicativo aberto, salva um backup cifrado na pasta de publicação (', h('span', { class: 'mono' }, 'backups\\<computador>\\auto'), ') e mantém só os mais recentes. Se o aplicativo estiver fechado no horário, faz ao abrir.'),
    status,
    h('div', { class: 'cfg-section' },
      h('label', { class: 'inline' }, autoBox, h('span', null, 'Fazer backup automático no canal')),
      h('div', { class: 'cfg-fields' },
        field('Horários', h('span', { class: 'inline' }, times, h('span', { class: 'small muted' }, ' HH:MM separados por vírgula (até 12). Vazio = uma vez por dia.'))),
        field('Dias da semana', h('span', { class: 'inline bk-days' }, dayBoxes.map((d) => h('label', { class: 'inline small' }, d.box, h('span', null, d.d))))),
        field('O que salvar', parts.el),
        h('div', { class: 'cols2' }, field('Senha dos backups automáticos', p1, pwHint), field('Repita a senha', p2)),
        field('Manter os últimos', h('span', { class: 'inline' }, keep, h('span', { class: 'small muted' }, ' backups automáticos (3 a 60)'))),
        h('label', { class: 'inline small' }, credBox, h('span', null, 'Incluir as senhas das conexões de banco (cifradas dentro do backup)')))),
    h('div', { class: 'cfg-actions' }, save));
}

function backupImportCard() {
  const btn = h('button', { class: 'btn' }, 'Importar backup');
  btn.onclick = () => busy(btn, async () => {
    let r = await api('POST', '/api/backup/inspect', {});
    if (r.canceled) return;
    while (r.needsPassword) {
      const password = await backupAskPassword(r.path);
      if (password === null) return;
      toast('Validando backup…');
      try { r = await api('POST', '/api/backup/inspect', { path: r.path, password }); } catch (e) { if (e.code === 'BAD_PASSWORD') { fail(e); continue; } throw e; }
    }
    backupConfirmImport(r);
  }, 'Validando backup…');
  const chBtn = h('button', { class: 'btn' }, 'Restaurar do canal…');
  chBtn.onclick = () => busy(chBtn, async () => backupPickFromChannel(await api('GET', '/api/backup/channel')));
  return cfgCard('Restauração',
    h('div', { class: 'box warn' }, 'Substitui os dados desta aplicação pelos do backup — tudo, ou só as partes que você marcar antes de confirmar (o resto deste computador fica como está). Antes, um backup automático do estado atual é salvo; se algo falhar, nada muda.'),
    h('div', { class: 'cfg-actions' }, btn, chBtn));
}

// Lista os backups do canal (de todos os computadores), do mais novo para o mais antigo; escolhe pelo id, valida e confirma.
function backupPickFromChannel(r) {
  if (!r.channel) throw new Error('Escolha a pasta de publicação em Configurações → Atualizações.');
  if (!r.channelExists) throw new Error(`Pasta de publicação não encontrada (${r.channel}). O Google Drive está aberto?`);
  if (!r.backups.length) throw new Error('Nenhum backup no canal ainda.');
  const pcs = [...new Set(r.backups.map((b) => b.computer))];
  const pcSel = h('select', null, h('option', { value: '' }, 'Todos os computadores'), pcs.map((pc) => h('option', { value: pc, selected: pc === r.computer && pcs.length > 1 }, pc === r.computer ? `${pc} (este)` : pc)));
  const body = h('tbody');
  let m;
  const when = (b) => { const x = /(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})(?:-[a-z_]+)?\.gpbackup$/.exec(b.name); return x ? `${x[3]}/${x[2]}/${x[1]} ${x[4]}:${x[5]}` : fmtDateTime(b.modifiedAt); };
  const draw = () => body.replaceChildren(...r.backups.filter((b) => !pcSel.value || b.computer === pcSel.value).map((b) => {
    const go = h('button', { class: 'btn sm' }, 'Restaurar…');
    go.onclick = () => busy(go, async () => {
      let x = await api('POST', '/api/backup/inspect', { channelId: b.id });
      while (x.needsPassword) {
        const password = await backupAskPassword(`${b.computer} · ${b.name}`);
        if (password === null) return;
        toast('Validando backup…');
        try { x = await api('POST', '/api/backup/inspect', { channelId: b.id, password }); } catch (e) { if (e.code === 'BAD_PASSWORD') { fail(e); continue; } throw e; }
      }
      m.close();
      backupConfirmImport(x);
    }, 'Validando…');
    return h('tr', null, h('td', null, when(b)), h('td', null, b.computer), h('td', null, b.auto ? 'Automático' : 'Manual'), h('td', null, backupPartsText(b.parts)), h('td', { class: 'num' }, fmtSize(b.size)), h('td', null, go));
  }));
  pcSel.onchange = draw;
  draw();
  m = openModal({ title: 'Restaurar backup do canal', wide: true, body: [
    h('p', { class: 'small muted' }, 'Backups em ', h('span', { class: 'mono' }, `${r.channel}\\backups`), '. Antes de importar você verá o resumo e confirma.'),
    pcs.length > 1 ? field('Computador', pcSel) : null,
    h('div', { class: 'table-wrap', style: 'max-height:50vh;overflow:auto' }, h('table', { class: 'compact' },
      h('thead', null, h('tr', null, h('th', null, 'Data'), h('th', null, 'Computador'), h('th', null, 'Tipo'), h('th', null, 'Conteúdo'), h('th', null, 'Tamanho'), h('th', null, ''))), body))] });
}

function backupAskPassword(file) {
  return new Promise((resolve) => {
    const pw = h('input', { type: 'password', autocomplete: 'off', maxlength: 200, autofocus: true });
    let done = false;
    const finish = (v) => { if (done) return; done = true; resolve(v); m.close(); };
    const m = openModal({ title: 'Backup protegido com senha', size: 'sm',
      body: [h('p', { class: 'small mono' }, file), field('Senha do backup', pw)],
      footer: [h('button', { class: 'btn', onclick: () => finish(null) }, 'Cancelar'), h('button', { class: 'btn primary', onclick: () => finish(pw.value) }, 'Abrir')],
      onClose: () => finish(null) });
    pw.addEventListener('keydown', (e) => { if (e.key === 'Enter') finish(pw.value); });
    setTimeout(() => pw.focus(), 30);
  });
}

function backupConfirmImport(r) {
  const go = h('button', { class: 'btn danger' }, 'Importar');
  const all = BACKUP_PARTS.map(([k]) => k);
  const has = r.parts || all;
  // escolher partes: só quando o esquema do backup é o atual (senão, só completo); backup parcial só oferece as que tem
  const canPick = r.partialRestore !== false;
  const picker = backupPartsPicker({ selected: has, available: canPick ? has : [], onChange: () => drawWarn() });
  const warn = h('p');
  const drawWarn = () => {
    const sel = canPick ? picker.value() : has;
    go.disabled = !sel.length;
    const replaceAll = all.every((k) => sel.includes(k));
    warn.replaceChildren(...(replaceAll ? [h('b', null, 'Os dados atuais desta aplicação serão SUBSTITUÍDOS pelos dados do backup.')]
      : [h('b', null, `Só ${sel.map((k) => BACKUP_PART_LABEL[k]).join(' + ') || '(nada marcado)'} ${sel.length > 1 ? 'serão substituídos' : 'será substituído'} pelo backup.`), ' O resto deste computador fica como está.',
        sel.includes('projects') && !sel.includes('config') ? h('span', { class: 'small muted' }, ' Os projetos usam ciclos, estágios e responsáveis das configurações: se este computador não os tiver, restaure as configurações junto.') : null]),
      ' Um backup automático do estado atual será criado antes.');
  };
  const m = openModal({ title: 'Importar backup', wide: true, body: [
    h('div', { class: 'cols2' },
      h('div', null, h('div', { class: 'small muted' }, 'Backup criado'), h('b', null, fmtDateTime(r.createdAt))),
      h('div', null, h('div', { class: 'small muted' }, 'Arquivo'), h('span', { class: 'mono small' }, r.fileName))),
    r.migrationsNeeded?.length ? h('p', { class: 'small' }, `Backup de uma versão anterior do aplicativo: os dados serão atualizados para o esquema atual ao importar (migrações ${r.migrationsNeeded.map((x) => '#' + x).join(', ')}).`) : null,
    h('p', { class: 'small muted' }, `Formato versão ${r.version}${r.appVersion ? ` · aplicativo ${r.appVersion}` : ''}${r.schemaVersion !== undefined ? ` · esquema de dados ${r.schemaVersion}` : ''} · ${r.encrypted ? 'protegido com senha' : 'sem senha'}${r.includesCredentials ? ' · inclui senhas das conexões' : ''}`),
    backupSummaryTable(r.sections),
    r.connectionsWithoutPassword.length ? h('p', { class: 'small' }, `As conexões ${r.connectionsWithoutPassword.join(', ')} vão precisar da senha de novo depois da importação (se as configurações forem restauradas).`) : null,
    h('div', { class: 'cfg-section' }, h('div', { class: 'small muted' }, `Restaurar (conteúdo do backup: ${backupPartsText(has)})`), picker.el,
      canPick ? null : h('p', { class: 'small muted' }, 'Este backup é de outro esquema de dados: só pode ser restaurado por completo.')),
    warn],
  footer: [h('button', { class: 'btn', onclick: () => m.close() }, 'Cancelar'), go] });
  drawWarn();
  go.onclick = () => busy(go, async () => {
    toast('Importando backup…');
    const res = await api('POST', '/api/backup/import', { token: r.token, ...(canPick ? { parts: picker.value() } : {}) });
    m.close();
    for (const [k, v] of Object.entries(res.prefs || {})) { try { localStorage.setItem(k, v); } catch { /* */ } }
    applyTheme(getThemePref()); renderThemeToggle();
    await refresh();
    toast('Backup restaurado com sucesso.');
    backupImportResult(res);
  }, 'Importando…');
}

function backupImportResult(res) {
  const missing = h('div', { class: 'stack' });
  const drawMissing = (list) => missing.replaceChildren(...(list.length ? [
    h('p', null, h('b', null, 'Caminhos que não existem nesta máquina'), h('span', { class: 'small muted' }, ' — os dados foram restaurados; escolha a pasta equivalente aqui (o que estiver dentro dela é ajustado junto).')),
    ...list.map((p) => {
      const b = h('button', { class: 'btn sm' }, 'Escolher nova pasta…');
      b.onclick = () => busy(b, async () => {
        const r = await api('POST', '/api/backup/remap', { from: p });
        if (r.canceled) return;
        toast(`${plural(r.changed, 'caminho ajustado', 'caminhos ajustados')}.`);
        drawMissing(r.missingPaths);
        await refresh();
      });
      return h('div', { class: 'row' }, h('div', { class: 'grow' }, h('span', { class: 'mono small' }, p), h('div', { class: 'small muted' }, 'Este diretório não existe nesta máquina.')), b);
    })] : [h('p', { class: 'small muted' }, 'Todos os caminhos de pastas cadastrados existem nesta máquina.')]));
  drawMissing(res.missingPaths || []);
  openModal({ title: res.full === false ? `Backup restaurado: ${backupPartsText(res.parts)}` : 'Backup restaurado com sucesso', wide: true, body: [
    h('p', null, res.comparison.diffs.length ? `⚠ ${plural(res.comparison.diffs.length, 'diferença', 'diferenças')}` : 'Conferência: 0 diferenças entre o backup e os dados importados.'),
    backupSummaryTable(res.comparison.before, res.comparison.after),
    res.restoredDocuments ? h('p', { class: 'small' }, `${plural(res.restoredDocuments, 'documento foi copiado', 'documentos foram copiados')} para a pasta de dados (o caminho original não existe nesta máquina).`) : null,
    res.connectionsWithoutPassword.length ? h('p', { class: 'small' }, `⚠ Informe de novo a senha das conexões: ${res.connectionsWithoutPassword.join(', ')} (Configurações → Conexões).`) : null,
    missing,
    h('p', { class: 'small muted' }, 'Backup automático do estado anterior: ', h('span', { class: 'mono' }, res.safetyBackup))] });
}
