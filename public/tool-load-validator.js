// Ferramentas Auxiliares › Validação de Carga (tela). Regras, SQL e acesso ao RM/banco ficam no servidor (src/tools/load-validator).
// Abas por sistema: Educacional (pronto) · Folha (em breve). Passos: 1 Conexões (API do RM com senha DPAPI + base de migração
// cadastrada) → 2 Parâmetros (coligada, períodos, pasta de saída, tabelas) → 3 Conferir (trabalho: base só leitura + contagem
// no RM, uma tabela por vez → plano com as partes de cada tabela) → Executar
// (autorização explícita + confirmação do servidor) · Só validar · 4 Complemento (TXT do Hop → só o que falta no RM).
(() => {
  const BASE = '/api/tools/load-validator';
  const LV = { system: 'educacional', state: null, conns: [], plan: null, job: null, poll: null };
  const N = (n) => (n === null || n === undefined ? '—' : Number(n).toLocaleString('pt-BR'));
  const pill = (kind, text, title) => h('span', { class: `pill ${kind}`, title: title || null }, text);
  let MAIN = null; let TOOL = null;
  const rerender = () => MAIN && render(MAIN, TOOL);

  const last = () => (LV.state && LV.state.last) || {};
  async function saveLast(patch) { Object.assign(LV.state.last, patch); try { await api('PUT', `${BASE}/last`, LV.state.last); } catch { /* conveniência */ } }

  async function render(main, tool) {
    MAIN = main; TOOL = tool;
    fill(main, h('div', { class: 'page' }, h('div', { class: 'empty' }, 'Carregando…')));
    try {
      const [st, conns] = await Promise.all([api('GET', `${BASE}/state`), api('GET', '/api/connections')]);
      LV.state = st; LV.conns = conns;
      if (!LV.inited) { LV.system = st.last.system || 'educacional'; LV.inited = true; } // depois, a aba escolhida vale até sair da tela
    } catch (e) { fill(main, h('div', { class: 'page' }, h('div', { class: 'empty' }, e.message))); return; }
    const sys = LV.state.systems.find((s) => s.id === LV.system) || LV.state.systems[0];
    fill(main, h('div', { class: 'page lv-page' },
      h('div', { class: 'page-head' }, h('div', { class: 'grow' },
        h('a', { class: 'link-quiet small', href: '#/tools' }, '← Ferramentas Auxiliares'),
        h('h1', null, tool ? tool.name : 'Validação de Carga'),
        h('div', { class: 'muted' }, 'Confere se a carga foi de fato para o RM do cliente: extrai as tabelas do RM (consultas SQL temporárias pela API, criadas e apagadas a cada execução), grava cada uma na base de migração com o nome da tabela raiz, valida contra as ZMIGRA e gera o que falta subir (TXT complementares; na Folha, também o que subiu diferente).'))),
      h('nav', { class: 'tabs', role: 'tablist' }, LV.state.systems.map((s) => h('button', { class: `tab${s.id === sys.id ? ' active' : ''}`, onclick: () => { if (!s.ready) { LV.system = s.id; rerender(); return; } LV.system = s.id; saveLast({ system: s.id }); rerender(); } }, s.name, s.ready ? null : h('span', { class: 'muted small' }, ' · em breve')))),
      sys.ready ? body(sys) : h('section', { class: 'card lv-section' }, h('h2', null, `${sys.name}: em breve`), h('p', { class: 'muted' }, 'O modelo de consultas e validações da Folha ainda não está disponível nesta versão. Por enquanto, a ferramenta atende o Educacional.'))));
  }

  const sec = (n, title, sub, ...content) => secB(n, title, sub, null, ...content);
  // seção numerada com selo de estado à direita (Pronto / Falta …)
  const secB = (n, title, sub, badge, ...content) => h('section', { class: 'card lv-section' },
    h('div', { class: 'lv-head' }, h('span', { class: 'lv-step' }, String(n)), h('div', { class: 'grow' }, h('h2', null, title), sub ? h('div', { class: 'muted small' }, sub) : null), badge), ...content);

  // Grupos de tabelas (só apresentação): nome do grupo e descrição curta de cada tabela do RM. Tabela fora dos grupos → "Outras".
  // replaceChildren do DOM escreve “null” para filho nulo: este filtra null/undefined/false (como o h())
  const fill = (el, ...kids) => el.replaceChildren(...kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false));
  const GROUPS = {
    folha: [
      ['Funcionários', [['PFUNC', 'Funcionários (cadastro e regras de importação)'], ['PFDEPEND', 'Dependentes']]],
      ['Férias', [['PFUFERIAS', 'Período aquisitivo'], ['PFUFERIASPER', 'Período de gozo'], ['PFUFERIASRECIBO', 'Recibo de férias'], ['PFUFERIASVERBAS', 'Verbas de férias']]],
      ['Históricos', [['PFHSTSAL', 'Salário'], ['PFHSTFCO', 'Função'], ['PFHSTSEC', 'Seção'], ['PFHSTSIT', 'Situação'], ['PFHSTCSD', 'Contribuição sindical'], ['PFHSTNDP', 'Nº de dependentes'], ['PFHSTAFT', 'Afastamento']]],
      ['Ficha financeira', [['PFPERFF', 'Períodos da ficha'], ['PFFINANC', 'Ficha financeira']]],
    ],
    educacional: [
      ['Pessoas', [['PPESSOA', 'Pessoas'], ['SALUNO', 'Alunos'], ['SPROFESSOR', 'Professores']]],
      ['Cursos e habilitações', [['SGRADE', 'Grades'], ['SPERIODO', 'Períodos da grade'], ['SDISCGRADE', 'Disciplinas da grade'], ['SHABILITACAOFILIAL', 'Habilitação × filial'], ['SHABILITACAOFILIALPL', 'Habilitação × período letivo'], ['SHABILITACAOALUNO', 'Habilitação do aluno']]],
      ['Turmas e horários', [['STURMA', 'Turmas'], ['STURMADISC', 'Turma × disciplina'], ['SPROFESSORTURMA', 'Professor da turma'], ['SHORARIOTURMA', 'Horários da turma'], ['SHORARIOPROFESSOR', 'Horários do professor']]],
      ['Matrículas, notas e frequência', [['SETAPAS', 'Etapas'], ['SMATRICPL', 'Matrícula no período'], ['SMATRICULA', 'Matrícula na disciplina'], ['SPROVAS', 'Provas'], ['SNOTAETAPA', 'Notas/faltas por etapa'], ['SNOTAS', 'Notas das provas'], ['SPLANOAULA', 'Plano de aula'], ['SFREQUENCIA', 'Frequência']]],
      ['Histórico escolar', [['SHISTALUNOCOL', 'Histórico do aluno'], ['SHISTDISCCOL', 'Histórico de disciplinas']]],
    ],
  };
  function groupsOf(sys) {
    const byName = new Map(sys.tables.map((t) => [t.table, t])); const used = new Set();
    const out = (GROUPS[sys.id] || []).map(([name, list]) => [name, list.filter(([t]) => byName.has(t)).map(([t, desc]) => { used.add(t); return { ...byName.get(t), desc }; })]).filter(([, l]) => l.length);
    const rest = sys.tables.filter((t) => !used.has(t.table));
    if (rest.length) out.push(['Outras', rest]);
    return out;
  }
  // Mesma regra do servidor (catalog.cleanColigadas): inteiros 0–32767, até 50, sem repetir.
  function parseColigadas(text) {
    const parts = String(text || '').split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
    if (!parts.length) return { list: [], error: null };
    const bad = parts.find((x) => !/^\d{1,5}$/.test(x) || Number(x) > 32767);
    if (bad) return { list: [], error: `“${bad}” não é uma coligada válida (use números separados por vírgula).` };
    const list = [...new Set(parts.map(Number))].sort((a, b) => a - b);
    return list.length > 50 ? { list: [], error: 'No máximo 50 coligadas por execução.' } : { list, error: null };
  }

  // Baixa um arquivo da execução (TXT/CSV/ZIP) pelo navegador do app: o servidor só entrega arquivos desta execução, por índice.
  async function download(url, fallback) {
    const r = await fetch(url);
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Erro ${r.status}`);
    const cd = r.headers.get('Content-Disposition') || '';
    const name = decodeURIComponent((cd.match(/filename\*=UTF-8''([^;]+)/) || [])[1] || '') || (cd.match(/filename="([^"]+)"/) || [])[1] || fallback;
    const href = URL.createObjectURL(await r.blob());
    const a = h('a', { href, download: name }); document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 5000);
  }

  // ---- Folha: regras de comparação por base de migração (recolhido; abre só quando precisa ajustar) ----
  // A tela só escolhe entre as opções do modelo (modo por campo, tolerância, linhas a ignorar); o servidor valida e monta o SQL.
  const MODE_TXT = { exato: 'Exato', tolerancia: 'Tolerância', zeros: 'Sem zeros à esquerda', ignorar: 'Não comparar' };
  // Modos por tipo (mesma regra de folha.modesFor; o servidor valida de novo) — usados nos campos a mais, que só existem na regra.
  const MODES_OF = { num: ['exato', 'tolerancia', 'ignorar'], text: ['exato', 'zeros', 'ignorar'], int: ['exato', 'ignorar'], date: ['exato', 'ignorar'] };
  const SCOPE_F = { RECCREATEDBY: 'criado por', RECMODIFIEDBY: 'alterado por', RECCREATEDON: 'criado em', RECMODIFIEDON: 'alterado em' };
  const SCOPE_USER = { em: 'é um destes', nao: 'não é nenhum destes', prefixo: 'começa com' };
  const SCOPE_DATE = { ate: 'até o dia', desde: 'a partir do dia' };
  const KIND_TXT = { text: 'texto', num: 'número', int: 'inteiro', date: 'data' };
  // SQL que rege a comparação de uma tabela (com as regras da tela, mesmo não salvas): só monta e mostra; nada executa.
  async function showFolhaSql(table, ctx, work, scope, rmDb) {
    const r = await api('POST', `${BASE}/folha/sql`, { ...ctx, table, rules: { tables: work, scope, ...(rmDb ? { rmDb } : {}) } });
    const pre = h('pre', { class: 'code lv-sqlview' }, r.text);
    const info = [...(r.warnings || []).map((w) => h('li', { class: 'lv-warn-n' }, w)), ...(r.notes || []).map((n) => h('li', { class: 'muted' }, n))];
    const copy = h('button', { class: 'btn primary', type: 'button', onclick: () => navigator.clipboard.writeText(r.text).then(() => toast(`SQL de ${table} copiado: cole no SSMS.`, 'ok'), fail) }, 'Copiar SQL');
    const m = openModal({ title: `SQL da comparação — ${table}`, wide: true,
      body: h('div', null,
        h('p', { class: 'muted small' }, `Chave ${r.keyCols.join(' + ')} · compara ${r.compared.length ? r.compared.join(', ') : '(só a chave)'}${r.coligadas ? ` · coligada(s) ${r.coligadas.join(', ')}` : ' · todas as coligadas da carga'}. Gerado pelo modelo + regras desta base; é o que a validação roda (só leitura).`),
        info.length ? h('ul', { class: 'small' }, info) : null, pre),
      footer: h('div', { class: 'inline' }, copy, h('button', { class: 'btn ghost', type: 'button', onclick: () => m.close() }, 'Fechar')) });
  }

  function folhaRulesUi(sys, dbOf, ctxOf = () => ({})) {
    const count = h('span', { class: 'lv-count' });
    const host = h('div', { class: 'lv-rules-body' });
    let rules = { tables: {} }; let loadedFor = null;
    const setCount = () => { const n = Object.keys(rules.tables || {}).length; const sc = (rules.scope || []).length; count.textContent = [sc ? 'escopo ligado' : null, n ? `${n} tabela(s) ajustada(s)` : null].filter(Boolean).join(' · ') || 'padrão'; count.classList.toggle('on', n + sc > 0); };
    async function load(force) {
      const db = dbOf();
      if (!db) { rules = { tables: {} }; loadedFor = null; setCount(); fill(host, h('p', { class: 'muted small' }, 'Informe o banco da base de migração (passo 1): as regras valem por base.')); return; }
      if (!force && loadedFor === db) return;
      const r = await api('GET', `${BASE}/folha/rules?database=${encodeURIComponent(db)}`);
      rules = r.rules || { tables: {} }; loadedFor = db; setCount(); draw();
    }
    function draw() {
      const work = JSON.parse(JSON.stringify(rules.tables || {}));
      const scope = JSON.parse(JSON.stringify(rules.scope || []));
      // Banco do RM: só para escrever a Fórmula Visual dos campos marcados "corrigir no RM" (nada roda no RM pela ferramenta)
      const db = { v: rules.rmDb || '' };
      const dbSel = h('select', { title: 'Banco do RM do cliente: decide a sintaxe da Fórmula Visual (Oracle ou SQL Server)' }, [['', '— escolher —'], ['oracle', 'Oracle'], ['sqlserver', 'SQL Server']].map(([v, l]) => h('option', { value: v, selected: v === db.v }, l)));
      dbSel.onchange = () => { db.v = dbSel.value; };
      const dbHost = h('div', { class: 'lv-scope' }, h('div', { class: 'lv-rule-head' }, h('span', { class: 'lv-strong' }, 'Fórmula Visual de correção'), h('span', { class: 'muted small' }, 'campo marcado “corrigir no RM” ganha, no DIVERGE, o UPDATE que leva o RM ao valor da carga')),
        h('label', { class: 'lv-field' }, h('span', null, 'Banco do RM'), dbSel),
        h('p', { class: 'muted small' }, 'A ferramenta só escreve o texto (aba “Fórmula Visual” da planilha do Diverge): você roda na Fórmula Visual do RM, por coligada. Cada UPDATE pega uma linha pela chave e só altera se o RM ainda estiver como na cópia; senão o bloco para e nada é gravado. Marque só os campos em que o RM deve seguir a carga.'));
      // Escopo da migração: quais linhas do RM são da migração. Monta a condição por escolhas (nunca SQL da tela).
      const scHost = h('div', { class: 'lv-scope' });
      const drawScope = () => {
        const prev = h('div', { class: 'lv-scope-prev small' });
        const list = (c) => (Array.isArray(c.values) ? c.values : String(c.values || '').split(/[,;\n]+/)).map((v) => String(v).trim()).filter(Boolean);
        const sync = () => {
          const ok = scope.filter((c) => list(c).length);
          fill(prev, ...(ok.length ? ['É da migração: ', h('span', { class: 'mono' }, ok.map((c) => {
            const v = list(c); const s = (x) => `'${x}'`;
            return c.op === 'prefixo' ? `(${v.map((x) => `${c.field} LIKE '${x}%'`).join(' OR ')})` : c.op === 'ate' ? `${c.field} <= ${s(v[0])}` : c.op === 'desde' ? `${c.field} >= ${s(v[0])}` : `${c.field} ${c.op === 'nao' ? 'NOT IN' : 'IN'} (${v.map(s).join(', ')})`;
          }).join(' AND ')), '. O resto é do cliente.'] : ['Sem escopo: toda diferença conta como da migração.']));
        };
        const rowsOf = scope.map((c, i) => {
          const isDate = /ON$/.test(c.field);
          const fsel = h('select', null, Object.entries(SCOPE_F).map(([k, v]) => h('option', { value: k, selected: k === c.field }, `${k} (${v})`)));
          const osel = h('select', null, Object.entries(isDate ? SCOPE_DATE : SCOPE_USER).map(([k, v]) => h('option', { value: k, selected: k === c.op }, v)));
          const vals = h('input', { type: 'text', value: Array.isArray(c.values) ? c.values.join(', ') : (c.values || ''), placeholder: isDate ? 'dd/mm/aaaa' : 'usuário do RM (vários: separe por vírgula)' });
          fsel.onchange = () => { const was = isDate; c.field = fsel.value; if (/ON$/.test(c.field) !== was) { c.op = was ? 'em' : 'ate'; c.values = ''; } drawScope(); };
          osel.onchange = () => { c.op = osel.value; sync(); }; vals.oninput = () => { c.values = vals.value; sync(); };
          return h('div', { class: 'lv-excl-row' }, h('span', { class: 'small muted' }, i ? 'e' : 'Linha do RM com'), fsel, osel, vals,
            h('button', { class: 'lv-link', type: 'button', onclick: () => { scope.splice(i, 1); drawScope(); } }, 'remover'));
        });
        sync();
        fill(scHost, ...[h('div', { class: 'lv-rule-head' }, h('span', { class: 'lv-strong' }, 'Escopo da migração'), h('span', { class: 'muted small' }, 'separa o que o cliente lançou no RM depois da carga')),
          ...rowsOf, scope.length < 4 ? h('button', { class: 'lv-link', type: 'button', onclick: () => { scope.push({ field: 'RECCREATEDBY', op: 'em', values: '' }); drawScope(); } }, scope.length ? '+ condição…' : '+ definir quem fez a migração…') : null, prev,
          scope.length ? h('p', { class: 'muted small' }, 'Diferença em linha de outro usuário, e falta de quem tem lançamento de outro usuário no mesmo mês, viram “Do cliente”: aparecem à parte; a falta do cliente fica fora da % e do TXT. Linha sem usuário gravado continua contando. Ao ligar o escopo ou usar um campo novo, extraia do RM de novo; trocar só o valor não exige nova extração. Salve as regras antes de validar.') : null].filter(Boolean));
      };
      drawScope();
      const list = sys.model.map((t) => {
        const tr = work[t.table] || (work[t.table] = {});
        const keys = t.fields.filter((f) => f.key);
        const extra = tr.extra || (tr.extra = []);
        const allFields = () => [...t.fields, ...extra.map((e) => ({ rm: e.rm, src: e.src, kind: e.kind, key: false, mode: 'exato', modes: MODES_OF[e.kind] || ['exato'], extra: true }))];
        const removeExtra = (f) => {
          extra.splice(extra.findIndex((e) => e.rm === f.rm), 1);
          if (tr.fields) delete tr.fields[f.rm];
          if (tr.exclude) tr.exclude = tr.exclude.filter((e) => e.field !== f.rm);
          drawFields(); drawEx();
        };
        const fieldCtl = (f) => {
          const cur = { mode: f.mode, ...((tr.fields && tr.fields[f.rm]) || {}) };
          if (!cur.mode) cur.mode = f.mode;
          const sel = h('select', { title: `RM ${f.rm} × carga “${f.src}”${f.key ? ' (chave)' : ''}${f.extra ? ` · campo a mais (${KIND_TXT[f.kind]})` : ''}` }, f.modes.map((m) => h('option', { value: m, selected: m === cur.mode }, MODE_TXT[m])));
          const tol = h('input', { type: 'text', class: 'lv-tol', value: cur.tol !== undefined ? String(cur.tol).replace('.', ',') : '0,01', title: 'Diferença aceita entre carga e RM (ex.: 0,01)' });
          const fvBox = f.key ? null : h('input', { type: 'checkbox', checked: !!cur.fv, title: `Corrigir no RM: o DIVERGE ganha a Fórmula Visual que leva ${f.rm} do RM ao valor da carga` });
          const fvLbl = fvBox ? h('label', { class: 'lv-fv', title: fvBox.title }, fvBox, h('span', null, 'corrigir')) : h('span', { class: 'lv-fv' });
          const wrap = h('div', { class: `lv-field${f.extra ? ' extra' : ''}`, 'data-rm': f.rm }, h('span', { class: 'mono lv-field-name', title: f.extra ? `Campo a mais: RM ${f.rm} × carga “${f.src}”` : `RM ${f.rm} × carga “${f.src}”` }, f.extra ? `+${f.rm}` : f.rm), h('span', { class: 'lv-mode' }, sel, tol), fvLbl,
            f.extra ? h('button', { class: 'lv-x', type: 'button', title: `Tirar ${f.rm} da comparação`, onclick: (e) => { e.preventDefault(); removeExtra(f); } }, '×') : null);
          const sync = () => {
            tr.fields = tr.fields || {};
            if (fvBox) { fvBox.disabled = sel.value === 'ignorar'; if (fvBox.disabled) fvBox.checked = false; }
            const o = sel.value === 'tolerancia' ? { mode: 'tolerancia', tol: tol.value } : sel.value !== f.mode ? { mode: sel.value } : {};
            if (fvBox && fvBox.checked) o.fv = true;
            if (Object.keys(o).length) tr.fields[f.rm] = o; else delete tr.fields[f.rm];
            tol.style.display = sel.value === 'tolerancia' ? '' : 'none';
            wrap.classList.toggle('changed', Object.keys(o).length > 0);
          };
          sel.onchange = sync; tol.oninput = sync; if (fvBox) fvBox.onchange = sync;
          tol.style.display = cur.mode === 'tolerancia' ? '' : 'none';
          if (fvBox) fvBox.disabled = cur.mode === 'ignorar';
          wrap.classList.toggle('changed', cur.mode !== f.mode || cur.mode === 'tolerancia' || !!cur.fv);
          return wrap;
        };
        const exHost = h('div', { class: 'lv-excl' });
        const drawEx = () => {
          const ex = tr.exclude || (tr.exclude = []);
          fill(exHost, ...ex.map((e, i) => {
            const fsel = h('select', null, allFields().map((f) => h('option', { value: f.rm, selected: f.rm === e.field }, f.rm)));
            const vals = h('input', { type: 'text', value: Array.isArray(e.values) ? e.values.join(', ') : (e.values || ''), placeholder: 'valores separados por vírgula' });
            fsel.onchange = () => { e.field = fsel.value; }; vals.oninput = () => { e.values = vals.value; };
            return h('div', { class: 'lv-excl-row' }, h('span', { class: 'small muted' }, 'Ignorar linhas da carga com'), fsel, h('span', { class: 'small muted' }, 'em'), vals,
              h('button', { class: 'lv-link', type: 'button', onclick: () => { ex.splice(i, 1); drawEx(); } }, 'remover'));
          }), ex.length < 5 ? h('button', { class: 'lv-link', type: 'button', onclick: () => { ex.push({ field: (t.fields.find((f) => !f.key) || t.fields[1]).rm, values: '' }); drawEx(); } }, '+ ignorar linhas…') : null);
        };
        // Ajuste de data: tabela de apoio da base com a chave (nomes do RM) + coluna da data provisória + coluna da data correta
        const fixHost = h('div', { class: 'lv-excl' });
        const dateFields = () => allFields().filter((f) => !f.key && f.kind === 'date');
        const drawFix = () => {
          const fx = tr.dateFix;
          if (!fx) { fill(fixHost, dateFields().length ? h('button', { class: 'lv-link', type: 'button', title: 'Quando a carga subiu com uma data provisória e uma tabela da base guarda, por chave, a data provisória e a correta', onclick: () => { tr.dateFix = { field: dateFields()[0].rm, table: '', wrong: '', right: '' }; drawFix(); } }, '+ ajuste de data…') : ''); return; }
          const fsel = h('select', null, dateFields().map((f) => h('option', { value: f.rm, selected: f.rm === fx.field }, f.rm)));
          const inp = (k, ph, w) => { const i = h('input', { type: 'text', class: 'mono', value: fx[k] || '', placeholder: ph, maxlength: 128, style: `width:${w}` }); i.oninput = () => { fx[k] = i.value; }; return i; };
          fsel.onchange = () => { fx.field = fsel.value; };
          fill(fixHost, h('div', { class: 'lv-excl-row' }, h('span', { class: 'small muted' }, 'Ajuste de data:'), fsel, h('span', { class: 'small muted' }, 'pela tabela'), inp('table', 'tabela de apoio na base', '14em'),
            h('span', { class: 'small muted' }, 'provisória'), inp('wrong', 'coluna', '10em'), h('span', { class: 'small muted' }, 'correta'), inp('right', 'coluna', '10em'),
            h('button', { class: 'lv-link', type: 'button', onclick: () => { delete tr.dateFix; drawFix(); } }, 'remover')),
          h('p', { class: 'muted small' }, 'A tabela de apoio precisa das colunas da chave com os nomes do RM. No RM: data correta = ajustada; data provisória = pendente (não conta como DIVERGE); outra data = DIVERGE. Só leitura: nada é alterado no RM.'));
        };
        const fieldsHost = h('div', { class: 'lv-fields' });
        const drawFields = () => fill(fieldsHost, ...allFields().filter((f) => !f.key || f.modes.length > 1).map(fieldCtl));
        // + campo: colunas da carga que o modelo não usa (lidas da base, só leitura), com sugestão de coluna do RM e tipo.
        const addHost = h('div', { class: 'lv-add' });
        const openAdd = () => busy(addBtn, async () => {
          const ctx = ctxOf();
          if (!ctx.connectionId) throw new Error('Escolha a conexão da base de migração (passo 1).');
          const r = await api('POST', `${BASE}/folha/columns`, { ...ctx, database: dbOf(), table: t.table });
          const taken = new Set(extra.map((e) => e.src.toLowerCase()));
          const free = r.zCols.filter((c) => !c.used && !taken.has(c.name.toLowerCase()));
          if (!free.length) { fill(addHost, h('span', { class: 'muted small' }, `Todas as colunas de ${r.source} já são comparadas.`)); return; }
          const zSel = h('select', null, h('option', { value: '' }, `coluna da carga (${free.length})…`), free.map((c, i) => h('option', { value: String(i) }, `${c.name} · ${c.type}`)));
          const rmIn = h('input', { type: 'text', class: 'mono lv-rmcol', placeholder: 'coluna no RM', maxlength: 64, list: `lv-rmcols-${t.table}` });
          const dl = h('datalist', { id: `lv-rmcols-${t.table}` }, (r.rmCols || []).filter((c) => !c.used).map((c) => h('option', { value: c.name.toUpperCase() })));
          const kSel = h('select', null, Object.entries(KIND_TXT).map(([k, v]) => h('option', { value: k }, v)));
          zSel.onchange = () => { const c = free[Number(zSel.value)]; if (!c) return; if (c.suggest.rm) rmIn.value = c.suggest.rm; kSel.value = c.suggest.kind; rmIn.focus(); };
          const ok = h('button', { class: 'btn sm', type: 'button', onclick: () => {
            const c = free[Number(zSel.value)]; const rm = rmIn.value.trim().toUpperCase();
            if (!c) return toast('Escolha a coluna da carga.', 'error');
            if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(rm)) return toast('Coluna do RM: letras, números e _ (começa com letra).', 'error');
            if (allFields().some((f) => f.rm === rm)) return toast(`${rm} já é comparado nesta tabela.`, 'error');
            extra.push({ rm, src: c.name, kind: kSel.value }); fill(addHost); drawFields(); drawEx();
          } }, 'Adicionar');
          fill(addHost, h('div', { class: 'lv-excl-row' }, h('span', { class: 'small muted' }, 'Comparar'), zSel, h('span', { class: 'small muted' }, 'com o RM'), rmIn, dl, kSel, ok,
            h('button', { class: 'lv-link', type: 'button', onclick: () => fill(addHost) }, 'cancelar')),
          h('p', { class: 'muted small' }, r.rmCopy ? 'Entra na próxima extração (Conferir → Executar); até lá a validação avisa que a cópia do RM não tem a coluna.' : 'A cópia do RM ainda não existe nesta base: o campo entra na primeira extração.'));
        }, '…');
        const addBtn = h('button', { class: 'lv-link', type: 'button', title: 'Comparar mais uma coluna da carga com uma coluna do RM (campo de valor)', onclick: () => openAdd() }, '+ campo…');
        const sqlBtn = h('button', { class: 'lv-link', type: 'button', title: 'Mostra o SQL desta comparação (consulta no RM, FALTA e DIVERGE) com as regras da tela', onclick: (e) => busy(e.currentTarget, () => {
          const ctx = ctxOf();
          if (!ctx.connectionId) throw new Error('Escolha a conexão da base de migração (passo 1).');
          return showFolhaSql(t.table, { ...ctx, database: dbOf() }, work, scope, db.v);
        }, '…') }, 'Ver SQL');
        drawFields(); drawEx(); drawFix();
        const wide = allFields().length > 12;
        const filter = wide ? h('input', { type: 'search', class: 'lv-filter', placeholder: 'filtrar campo…', 'aria-label': `Filtrar campos de ${t.table}`,
          oninput: (e) => { const q = e.currentTarget.value.trim().toUpperCase(); for (const el of fieldsHost.children) el.hidden = !!q && !String(el.dataset.rm || '').includes(q); } }) : null;
        return h('div', { class: `lv-rule${wide ? ' wide' : ''}` },
          h('div', { class: 'lv-rule-head' }, h('span', { class: 'mono lv-strong' }, t.table), h('span', { class: 'muted small' }, `${t.title} · chave ${keys.map((f) => f.rm).join(' + ')}`), h('span', { class: 'lv-rule-tools' }, filter, extra.length < 15 ? addBtn : null, sqlBtn)),
          fieldsHost, addHost, exHost, fixHost);
      });
      const save = h('button', { class: 'btn primary sm', type: 'button' }, 'Salvar regras');
      save.onclick = () => busy(save, async () => { const r = await api('PUT', `${BASE}/folha/rules`, { database: dbOf(), rules: { tables: work, scope, ...(db.v ? { rmDb: db.v } : {}) } }); rules = r.rules; setCount(); draw(); toast('Regras salvas para esta base.', 'ok'); });
      const reset = h('button', { class: 'btn ghost sm', type: 'button' }, 'Voltar ao padrão');
      reset.onclick = () => busy(reset, async () => {
        if (!(await confirmDialog({ title: 'Voltar ao padrão', message: `Apagar os ajustes de comparação e o escopo da base ${dbOf()}? A comparação volta a ser a do modelo.`, okText: 'Voltar ao padrão' }))) return;
        const r = await api('PUT', `${BASE}/folha/rules`, { database: dbOf(), rules: { tables: {} } }); rules = r.rules; setCount(); draw();
      });
      fill(host, h('p', { class: 'muted small' }, 'Valem para a base ', h('b', null, dbOf()), '. A chave (PK do RM) é sempre comparada e separa FALTA (vai no TXT complementar) de DIVERGE (existe no RM com outro valor). Datas comparam o dia; em valores, vazio conta como 0.'),
        scHost, dbHost, h('div', { class: 'lv-rules-list' }, list), h('div', { class: 'inline' }, save, reset));
    }
    const el = h('details', { class: 'lv-rules', ontoggle: (e) => { if (e.currentTarget.open) load().catch(fail); } },
      h('summary', null, h('b', null, 'Regras de comparação'), count, h('span', { class: 'muted small' }, 'quem fez a migração, o que comparar em cada tabela, tolerâncias e linhas a ignorar')), host);
    load().catch(() => {});
    return { el, reload: () => load(true).catch(() => {}) };
  }

  function body(sys) {
    const L = last();
    // ---- 1. Conexões ----
    const rmSel = h('select', { onchange: () => { saveLast({ rmId: rmSel.value }); LV.plan = null; drawPlan(); refresh(); } },
      h('option', { value: '' }, LV.state.rm.length ? 'Escolha a conexão do RM…' : 'Nenhuma conexão do RM cadastrada'),
      LV.state.rm.map((c) => h('option', { value: c.id, selected: c.id === L.rmId }, `${c.name} — ${c.url} (${c.user})`)));
    const rmStatus = h('span', { class: 'muted small' });
    const rmButtons = h('div', { class: 'inline' },
      h('button', { class: 'btn', onclick: () => rmDialog(null) }, 'Nova'),
      h('button', { class: 'btn', onclick: () => { const c = LV.state.rm.find((x) => x.id === rmSel.value); if (c) rmDialog(c); else toast('Escolha uma conexão do RM.', 'error'); } }, 'Editar'),
      h('button', { class: 'btn', onclick: (e) => busy(e.currentTarget, async () => {
        if (!rmSel.value) throw new Error('Escolha uma conexão do RM.');
        const r = await api('POST', `${BASE}/rm/${rmSel.value}/test`);
        fill(rmStatus, r.ok ? pill('ok', `Conectado (${r.ms} ms)`) : pill('overdue', 'Falhou', r.error), r.ok ? null : h('span', null, ` ${r.error}`));
        LV.tested.rm = r.ok ? rmSel.value : null; refresh();
      }, 'Testando…') }, 'Testar'),
      h('button', { class: 'btn ghost', onclick: async () => {
        const c = LV.state.rm.find((x) => x.id === rmSel.value); if (!c) return;
        if (!(await confirmDialog({ title: 'Remover conexão do RM', message: `Remover “${c.name}”? A senha salva é descartada.`, okText: 'Remover', danger: true }))) return;
        try { await api('DELETE', `${BASE}/rm/${c.id}`); toast('Conexão removida.', 'ok'); rerender(); } catch (e) { fail(e); }
      } }, 'Remover'));
    const sqlConns = LV.conns.filter((c) => c.server);
    const connSel = h('select', { onchange: () => { const c = LV.conns.find((x) => x.id === connSel.value); if (c && c.database && !dbIn.value) { dbIn.value = c.database; dbIn.dispatchEvent(new Event('change')); } saveLast({ connectionId: connSel.value }); LV.plan = null; drawPlan(); refresh(); } },
      h('option', { value: '' }, sqlConns.length ? 'Escolha a conexão da base de migração…' : 'Nenhuma conexão cadastrada'),
      sqlConns.map((c) => h('option', { value: c.id, selected: c.id === L.connectionId }, `${c.name} — ${c.server}${c.env ? ` [${c.env}]` : ''}`)));
    const dbIn = h('input', { type: 'text', value: L.database || '', placeholder: 'Banco da base de migração', onchange: () => { saveLast({ database: dbIn.value.trim() }); LV.plan = null; drawPlan(); } });
    const baseStatus = h('span', { class: 'muted small' });
    const testBase = h('button', { class: 'btn', onclick: (e) => busy(e.currentTarget, async () => {
      const r = await api('POST', `${BASE}/base/test`, { connectionId: connSel.value, database: dbIn.value.trim() });
      fill(baseStatus, r.ok ? pill('ok', `Conectado como ${r.login}`) : pill('overdue', 'Falhou', r.error),
        r.ok ? h('span', null, ` · ${r.connectedTo} · ${r.database}${r.canCreate && r.canAlter && r.canInsert ? ' · pode criar/gravar tabelas' : ' · SEM permissão para criar/gravar tabelas'}`) : h('span', null, ` ${r.error}`));
      LV.tested.base = r.ok ? `${connSel.value}|${dbIn.value.trim()}` : null; refresh();
    }, 'Testando…') }, 'Testar');

    // ---- 2. Parâmetros ----
    // uma ou várias coligadas ("1, 2, 5"): o RM traz só elas e a validação conta só elas na carga (com a quebra por coligada)
    const colIn = h('input', { type: 'text', value: L.coligadas ?? (L.coligada ?? ''), placeholder: 'Ex.: 1 ou 1, 2, 5', onchange: () => { saveLast({ coligadas: colIn.value.trim() }); LV.plan = null; drawPlan(); } });
    const perIn = h('input', { type: 'text', value: L.periods || '', placeholder: "Ex.: 2026, 2027 (vazio = todos)", onchange: () => { saveLast({ periods: perIn.value }); LV.plan = null; drawPlan(); } });
    const outF = pathField({ value: L.outDir || '', kind: 'folder', title: 'Pasta de saída da Validação de Carga' });
    outF.input.addEventListener('change', () => { saveLast({ outDir: outF.get() }); LV.plan = null; drawPlan(); refresh(); });
    // tabelas escolhidas: só as deste sistema (a escolha salva pode ser do outro); nenhuma salva = todas
    const savedTables = (Array.isArray(L.tables) ? L.tables : []).filter((t) => sys.tables.some((x) => x.table === t));
    const chosen = new Set(savedTables.length ? savedTables : sys.tables.map((t) => t.table));
    const cbs = new Map();
    const groupUi = groupsOf(sys).map(([name, list]) => {
      const count = h('span', { class: 'lv-count' });
      const toggle = h('button', { class: 'lv-link', type: 'button', onclick: () => { const allOn = list.every((t) => chosen.has(t.table)); list.forEach((t) => (allOn ? chosen.delete(t.table) : chosen.add(t.table))); syncTables(); } });
      const items = list.map((t) => {
        const cb = h('input', { type: 'checkbox', checked: chosen.has(t.table), onchange: (e) => { if (e.target.checked) chosen.add(t.table); else chosen.delete(t.table); syncTables(); } });
        cbs.set(t.table, cb);
        return h('label', { class: 'lv-tbl', title: `Consulta temporária no RM: ${t.code}${t.validations.length ? `\nValidação: ${t.validations.join(', ')}` : '\nSem validação no modelo: só extrai do RM'}` },
          cb, h('span', { class: 'lv-tbl-txt' }, h('span', { class: 'mono lv-tbl-name' }, t.table), t.desc ? h('span', { class: 'lv-tbl-desc' }, t.desc) : null),
          t.validations.length ? null : h('span', { class: 'lv-tag', title: 'O modelo não tem consulta de validação para esta tabela' }, 'só extrai'));
      });
      const update = () => { const n = list.filter((t) => chosen.has(t.table)).length; count.textContent = `${n}/${list.length}`; count.classList.toggle('on', n > 0); toggle.textContent = n === list.length ? 'desmarcar' : 'marcar todas'; };
      return { el: h('fieldset', { class: 'lv-group' }, h('legend', null, h('span', null, name), count, toggle), h('div', { class: 'lv-group-items' }, items)), update };
    });
    const tblTotal = h('span', { class: 'lv-count on' });
    function syncTables() {
      for (const [t, cb] of cbs) cb.checked = chosen.has(t);
      groupUi.forEach((g) => g.update());
      tblTotal.textContent = `${chosen.size} de ${sys.tables.length}`;
      saveLast({ tables: [...chosen] }); LV.plan = null; drawPlan(); refresh();
    }
    const allBtn = (on) => h('button', { class: 'btn ghost sm', type: 'button', onclick: () => { if (on) sys.tables.forEach((t) => chosen.add(t.table)); else chosen.clear(); syncTables(); } }, on ? 'Todas' : 'Nenhuma');

    // coligadas conferidas na hora (o servidor valida de novo): chips com as que vão entrar, ou o erro
    const colInfo = h('div', { class: 'lv-colinfo' });
    const rulesUi = sys.model ? folhaRulesUi(sys, () => dbIn.value.trim(), () => ({ connectionId: connSel.value, coligadas: colIn.value })) : null;
    if (rulesUi) dbIn.addEventListener('change', () => rulesUi.reload());
    colIn.addEventListener('input', () => refresh());
    dbIn.addEventListener('input', () => refresh());

    // estado de cada passo (selo no cabeçalho) e o que ainda falta para conferir
    const badge1 = h('span'); const badge2 = h('span'); const missingHint = h('span', { class: 'muted small' });
    LV.tested = LV.tested || {};
    function refresh() {
      const cols = parseColigadas(colIn.value);
      fill(colInfo, ...(cols.error ? [h('span', { class: 'lv-colerr' }, cols.error)]
        : cols.list.length ? [h('span', { class: 'muted small' }, `${cols.list.length} coligada(s):`), ...cols.list.map((c) => h('span', { class: 'lv-colchip' }, String(c)))] : []));
      const connOk = !!(rmSel.value && connSel.value && dbIn.value.trim());
      const tested = LV.tested.rm === rmSel.value && LV.tested.base === `${connSel.value}|${dbIn.value.trim()}`;
      fill(badge1, connOk ? pill('ok', tested ? 'Testado' : 'Escolhido', tested ? 'RM e base testados nesta tela' : 'Conexões escolhidas (use Testar para conferir)') : pill('soon', 'Falta escolher'));
      const miss = [];
      if (!rmSel.value) miss.push('conexão do RM');
      if (!connSel.value || !dbIn.value.trim()) miss.push('base de migração');
      if (cols.error || !cols.list.length) miss.push('coligada(s)');
      if (!chosen.size) miss.push('tabelas');
      if (!outF.get()) miss.push('pasta de saída');
      const p2 = !cols.error && cols.list.length && chosen.size && outF.get();
      fill(badge2, p2 ? pill('ok', `${chosen.size} tabela(s) · ${cols.list.length} coligada(s)`) : pill('soon', 'Falta preencher'));
      conferir.disabled = miss.length > 0;
      soValidar.disabled = !connSel.value || !dbIn.value.trim() || !chosen.size || !outF.get() || !!cols.error;
      missingHint.textContent = miss.length ? `Para conferir, falta: ${miss.join(', ')}.` : '';
    }
    const params = () => ({ system: sys.id, rmId: rmSel.value, connectionId: connSel.value, database: dbIn.value.trim(), coligadas: colIn.value.trim(), periods: sys.usesPeriods ? perIn.value : '', outDir: outF.get(), tables: sys.tables.map((t) => t.table).filter((t) => chosen.has(t)) });

    // ---- 3. Conferir / executar ----
    const planHost = h('div'); const jobHost = h('div');
    const auth = h('input', { type: 'checkbox' });
    function drawPlan() {
      const p = LV.plan;
      if (!p) { fill(planHost, h('p', { class: 'muted' }, 'Clique em “Conferir” para ver o que será feito. A conferência só lê a base e conta as linhas no RM (uma consulta temporária de contagem por tabela, uma por vez, criada e apagada). Nada é gravado na base nem fica no RM.')); return; }
      auth.checked = false;
      fill(planHost, 
        h('dl', { class: 'lv-kv' },
          h('dt', null, 'RM'), h('dd', null, h('span', { class: 'mono' }, p.rm.url), h('span', { class: 'muted' }, ` · usuário ${p.rm.user} · ${N(p.rm.consultas)} consulta(s) ZMV.* já no RM`)),
          h('dt', null, 'Base'), h('dd', null, `${p.target.connectionName} · ${p.target.server} · `, h('b', null, p.target.database), h('span', { class: 'muted' }, ` · login ${p.target.login} `), pill(p.target.env === 'prod' ? 'prod' : p.target.env === 'local' ? 'local' : 'soon', p.target.env || '—')),
          h('dt', null, 'Coligada(s)'), h('dd', null, h('b', null, (p.params.coligadas || [p.params.coligada]).join(', ')), !sys.usesPeriods ? null : h('span', { class: 'muted' }, p.params.periods.length ? ` · períodos ${p.params.periods.join(', ')}` : ' · todos os períodos')),
          h('dt', null, 'Saída'), h('dd', null, h('span', { class: 'mono' }, p.outDir))),
        p.warnings.length ? h('ul', { class: 'lv-callout warn' }, p.warnings.map((w) => h('li', null, w))) : null,
        h('div', { class: 'lv-tablewrap' }, h('table', { class: 'lv-table' },
          h('thead', null, h('tr', null, h('th', null, 'Tabela'), h('th', null, 'Consulta temporária no RM'), h('th', { class: 'num' }, 'Linhas no RM'), h('th', { class: 'num' }, 'Partes'), h('th', { class: 'num' }, 'Linhas hoje na base'), h('th', null, 'Validação'), h('th', { class: 'num' }, 'Carga'))),
          // tabela sem validação no modelo (ex.: PFHSTNDP da Folha) também aparece: uma linha com "sem validação"
          h('tbody', null, p.tables.flatMap((t) => { const vs = t.validations.length ? t.validations : [null]; return vs.map((v, i) => h('tr', null,
            i === 0 ? h('td', { class: 'mono', rowspan: vs.length }, t.table) : null,
            i === 0 ? h('td', { class: 'mono', rowspan: vs.length }, t.code) : null,
            i === 0 ? h('td', { class: 'num', rowspan: vs.length }, t.countError ? pill('overdue', 'erro', t.countError) : N(t.rmRows)) : null,
            i === 0 ? h('td', { class: 'num', rowspan: vs.length, title: t.partColumn ? `Dividida por faixas de ${t.partColumn} (até ${N(p.rowsPerPart)} linhas por parte)` : 'Sem coluna de divisão: uma chamada só' }, t.parts === null ? '—' : t.parts > 1 ? pill('soon', N(t.parts)) : '1') : null,
            i === 0 ? h('td', { class: 'num', rowspan: vs.length }, t.current === null ? 'nova' : N(t.current)) : null,
            v ? h('td', null, v.label, ' ', h('span', { class: 'muted small mono' }, v.source)) : h('td', { class: 'muted' }, 'sem validação no modelo (só extrai)'), h('td', { class: 'num' }, v ? N(v.carga) : '—'))); })))),
        h('label', { class: 'check lv-auth' }, auth, h('span', null, h('b', null, 'Autorizo '), `criar, executar e apagar ${N(p.tables.reduce((n, t) => n + (t.parts || 0), 0))} consulta(s) temporária(s) ZMV.* no RM do cliente, uma por vez, e SUBSTITUIR ${p.tables.length} tabela(s) na base ${p.target.database} (uma cópia CSV da tabela atual é gravada antes, na pasta de saída).`)),
        h('div', { class: 'inline' }, h('button', { class: 'btn primary', disabled: !p.canExecute, onclick: (e) => busy(e.currentTarget, execute, 'Iniciando…') }, 'Extrair do RM e validar')));
    }
    async function execute() {
      const p = LV.plan;
      if (!auth.checked) throw new Error('Marque a autorização antes de executar.');
      let r;
      try { r = await api('POST', `${BASE}/plans/${p.planId}/execute`, { hash: p.hash, authorized: true }); } catch (e) {
        if (e.code !== 'LV_CONFIRM') throw e;
        if (!(await confirmDialog({ title: 'Confirmar Validação de Carga', message: e.message, okText: 'Executar', danger: true }))) return;
        r = await api('POST', `${BASE}/plans/${p.planId}/execute`, { hash: p.hash, authorized: true, confirmed: true });
      }
      LV.plan = null; drawPlan(); follow(r.jobId);
    }
    function follow(jobId) {
      clearTimeout(LV.poll);
      if (LV.jobId !== jobId) { LV.jobId = jobId; LV.vfilter = 'all'; LV.vopen = new Set(); LV.extOpen = undefined; } // trabalho novo: visão padrão
      const tick = async () => {
        let j; try { j = await api('GET', `${BASE}/jobs/${jobId}`); } catch (e) { fail(e); return; }
        LV.job = j; drawJob();
        if (j.kind === 'precheck' && j.status === 'done' && j.result && j.result.plan) { LV.plan = j.result.plan; drawPlan(); }
        if (j.status === 'running' && document.body.contains(jobHost)) LV.poll = setTimeout(tick, 1000);
      };
      tick();
    }
    // ---- Resultado do trabalho: resumo no topo → validação (principal) → extração (recolhível) → arquivos → registro ----
    const copyText = (text, msg) => navigator.clipboard.writeText(text).then(() => toast(msg, 'ok'), fail);
    const pctOf = (carga, missing) => (carga ? (100 * (carga - missing)) / carga : null);
    // faixas: 100% = ok · 50%–99,9% = parcial · abaixo de 50% = crítico
    const tone = (p, diverge) => (p === null ? 'none' : p >= 99.95 ? (diverge ? 'warn' : 'ok') : p >= 50 ? 'warn' : 'bad');
    // Folha: NO RM = chave existe no RM (DIVERGE está no RM); % = NO RM / base (carga sem a falta do cliente). Resultado antigo (sem inRm): conta de antes.
    const inRmOf = (x) => (x.inRm !== undefined ? x.inRm : (x.carga || 0) - (x.missing || 0) - (x.cliente || 0));
    const pctFolha = (x) => (x.inRm !== undefined ? pctOf(x.base, x.base - x.inRm) : pctOf((x.carga || 0) - (x.cliente || 0), x.missing || 0));
    const fmtPct = (p) => (p === null ? '—' : `${p.toFixed(1).replace('.', ',')}%`);
    // barra do "% no RM": verde = tudo subiu, laranja = parcial, vermelho = nada subiu
    const meter = (p, title, diverge) => h('div', { class: `lv-meter ${tone(p, diverge)}`, title: title || (p !== null && p >= 99.95 && diverge ? `${N(diverge)} diverge: conferir` : null) },
      h('span', { class: 'lv-meter-bar' }, h('span', { style: `width:${p === null ? 0 : Math.max(0, Math.min(100, p))}%` })), h('span', { class: 'lv-meter-val' }, fmtPct(p)));
    // situação curta da extração (o texto completo vai como detalhe, quebrando linha)
    const extState = (e) => e.state || (e.status.startsWith('gravada') ? 'ok' : /SEM LINHAS|NÃO SUBSTITUÍDA/.test(e.status) ? 'empty' : /cancelad/i.test(e.status) ? 'cancelled' : 'error');
    const EXT = { ok: ['ok', 'Gravada'], empty: ['soon', 'RM sem linhas'], error: ['overdue', 'Erro'], cancelled: ['none', 'Cancelada'] };
    const detailOf = (s) => String(s).replace(/^[^:]*:\s*/, '');

    function kpis(res) {
      const ext = res.extraction || []; const val = res.validation || [];
      const done = val.filter((v) => !v.error);
      const carga = done.reduce((s, v) => s + (v.carga || 0), 0); const miss = done.reduce((s, v) => s + (v.missing || 0), 0);
      const scoped = done.some((v) => v.cliente !== undefined); const cli = done.reduce((s, v) => s + (v.cliente || 0), 0);
      const fo0 = done.filter((v) => v.folha);
      const p = fo0.length && fo0.length === done.length
        ? pctOf(fo0.reduce((s, v) => s + (v.inRm !== undefined ? v.base : (v.carga || 0) - (v.cliente || 0)), 0), fo0.reduce((s, v) => s + (v.inRm !== undefined ? v.base - v.inRm : v.missing || 0), 0))
        : pctOf(carga - cli, miss);
      const dvAll = fo0.reduce((s, v) => s + (v.diverge || 0), 0);
      const count = (st) => ext.filter((e) => extState(e) === st).length;
      const card = (label, value, sub, cls) => h('div', { class: `lv-kpi ${cls || ''}` }, h('span', { class: 'lv-kpi-label' }, label), h('span', { class: 'lv-kpi-value' }, value), sub ? h('span', { class: 'lv-kpi-sub' }, sub) : null);
      const cards = [];
      if (ext.length) cards.push(card('Tabelas', N(ext.length), [count('ok') ? `${count('ok')} gravada(s)` : null, count('empty') ? `${count('empty')} sem linhas no RM` : null, count('error') ? `${count('error')} com erro` : null].filter(Boolean).join(' · '), count('error') ? 'bad' : ''));
      const fo = done.filter((v) => v.folha);
      if (val.length && fo.length) {
        const fa = fo.reduce((s, v) => s + (v.falta || 0), 0); const dv = fo.reduce((s, v) => s + (v.diverge || 0), 0);
        cards.push(card('Carga comparada', N(carga), `${done.length} de ${val.length} validação(ões)`));
        cards.push(card('Falta no RM', N(fa), fa ? 'vai no TXT complementar' : 'nenhuma chave faltando', fa ? 'bad' : 'ok'));
        cards.push(card('Diverge', N(dv), dv ? 'no RM com outro valor: conferir' : 'nenhum valor diferente', dv ? 'warn' : 'ok'));
        if (scoped) cards.push(card('Do cliente', N(cli), cli ? 'falta do cliente fora da % e do TXT' : 'nenhuma diferença do cliente'));
        cards.push(h('div', { class: `lv-kpi ${tone(p, dvAll)}` }, h('span', { class: 'lv-kpi-label' }, scoped ? 'Migração no RM' : 'No RM'), h('span', { class: 'lv-kpi-value' }, fmtPct(p)), meter(p, null, dvAll)));
      } else if (val.length) {
        cards.push(card('Carga comparada', N(carga), `${done.length} de ${val.length} validação(ões)`));
        cards.push(card('Não subiu', N(miss), miss ? 'linhas da carga fora do RM' : 'tudo da carga está no RM', miss ? 'bad' : 'ok'));
        cards.push(h('div', { class: `lv-kpi ${tone(p)}` }, h('span', { class: 'lv-kpi-label' }, 'No RM'), h('span', { class: 'lv-kpi-value' }, fmtPct(p)), meter(p)));
      }
      if (res.snapshot) cards.push(card('Consultas ZMV.* no RM', res.snapshot.leftovers.length ? 'Sobrou' : 'Limpo', res.snapshot.leftovers.length ? res.snapshot.leftovers.join(', ') : `${N(res.snapshot.before)} antes · ${N(res.snapshot.after)} depois`, res.snapshot.leftovers.length ? 'bad' : 'ok'));
      return cards.length ? h('div', { class: 'lv-kpis' }, cards) : null;
    }

    // filtro da lista de validações (fica entre redesenhos)
    const VFILTERS = [['all', 'Todas'], ['pend', 'Com pendência'], ['ok', 'Sem pendência'], ['skip', 'Não validadas']];
    const vMatch = (v, f) => (f === 'all' ? true : f === 'skip' ? !!v.error : f === 'ok' ? !v.error && !v.missing : !v.error && v.missing > 0);
    // origem da carga só quando foge do padrão ZMIGRA_<tabela> (ex.: ZPESSOA, ZMIGRA_SPESSOA_SALUNO, SNOTAETAPA (FALTAS…))
    const srcLine = (v) => (v.source && v.source !== `ZMIGRA_${v.label}` ? h('div', { class: 'lv-sub' }, 'carga: ', h('span', { class: 'mono' }, v.source)) : null);
    function validationBlock(val) {
      LV.vfilter = LV.vfilter || 'all'; LV.vopen = LV.vopen || new Set();
      const f = LV.vfilter; const scoped = val.some((v) => v.cliente !== undefined);
      const chips = h('div', { class: 'lv-chips', role: 'tablist' }, VFILTERS.map(([id, name]) => {
        const n = val.filter((v) => vMatch(v, id)).length;
        return h('button', { class: `lv-chip${f === id ? ' on' : ''}`, onclick: () => { LV.vfilter = id; drawJob(); } }, name, h('span', { class: 'lv-chip-n' }, String(n)));
      }));
      const rows = [];
      for (const v of val.filter((x) => vMatch(x, f))) {
        if (v.error) {
          rows.push(h('tr', { class: 'lv-row-skip' }, h('td', null, h('span', { class: 'mono lv-strong' }, v.label), srcLine(v)), h('td', { colspan: 4 }, pill(v.skipped ? 'soon' : 'overdue', v.skipped ? 'Não validada' : 'Erro'), h('div', { class: 'lv-sub' }, v.error))));
          continue;
        }
        if (v.folha) { rows.push(...folhaRow(v, scoped)); continue; }
        const p = pctOf(v.carga, v.missing);
        const byC = (v.byColigada || []).filter(Boolean);
        const multi = byC.length > 1; const key = v.label; const open = LV.vopen.has(key);
        const toggle = multi ? h('button', { class: 'lv-toggle', 'aria-expanded': String(open), onclick: () => { if (open) LV.vopen.delete(key); else LV.vopen.add(key); drawJob(); } }, `${open ? '▾' : '▸'} ${byC.length} coligadas`) : null;
        rows.push(h('tr', { class: `lv-row ${tone(p)}` },
          h('td', null, h('span', { class: 'mono lv-strong' }, v.label), srcLine(v),
            v.rmEmpty || v.scoped === false ? h('div', { class: 'lv-tags' },
              v.rmEmpty ? h('span', { class: 'lv-tag bad', title: 'O RM não tem linhas desta tabela nas coligadas escolhidas: toda a carga delas conta como "não subiu"' }, 'RM sem linhas') : null,
              v.scoped === false ? h('span', { class: 'lv-tag', title: 'A carga não tem a coluna CODCOLIGADA: comparada inteira' }, 'carga sem coligada') : null) : null,
            toggle || v.sqlText ? h('div', { class: 'lv-row-acts' }, toggle,
              v.sqlText ? h('button', { class: 'lv-toggle', title: 'Copia a consulta de comparação exata desta execução (USE do banco + filtro de coligadas), para rodar no SSMS', onclick: () => copyText(v.sqlText, `SQL de ${v.label} copiado: cole no SSMS.`) }, '⧉ Copiar SQL') : null) : null),
          h('td', { class: 'num' }, N(v.carga)), h('td', { class: 'num' }, N((v.carga || 0) - (v.missing || 0))),
          h('td', { class: 'num' }, v.missing ? h('span', { class: 'lv-bad-n' }, N(v.missing)) : '0'),
          h('td', null, meter(p, v.file ? `Linhas que não subiram: ${v.file}` : null))));
        if (multi && open) for (const b of byC) {
          const bp = pctOf(b.carga, b.missing);
          rows.push(h('tr', { class: `lv-row-sub${b.carga ? '' : ' off'}` },
            h('td', null, `coligada ${b.coligada}`, b.carga ? null : h('span', { class: 'lv-sub' }, ' · sem carga')),
            h('td', { class: 'num' }, N(b.carga)), h('td', { class: 'num' }, N(b.carga - b.missing)),
            h('td', { class: 'num' }, b.missing ? h('span', { class: 'lv-bad-n' }, N(b.missing)) : '0'),
            h('td', null, b.carga ? meter(bp) : h('span', { class: 'muted' }, '—'))));
        }
      }
      const isF = val.some((v) => v.folha);
      const zipBtn = isF && LV.job && LV.job.result && LV.job.result.hasTxt ? h('button', { class: 'btn sm', title: 'Todos os TXT complementares desta execução (COL_<n>\\<TABELA>_COL_<n>.txt, só FALTA) + RESUMO.txt', onclick: (e) => busy(e.currentTarget, () => download(`${BASE}/jobs/${LV.job.id}/complemento.zip`, 'COMPLEMENTO.zip'), 'Gerando…') }, '⬇ Complemento (.zip)') : null;
      return h('section', { class: 'lv-block' },
        h('div', { class: 'lv-block-head' }, h('h3', null, 'Validação: carga × RM'), chips, zipBtn),
        rows.length ? h('div', { class: 'lv-tablewrap' }, h('table', { class: 'lv-table' },
          h('thead', null, h('tr', null, h('th', null, 'Tabela'), h('th', { class: 'num' }, 'Carga'), h('th', { class: 'num' }, 'No RM'),
            ...(isF ? [h('th', { class: 'num', title: 'Chave não existe no RM: vai no TXT complementar' }, 'Falta'), h('th', { class: 'num', title: 'Chave existe no RM com outro valor: conferir (CSV)' }, 'Diverge'), ...(scoped ? [h('th', { class: 'num', title: 'Diferença explicada por lançamento do cliente no RM: a falta do cliente fica fora da % e do TXT' }, 'Do cliente')] : [])] : [h('th', { class: 'num' }, 'Não subiu')]),
            h('th', { class: 'lv-col-meter', title: isF ? 'Linhas da carga com a chave no RM (Diverge conta: está no RM). Laranja em 100% = tem divergência para conferir' : scoped ? 'Sobre a carga sem as linhas do cliente' : null }, '% no RM'), isF ? h('th', null, 'Baixar') : null)),
          h('tbody', null, rows))) : h('p', { class: 'muted' }, 'Nenhuma validação neste filtro.'));
    }
    // Linha da Folha: Falta (TXT) e Diverge (planilha) separados; avisos e regras num selo discreto; coligadas recolhidas.
    function folhaRow(v, scoped) {
      const cell = (x) => (scoped ? [h('td', { class: 'num', title: x.clienteFalta !== undefined ? `${N(x.clienteFalta)} falta(s) e ${N(x.clienteDiverge)} divergência(s) explicadas por lançamento do cliente` : null }, x.cliente === undefined ? '—' : h('span', { class: 'muted' }, N(x.cliente)))] : []);
      const p = pctFolha(v);
      const byC = (v.byColigada || []).filter(Boolean);
      const multi = byC.length > 1; const key = v.label; const open = LV.vopen.has(key);
      const jobId = LV.job && LV.job.id; const dl = v.dl || {};
      const get = (i, name) => (e) => busy(e.currentTarget, () => download(`${BASE}/jobs/${jobId}/files/${i}`, name), '…');
      const txts = dl.txt || [];
      // várias coligadas: uma lista compacta (um botão por coligada poluía a linha); uma só: botão direto
      const txtPick = txts.length > 1 ? h('select', { class: 'lv-dl-sel', title: 'TXT complementar (layout do Hop) de uma coligada: só as linhas FALTA',
        onchange: async (e) => {
          const s = e.currentTarget; const t = txts.find((x) => String(x.i) === s.value); s.value = '';
          if (!t) return;
          s.disabled = true;
          try { await download(`${BASE}/jobs/${jobId}/files/${t.i}`, `${v.label}_COL_${t.coligada}.txt`); } catch (err) { fail(err); } finally { s.disabled = false; }
        } }, h('option', { value: '' }, `TXT (${txts.length})…`), txts.map((t) => h('option', { value: String(t.i) }, `Coligada ${t.coligada} · ${N(t.rows)} linha(s)`))) : null;
      const btns = [
        txtPick,
        ...(txts.length === 1 ? txts.map((t) => h('button', { class: 'btn ghost sm', title: `TXT complementar da coligada ${t.coligada}: ${N(t.rows)} linha(s) FALTA no layout do Hop`, onclick: get(t.i, `${v.label}_COL_${t.coligada}.txt`) }, 'TXT')) : []),
        dl.diverge !== null && dl.diverge !== undefined ? h('button', { class: 'btn ghost sm', title: 'Linhas DIVERGE (planilha): Resumo por campo e coligada, Divergências (carga × RM, uma linha por campo), Linhas completas e, com campos marcados “corrigir”, Fórmula Visual', onclick: get(dl.diverge, `DIVERGE_${v.label}.csv`) }, 'Diverge') : null,
        dl.cliente !== null && dl.cliente !== undefined ? h('button', { class: 'btn ghost sm', title: 'Diferenças explicadas por lançamento do cliente no RM, com o motivo e o usuário (CSV)', onclick: get(dl.cliente, `DO_CLIENTE_${v.label}.csv`) }, 'Cliente') : null,
        dl.ajuste !== null && dl.ajuste !== undefined ? h('button', { class: 'btn ghost sm', title: 'Ajuste de data: linhas da tabela de apoio que ainda não estão com a data correta no RM (pendentes, outra data ou fora do RM), com todas as colunas da tabela de apoio (CSV)', onclick: get(dl.ajuste, `AJUSTE_${v.label}.csv`) }, 'Ajuste') : null,
        dl.regras !== null && dl.regras !== undefined ? h('button', { class: 'btn ghost sm', title: 'Regras de importação: cada caso com a regra, se é ERRO DA CARGA ou OBSERVAÇÃO (já veio assim na carga) e os valores no RM e na carga (CSV)', onclick: get(dl.regras, `REGRAS_${v.label}.csv`) }, 'Regras') : null,
      ].filter(Boolean);
      const info = [...(v.warnings || []), ...(v.notes || [])];
      const toggle = multi ? h('button', { class: 'lv-toggle', 'aria-expanded': String(open), onclick: () => { if (open) LV.vopen.delete(key); else LV.vopen.add(key); drawJob(); } }, `${open ? '▾' : '▸'} ${byC.length} coligadas`) : null;
      const out = [h('tr', { class: `lv-row ${tone(p, v.diverge)}` },
        h('td', null, h('span', { class: 'mono lv-strong' }, v.label), srcLine(v),
          v.rmEmpty || (v.rules || []).length || info.length || v.excluded || v.dateFix || v.checks || v.fv ? h('div', { class: 'lv-tags' },
            v.rmEmpty ? h('span', { class: 'lv-tag bad', title: 'O RM não tem linhas desta tabela nas coligadas escolhidas: toda a carga delas é FALTA' }, 'RM sem linhas') : null,
            (v.rules || []).length || v.excluded ? h('span', { class: 'lv-tag', title: [...(v.rules || []), v.excluded ? `${v.excluded} linha(s) da carga ignorada(s) pelas regras` : null].filter(Boolean).join('\n') }, 'regras') : null,
            info.length ? h('span', { class: 'lv-tag warn', title: info.join('\n') }, `⚠ ${info.length}`) : null,
            v.dateFix ? (() => { const x = v.dateFix; const open = x.pendente + x.outra + x.falta;
              return h('span', { class: `lv-tag${x.outra ? ' bad' : open ? ' warn' : ''}`, title: [`Ajuste de data (${x.field} pela ${x.table}): ${N(x.total)} linha(s) da carga`, `ajustadas ${N(x.ajustado)} · pendentes ${N(x.pendente)} (RM ainda com a data provisória) · outra data ${N(x.outra)} · fora do RM ${N(x.falta)}`,
                ...x.byColigada.map((c) => `coligada ${c.coligada}: ajustadas ${N(c.ajustado)} · pendentes ${N(c.pendente)} · outra data ${N(c.outra)} · fora do RM ${N(c.falta)}`), 'Pendente não conta como DIVERGE: a linha subiu e só falta a data correta.'].join('\n') },
              open ? `ajuste: ${N(x.pendente)} pendente(s)${x.outra ? ` · ${N(x.outra)} outra data` : ''}` : 'ajuste: tudo ajustado'); })() : null,
            v.checks ? h('span', { class: `lv-tag${v.checks.erros ? ' bad' : ''}`, title: [`Regras de importação: ${v.checks.rules} conferida(s) no RM e na carga.`, 'ERRO DA CARGA = vale no RM e não na carga (a importação perdeu ou trocou o dado). OBSERVAÇÃO = já veio assim na carga (dado de origem): aparece, mas não conta como erro.',
              ...v.checks.byRule.map((r) => `${r.label}: ${N(r.erros)} erro(s) · ${N(r.observacoes)} observação(ões)`)].join('\n') },
            `regras: ${N(v.checks.erros)} erro(s) · ${N(v.checks.observacoes)} obs.`) : null,
            v.fv ? h('span', { class: `lv-tag${v.fv.skipped ? ' warn' : ''}`, title: [`Fórmula Visual (${v.fv.db === 'oracle' ? 'Oracle' : 'SQL Server'}): corrige no RM ${v.fv.fields.join(', ')}.`, `${N(v.fv.rows)} UPDATE(s) na aba Fórmula Visual do Diverge${v.fv.skipped ? ` · ${N(v.fv.skipped)} não gerado(s): valor não reconhecido, corrigir à mão` : ''}.`,
              ...v.fv.byColigada.map((c) => `coligada ${c.coligada}: ${N(c.rows)}`), v.fv.db === 'oracle' ? 'Rodar por coligada dentro de BEGIN … COMMIT; END;' : 'Rodar por coligada dentro de SET XACT_ABORT ON; BEGIN TRAN; … COMMIT;'].join('\n') },
            `fórmula: ${N(v.fv.rows)}`) : null) : null,
          toggle || v.sqlText ? h('div', { class: 'lv-row-acts' }, toggle,
            v.sqlText ? h('button', { class: 'lv-toggle', title: 'Copia as consultas FALTA e DIVERGE desta execução (USE do banco + coligadas + regras), para rodar no SSMS', onclick: () => copyText(v.sqlText, `SQL de ${v.label} copiado: cole no SSMS.`) }, '⧉ Copiar SQL') : null) : null),
        h('td', { class: 'num' }, N(v.carga)), h('td', { class: 'num', title: 'Chave existe no RM (igual ou com outro valor)' }, N(inRmOf(v))),
        h('td', { class: 'num' }, v.falta ? h('span', { class: 'lv-bad-n' }, N(v.falta)) : '0'),
        h('td', { class: 'num' }, v.diverge ? h('span', { class: 'lv-warn-n' }, N(v.diverge)) : '0'),
        ...cell(v),
        h('td', null, meter(p, null, v.diverge)),
        h('td', { class: 'lv-dl' }, btns.length ? btns : h('span', { class: 'muted' }, '—')))];
      if (multi && open) for (const b of byC) {
        const bp = pctFolha(b);
        out.push(h('tr', { class: `lv-row-sub${b.carga ? '' : ' off'}` },
          h('td', null, `coligada ${b.coligada}`, b.carga ? null : h('span', { class: 'lv-sub' }, ' · sem carga')),
          h('td', { class: 'num' }, N(b.carga)), h('td', { class: 'num' }, N(inRmOf(b))),
          h('td', { class: 'num' }, b.falta ? h('span', { class: 'lv-bad-n' }, N(b.falta)) : '0'),
          h('td', { class: 'num' }, b.diverge ? h('span', { class: 'lv-warn-n' }, N(b.diverge)) : '0'),
          ...cell(b),
          h('td', null, b.carga ? meter(bp, null, b.diverge) : h('span', { class: 'muted' }, '—')), h('td')));
      }
      return out;
    }
    function extractionBlock(ext) {
      const bad = ext.some((e) => extState(e) === 'error');
      const counts = Object.entries(EXT).map(([k, [, name]]) => [name, ext.filter((e) => extState(e) === k).length]).filter(([, n]) => n).map(([name, n]) => `${n} ${name.toLowerCase()}`).join(' · ');
      // aberta por padrão só quando há erro; a escolha do usuário vale entre redesenhos (filtros, recolher coligadas)
      return h('details', { class: 'lv-block lv-fold', open: (LV.extOpen ?? bad) || null, ontoggle: (ev) => { LV.extOpen = ev.currentTarget.open; } },
        h('summary', null, h('h3', null, 'Extração do RM → base'), h('span', { class: 'muted small' }, `${ext.length} tabela(s) · ${counts}`)),
        h('div', { class: 'lv-tablewrap' }, h('table', { class: 'lv-table' },
          h('thead', null, h('tr', null, h('th', null, 'Tabela'), h('th', { class: 'num' }, 'Linhas do RM'), h('th', null, 'Situação'))),
          h('tbody', null, ext.map((e) => { const [cls, name] = EXT[extState(e)]; return h('tr', null,
            h('td', { class: 'mono lv-strong' }, e.table), h('td', { class: 'num' }, N(e.rows)),
            h('td', null, pill(cls, name), h('div', { class: 'lv-sub' }, detailOf(e.status)))); })))));
    }
    function drawJob() {
      const j = LV.job; if (!j) { fill(jobHost, ); return; }
      const pct = j.total ? (100 * j.done) / j.total : 0;
      const label = { precheck: 'Conferência (contagem no RM, uma tabela por vez)', execute: 'Extração e validação', validate: 'Validação (só leitura)', complement: 'Complemento' }[j.kind];
      const st = { running: pill('soon', 'Em andamento'), done: pill('ok', 'Concluído'), error: pill('overdue', 'Erro'), cancelled: pill('soon', 'Cancelado') }[j.status];
      const res = j.result || {};
      const secs = j.startedAt && j.updatedAt ? Math.max(0, Math.round((j.updatedAt - j.startedAt) / 1000)) : null;
      const dur = secs === null ? null : secs < 60 ? `${secs} s` : `${Math.floor(secs / 60)} min ${String(secs % 60).padStart(2, '0')} s`;
      fill(jobHost, h('div', { class: 'card lv-job' },
        h('div', { class: 'lv-job-head' }, h('h2', null, label), st, dur && j.status !== 'running' ? h('span', { class: 'muted small' }, dur) : null, h('span', { class: 'grow' }),
          j.status === 'running' ? h('button', { class: 'btn ghost sm', onclick: () => api('POST', `${BASE}/jobs/${j.id}/cancel`).catch(fail) }, 'Cancelar') : null),
        j.status === 'running' ? h('div', null, h('div', { class: 'progress' }, h('div', { style: `width:${pct}%` })), h('div', { class: 'muted small' }, j.current || '…')) : null,
        j.error ? h('p', { class: 'lv-callout bad' }, j.error) : null,
        j.kind !== 'precheck' && j.status !== 'running' ? kpis(res) : null,
        res.validation ? validationBlock(res.validation) : null,
        res.extraction ? extractionBlock(res.extraction) : null,
        res.rows ? h('section', { class: 'lv-block' }, h('div', { class: 'lv-block-head' }, h('h3', null, 'Complemento: TXT × RM')),
          h('div', { class: 'lv-tablewrap' }, h('table', { class: 'lv-table' },
            h('thead', null, h('tr', null, ['TXT', 'No RM', 'Linhas no TXT', 'A subir', 'Só no RM', 'Situação'].map((x, i) => h('th', { class: i && i < 5 ? 'num' : null }, x)))),
            h('tbody', null, res.rows.map((r) => h('tr', null, h('td', { class: 'mono lv-strong' }, r.table), h('td', { class: 'num' }, N(r.inRm)), h('td', { class: 'num' }, N(r.txtLines)), h('td', { class: 'num' }, r.toLoad ? pill('soon', N(r.toLoad)) : N(r.toLoad)), h('td', { class: 'num' }, N(r.onlyRm)), h('td', null, h('span', { class: 'lv-sub' }, r.status)))))))) : null,
        res.warnings && res.warnings.length ? h('ul', { class: 'lv-callout warn' }, res.warnings.map((w) => h('li', null, w))) : null,
        res.dir ? h('div', { class: 'lv-files' }, h('span', { class: 'muted small' }, (res.validation || []).some((v) => v.folha) ? 'Arquivos (RESUMO, COMPLEMENTO\\ com os TXT, FALTA_*.csv, DIVERGE_*.xlsx, cópias, CONSULTAS_VALIDACAO.sql):' : 'Arquivos (resumo, linhas que não subiram, cópias, CONSULTAS_VALIDACAO.sql):'), h('code', { class: 'mono' }, res.dir),
          h('button', { class: 'btn ghost sm', onclick: () => copyText(res.dir, 'Caminho copiado.') }, 'Copiar caminho'),
          (res.validation || []).some((v) => v.sqlText) ? h('button', { class: 'btn ghost sm', title: 'Todas as consultas de comparação desta execução, uma depois da outra', onclick: () => copyText(res.validation.filter((v) => v.sqlText).map((v) => v.sqlText).join('\r\n'), 'Todas as consultas copiadas: cole no SSMS.') }, 'Copiar todas as consultas') : null) : null,
        j.log && j.log.length ? h('details', { class: 'lv-log' }, h('summary', null, `Registro (${j.log.length})`), h('pre', null, j.log.join('\n'))) : null));
    }

    const conferir = h('button', { class: 'btn primary', onclick: (e) => busy(e.currentTarget, async () => { LV.plan = null; drawPlan(); const r = await api('POST', `${BASE}/precheck`, params()); follow(r.jobId); }, 'Iniciando…') }, 'Conferir');
    const soValidar = h('button', { class: 'btn', onclick: (e) => busy(e.currentTarget, async () => { const p = params(); const r = await api('POST', `${BASE}/validate`, { system: p.system, connectionId: p.connectionId, database: p.database, coligadas: p.coligadas, tables: p.tables, outDir: p.outDir }); follow(r.jobId); }, 'Iniciando…') }, 'Só validar (somente leitura)');

    // ---- 4. Complemento ----
    const txtF = pathField({ value: L.txtDir || '', kind: 'folder', title: 'Pasta dos TXT gerados pelo Hop' });
    txtF.input.addEventListener('change', () => saveLast({ txtDir: txtF.get() }));
    const incl = h('input', { type: 'checkbox', checked: !!L.includeUnreferenced, onchange: () => saveLast({ includeUnreferenced: incl.checked }) });
    const gerar = h('button', { class: 'btn', onclick: (e) => busy(e.currentTarget, async () => {
      const p = params();
      saveLast({ txtDir: txtF.get() });
      const r = await api('POST', `${BASE}/complement`, { system: p.system, connectionId: p.connectionId, database: p.database, coligadas: p.coligadas, txtDir: txtF.get(), outDir: p.outDir, includeUnreferenced: incl.checked });
      follow(r.jobId);
    }, 'Iniciando…') }, 'Gerar complemento');

    const wrap = h('div', { class: 'lv-flow' },
      secB(1, 'Conexões', 'API do RM do cliente (senha protegida pelo Windows) e a base de migração onde estão as ZMIGRA.', badge1,
        h('div', { class: 'lv-grid lv-conn' },
          h('div', { class: 'lv-box' }, h('div', { class: 'lv-box-title' }, 'API do RM'), h('div', { class: 'lv-row-ctl' }, rmSel), rmButtons, rmStatus,
            h('div', { class: 'muted small' }, 'Usuário com permissão de incluir, executar e excluir Consultas SQL.')),
          h('div', { class: 'lv-box' }, h('div', { class: 'lv-box-title' }, 'Base de migração'), h('div', { class: 'lv-row-ctl' }, connSel), h('div', { class: 'lv-row-ctl' }, dbIn, testBase), baseStatus,
            sqlConns.length ? h('div', { class: 'muted small' }, 'As cópias do RM são gravadas aqui (dbo.<TABELA>).') : h('a', { class: 'small', href: '#/settings' }, 'Cadastrar conexão em Configurações → Conexões')))),
      secB(2, 'Parâmetros', `Só ${sys.usesPeriods ? 'a coligada e os períodos letivos entram' : 'a coligada entra'} nas consultas; o SQL é o modelo embutido ${sys.id === 'folha' ? 'da Folha' : `do ${sys.name}`}.`, badge2,
        h('div', { class: 'lv-grid' },
          field('Coligada(s)', h('div', null, colIn, colInfo), 'Uma ou várias, separadas por vírgula. O RM traz só essas e a validação conta só elas na carga, com o resultado por coligada.'),
          sys.usesPeriods ? field('Períodos letivos (frequência)', perIn) : null,
          field('Pasta de saída', outF.el, 'Cada execução cria uma pasta nova em ValidacaoCarga\\ (protegida contra commit no Git).')),
        h('div', { class: 'lv-tables-head' }, h('b', null, 'Tabelas'), tblTotal, h('span', { class: 'grow' }), allBtn(true), allBtn(false)),
        h('div', { class: 'lv-groups' }, groupUi.map((g) => g.el)),
        rulesUi ? rulesUi.el : null),
      secB(3, 'Extrair do RM e validar', 'Conferir lê a base e conta as linhas no RM (nada é gravado). Depois, Executar extrai uma tabela por vez e substitui a cópia na base (uma transação por tabela).', null,
        h('div', { class: 'lv-actions' }, conferir, soValidar, missingHint), planHost),
      sys.model ? null : sys.complementReady ? sec(4, 'Gerar complemento', 'Compara os TXT do Hop com as tabelas do RM já gravadas na base e gera, numa pasta nova, só as linhas que ainda não estão no RM.',
        h('div', { class: 'lv-grid' }, field('Pasta dos TXT do Hop', txtF.el), h('label', { class: 'check' }, incl, h('span', null, 'Copiar inteiros os TXT de tabelas ainda sem referência na base'))),
        h('div', { class: 'inline' }, gerar))
        : sec(4, 'Gerar complemento', `Ainda não disponível ${sys.id === 'folha' ? 'para a Folha' : `para ${sys.name}`}: o modelo não tem as chaves dos TXT do Hop. Extrair do RM e validar funcionam normalmente.`),
      jobHost);
    groupUi.forEach((g) => g.update()); tblTotal.textContent = `${chosen.size} de ${sys.tables.length}`;
    drawPlan(); drawJob(); refresh();
    return wrap;
  }

  // Cadastro/edição da conexão do RM. A senha só é enviada se digitada (em branco = manter a salva).
  function rmDialog(c) {
    const name = h('input', { type: 'text', value: c ? c.name : '', placeholder: 'Ex.: RM Cliente Alfa' });
    const url = h('input', { type: 'text', value: c ? c.url : '', placeholder: 'https://servidor.exemplo.test:8051' });
    const user = h('input', { type: 'text', value: c ? c.user : '' });
    const pass = h('input', { type: 'password', placeholder: c && c.hasPassword ? '(manter a senha salva)' : '' });
    const m = openModal({
      title: c ? 'Editar conexão do RM' : 'Nova conexão do RM', size: 'sm',
      body: [field('Nome', name), field('Endereço da API (com porta)', url, 'http(s)://servidor:porta, sem caminho.'), field('Usuário', user), field('Senha', pass, 'Guardada criptografada pelo Windows (DPAPI) só neste usuário e computador; nunca é mostrada.')],
      footer: [h('button', { class: 'btn', onclick: () => m.close() }, 'Cancelar'), h('button', { class: 'btn primary', onclick: (e) => busy(e.currentTarget, async () => {
        const b = { name: name.value, url: url.value, user: user.value, password: pass.value || undefined };
        const saved = c ? await api('PUT', `${BASE}/rm/${c.id}`, b) : await api('POST', `${BASE}/rm`, b);
        LV.state.last.rmId = saved.id; await api('PUT', `${BASE}/last`, LV.state.last).catch(() => {});
        m.close(); toast('Conexão do RM salva.', 'ok'); rerender();
      }, 'Salvando…') }, 'Salvar')],
    });
  }

  window.GP_TOOLS = window.GP_TOOLS || {};
  window.GP_TOOLS['load-validator'] = { render };
})();
