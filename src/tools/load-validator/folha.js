// Validação de Carga — FOLHA: comparação estruturada carga (ZMIGRA_*) × cópia do RM gravada na base de migração. Regras PURAS
// (sem banco): regras por base, resolução tolerante das colunas, montagem do SQL (só leitura) e o layout do TXT do Hop.
//
// Para cada linha da carga (nas coligadas escolhidas, menos as excluídas pelas regras):
//   NO RM   = existe no RM um registro com a mesma CHAVE (PK do RM) e os mesmos valores comparados;
//   FALTA   = a chave não existe no RM → vai para o TXT complementar (layout do Hop, um arquivo por coligada) e FALTA_<tabela>.csv;
//   DIVERGE = a chave existe com outro valor → DIVERGE_<tabela>.xlsx (carga + campos divergentes + valor do RM lado a lado).
//             Não entra no TXT: importar de novo duplicaria ou seria recusado; é para conferir.
// "Não subiu" (como antes) = FALTA + DIVERGE.
// Normalização dos dois lados (na base, SQL Server): texto aparado (vazio = nulo), inteiros e valores com vírgula ou ponto,
// datas comparadas pelo dia (carga ddmmaaaa[ hh:mm:ss] × RM ISO, texto ou tipo data). Valores: vazio conta como 0.
// Escopo da migração (opcional, por base): quem criou a linha no RM (RECCREATEDBY…) separa o que é da migração do que é DO CLIENTE
// (lançado/calculado no RM depois da carga). Só classifica: nenhuma linha some. Ver "Escopo da migração" abaixo.
// Regras da base (tela): por campo de valor — exato | tolerância (valores) | ignorar zeros à esquerda (textos) | não comparar;
// por tabela — ignorar linhas da carga com <campo> em <valores>. Chave: exato (textos aceitam "zeros à esquerda").
'use strict';
const { checkReadOnly } = require('../db-explorer/readonly');

const qn = (s) => `[${String(s).replace(/]/g, ']]')}]`;
const lit = (s) => `N'${String(s).replace(/'/g, "''")}'`;
const fail = (message, code = 'LV_RULES_INVALID') => Object.assign(new Error(message), { status: 400, code });

// ---------- Regras por base ----------
const MODE_LABEL = { exato: 'exato', tolerancia: 'tolerância', zeros: 'ignorar zeros à esquerda', ignorar: 'não comparar' };
function modesFor(f) {
  if (f.key) return f.kind === 'text' ? ['exato', 'zeros'] : ['exato'];
  if (f.kind === 'num') return ['exato', 'tolerancia', 'ignorar'];
  if (f.kind === 'text') return ['exato', 'zeros', 'ignorar'];
  return ['exato', 'ignorar'];
}
const VALUE_RE = /^[\p{L}\p{N} ._/-]{1,40}$/u;
const MAX_VALUES = 300;
const MAX_EXCLUDE = 5;
const TOL_MIN = 0.000001;
const TOL_MAX = 1e9;

// ---------- Campos a mais (por base) ----------
// A base pode comparar campos além do modelo: coluna do RM (identificador simples: vai na consulta do RM, que tem de rodar em
// SQL Server e Oracle) × coluna da carga (nome como está na ZMIGRA) × tipo. Sempre campo de VALOR (nunca chave: a chave decide
// FALTA × DIVERGE e o TXT complementar). Entra na próxima extração (Conferir monta a consulta do RM com ele); até lá a cópia do
// RM não tem a coluna e a validação avisa “extraia de novo”.
const KINDS = ['int', 'text', 'num', 'date'];
const KIND_LABEL = { int: 'inteiro', text: 'texto', num: 'número', date: 'data' };
const RM_COL_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
const SRC_COL_RE = /^[^\u0000-\u001f\u007f[\]]{1,128}$/u;
const MAX_EXTRA = 15;
function cleanExtra(t, list) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) throw fail(`${t.table}: campos a mais inválidos.`);
  const out = [];
  for (const e of list) {
    const rm = String((e && e.rm) || '').trim().toUpperCase();
    const src = String((e && e.src) || '').trim();
    const kind = String((e && e.kind) || '');
    if (!rm && !src) continue;
    if (!RM_COL_RE.test(rm)) throw fail(`${t.table}: coluna do RM “${rm || '(vazia)'}” inválida (letras, números e _; começa com letra; até 64).`);
    if (!SRC_COL_RE.test(src)) throw fail(`${t.table}.${rm}: informe a coluna da carga (até 128 caracteres, sem colchetes).`);
    if (!KINDS.includes(kind)) throw fail(`${t.table}.${rm}: escolha o tipo (inteiro, texto, número ou data).`);
    if (t.folha.fields.some((f) => f.rm === rm)) throw fail(`${t.table}: ${rm} já faz parte do modelo.`);
    if (out.some((x) => x.rm === rm)) throw fail(`${t.table}: ${rm} repetido nos campos a mais.`);
    out.push({ rm, src, kind });
  }
  if (out.length > MAX_EXTRA) throw fail(`${t.table}: no máximo ${MAX_EXTRA} campos a mais.`);
  return out;
}
// ---------- Ajuste de data (por base) ----------
// Quando a carga foi para o RM com uma data provisória (ex.: o RM recusa a data verdadeira na importação) e uma tabela de apoio
// da base guarda, por chave, a data provisória e a correta. A tabela de apoio tem as colunas da chave com os nomes do RM.
// Efeito no campo: o esperado no RM passa a ser a data correta; RM ainda com a provisória = "ajuste pendente" (não é DIVERGE);
// outra data = DIVERGE. Contagem e lista à parte (AJUSTE_<tabela>.csv). Nada é gravado: só leitura.
const FIX_TABLE_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
function cleanDateFix(t, def, x) {
  if (x === undefined || x === null) return null;
  if (typeof x !== 'object') throw fail(`${t.table}: ajuste de data inválido.`);
  const field = String(x.field || '').trim().toUpperCase(); const table = String(x.table || '').trim();
  const wrong = String(x.wrong || '').trim(); const right = String(x.right || '').trim();
  if (!table && !wrong && !right) return null;
  if (!def.fields.some((f) => f.rm === field && !f.key && f.kind === 'date')) throw fail(`${t.table}: o ajuste de data vale só para um campo de data que não é chave.`);
  if (!FIX_TABLE_RE.test(table)) throw fail(`${t.table}: tabela de ajuste “${table || '(vazia)'}” inválida (letras, números e _; começa com letra ou _).`);
  if (!SRC_COL_RE.test(wrong) || !SRC_COL_RE.test(right)) throw fail(`${t.table}: informe as colunas da data provisória e da data correta na tabela de ajuste.`);
  if (normName(wrong) === normName(right)) throw fail(`${t.table}: a coluna da data provisória e a da data correta têm de ser diferentes.`);
  return { field, table, wrong, right };
}
const dateFixOf = (def, rules) => { const tr = (rules && rules.tables && rules.tables[def.table]) || {}; return tr.dateFix || null; };

// Modelo efetivo da tabela na base: campos do modelo + campos a mais das regras (valor, modo padrão exato).
function withExtra(def, rules) {
  const tr = (rules && rules.tables && rules.tables[def.table]) || {};
  const extra = Array.isArray(tr.extra) ? tr.extra : [];
  if (!extra.length) return def;
  return { ...def, fields: [...def.fields, ...extra.map((e) => ({ rm: e.rm, src: e.src, kind: e.kind, key: false, mode: 'exato', extra: true }))] };
}

// ---------- Escopo da migração (por base) ----------
// Condições (todas valem juntas) que dizem quais linhas do RM são DA MIGRAÇÃO; as outras são DO CLIENTE. Valores vêm da tela,
// nunca SQL. Efeito na comparação (carga igual ao RM continua "no RM", seja de quem for a linha):
//   DIVERGE: a chave só existe no RM em linha do cliente → "do cliente"; se houver linha da migração com a chave, segue DIVERGE.
//   FALTA: a mesma pessoa tem, na mesma tabela e no mesmo mês, linha do cliente no RM → "do cliente" (fora do TXT complementar).
//          Mês = competência (ficha) ou a data da chave (pagamento, nas férias); sem data na chave (dependentes): a pessoa.
// Linha do RM sem o campo preenchido não tem dono conhecido: conta como da migração (não esconde erro).
const SCOPE_FIELDS = { RECCREATEDBY: 'user', RECMODIFIEDBY: 'user', RECCREATEDON: 'date', RECMODIFIEDON: 'date' };
const SCOPE_OPS = { user: { em: 'é um destes', nao: 'não é nenhum destes', prefixo: 'começa com' }, date: { ate: 'até o dia', desde: 'a partir do dia' } };
const SCOPE_ALWAYS = ['RECCREATEDBY', 'RECMODIFIEDBY']; // sempre extraídas com o escopo ligado: vão aos CSV (quem criou/alterou)
const USER_RE = /^[\p{L}\p{N} ._@$\\/-]{1,80}$/u;
const MAX_SCOPE = 4;
const MAX_SCOPE_VALUES = 50;
function cleanScope(list) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) throw fail('Escopo da migração inválido.');
  const out = [];
  for (const c of list) {
    const field = String((c && c.field) || ''); const op = String((c && c.op) || '');
    const type = Object.hasOwn(SCOPE_FIELDS, field) ? SCOPE_FIELDS[field] : null;
    if (!type) throw fail(`Escopo da migração: campo desconhecido (${field || 'vazio'}).`);
    if (!Object.hasOwn(SCOPE_OPS[type], op)) throw fail(`Escopo da migração: condição inválida para ${field}.`);
    const raw = Array.isArray(c.values) ? c.values : String(c.values ?? '').split(/[,;\n]+/);
    const seen = new Set();
    const values = raw.map((v) => String(v).trim()).filter((v) => v && !seen.has(v.toUpperCase()) && seen.add(v.toUpperCase()));
    if (!values.length) continue;
    if (values.length > MAX_SCOPE_VALUES) throw fail(`Escopo da migração: no máximo ${MAX_SCOPE_VALUES} valores em ${field}.`);
    if (type === 'date') {
      if (values.length !== 1 || !scopeDate(values[0])) throw fail(`Escopo da migração: informe uma data válida em ${field} (dd/mm/aaaa).`);
    } else for (const v of values) if (!USER_RE.test(v)) throw fail(`Escopo da migração: usuário “${v}” inválido (letras, números, espaço e . _ @ $ - / \\; até 80).`);
    out.push({ field, op, values });
  }
  if (out.length > MAX_SCOPE) throw fail(`Escopo da migração: no máximo ${MAX_SCOPE} condições.`);
  return out;
}
// dd/mm/aaaa → aaaammdd (literal de data sem ambiguidade no SQL Server); inválida = null
function scopeDate(v) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(v).trim());
  if (!m) return null;
  const d = new Date(Date.UTC(+m[3], +m[2] - 1, +m[1]));
  return +m[3] >= 1900 && d.getUTCDate() === +m[1] && d.getUTCMonth() === +m[2] - 1 ? `${m[3]}${m[2]}${m[1]}` : null;
}
const scopeOf = (rules) => (rules && Array.isArray(rules.scope) ? rules.scope : []);
const scopeCols = (rules) => (scopeOf(rules).length ? [...new Set([...SCOPE_ALWAYS, ...scopeOf(rules).map((c) => c.field)])] : []);
const describeScope = (rules) => scopeOf(rules).map((c) => `${c.field} ${SCOPE_OPS[SCOPE_FIELDS[c.field]][c.op]} ${c.values.length > 6 ? `${c.values.slice(0, 6).join(', ')}… (${c.values.length})` : c.values.join(', ')}`).join(' e ');
// Condição "linha da migração" sobre a cópia do RM (R0). col: { name, type } da coluna na base.
function scopeCond(c, col) {
  const x = `R0.${qn(col.name)}`;
  if (SCOPE_FIELDS[c.field] === 'date') {
    const d = DATE_TYPES.has(col.type) ? `CAST(${x} AS DATE)` : `TRY_CONVERT(DATE, LEFT(${txtOf(x, 40)}, 10))`;
    return `(${d} IS NULL OR ${d} ${c.op === 'ate' ? '<=' : '>='} CONVERT(DATE, ${lit(scopeDate(c.values[0]))}, 112))`;
  }
  const u = `UPPER(${txtOf(x, 200)})`;
  const list = c.values.map((v) => v.toUpperCase());
  const test = c.op === 'prefixo' ? `(${list.map((v) => `LEFT(${u}, ${v.length}) = ${lit(v)}`).join(' OR ')})` : `${u} ${c.op === 'nao' ? 'NOT IN' : 'IN'} (${list.map(lit).join(', ')})`;
  return `(NULLIF(${u}, N'') IS NULL OR ${test})`;
}

// Consulta do RM da tabela: só as colunas dos campos (+ as do escopo da migração) + a coligada (sintaxe comum a SQL Server e Oracle).
const rmSqlOf = (table, fields, more = []) => `SELECT\n${[...new Set([...fields.map((f) => f.rm), ...more])].map((c) => `  ${c}`).join(',\n')}\nFROM ${table}\nWHERE CODCOLIGADA = {{CODCOLIGADA}}`;

// ---------- Fórmula Visual de correção (DIVERGE) ----------
// Campo marcado "corrigir no RM" (regra da base, com o banco do RM escolhido): cada linha do DIVERGE em que ele diverge ganha, na
// coluna FORMULA_VISUAL, um UPDATE que leva o RM ao valor da carga — só aquela linha (chave completa, com os valores do RM) e só se
// o RM ainda estiver com o valor visto na cópia; senão o bloco para (RAISE/THROW) e nada é gravado. A ferramenta só escreve o
// texto: quem executa é o usuário, na Fórmula Visual do RM, dentro de BEGIN … COMMIT; END; (Oracle) ou de SET XACT_ABORT ON;
// BEGIN TRAN; … COMMIT; (SQL Server). Sem ':' nem '"' no texto (a Fórmula Visual trata ':' como parâmetro): viram CHR(58)/CHR(34).
const RM_DBS = { oracle: 'Oracle', sqlserver: 'SQL Server' };
const pad2 = (n) => String(n).padStart(2, '0');
// data do RM (ISO "2024-03-05T00:00:00-03:00") ou da carga ("ddmmaaaa", "dd/mm/aaaa[ hh:mm:ss]") → partes; '' = vazia; null = inválida
function fvDate(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/); let p;
  if (m) p = [m[1], m[2], m[3], m[4], m[5], m[6]];
  else if ((m = s.match(/^(\d{2})\/?(\d{2})\/?(\d{4})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/))) p = [m[3], m[2], m[1], m[4], m[5], m[6]];
  else return null;
  const [y, mo, d, h, mi, se] = p.map((x) => Number(x || 0));
  const dt = new Date(Date.UTC(y, mo - 1, d, h, mi, se));
  if (y < 1753 || dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d || h > 23 || mi > 59 || se > 59) return null;
  return { y, mo, d, h, mi, se, midnight: !h && !mi && !se };
}
const fvNum = (raw) => { const s = String(raw ?? '').trim(); if (!s) return ''; const n = Number(s.replace(',', '.')); return Number.isFinite(n) ? (Number.isInteger(n) ? String(n) : n.toFixed(6).replace(/0+$/, '').replace(/\.$/, '')) : null; };
function fvText(db, v) {
  const o = db === 'oracle';
  return String(v).split(/([:"])/).filter((x) => x !== '').map((x) => (x === ':' ? (o ? 'CHR(58)' : 'NCHAR(58)') : x === '"' ? (o ? 'CHR(34)' : 'NCHAR(34)') : `${o ? '' : 'N'}'${x.replace(/'/g, "''")}'`)).join(o ? ' || ' : ' + ');
}
function fvDateLit(db, p) {
  if (db === 'oracle') { const ymd = `${p.y}${pad2(p.mo)}${pad2(p.d)}`; return p.midnight ? `TO_DATE('${ymd}', 'YYYYMMDD')` : `TO_DATE('${ymd} ${pad2(p.h)}${pad2(p.mi)}${pad2(p.se)}', 'YYYYMMDD HH24MISS')`; }
  return p.midnight ? `DATEFROMPARTS(${p.y}, ${p.mo}, ${p.d})` : `DATETIMEFROMPARTS(${p.y}, ${p.mo}, ${p.d}, ${p.h}, ${p.mi}, ${p.se}, 0)`;
}
// valor para o SET (carga): vazio = NULL (número: 0, como na comparação); null = valor que não dá para escrever
function fvValue(db, f, raw) {
  if (f.kind === 'date') { const p = fvDate(raw); return p === '' ? 'NULL' : p && fvDateLit(db, p); }
  if (f.kind === 'int' || f.kind === 'num') { const n = fvNum(raw); return n === '' ? (f.kind === 'num' ? '0' : 'NULL') : n; }
  const s = String(raw ?? ''); return s.trim() === '' ? 'NULL' : fvText(db, s);
}
// condição "o RM ainda está com este valor" (cópia do RM); key = chave (vazia não serve)
function fvEq(db, f, raw, key) {
  const c = f.rm;
  if (f.kind === 'date') {
    const p = fvDate(raw); if (p === null || (p === '' && key)) return null;
    if (p === '') return `${c} IS NULL`;
    return p.midnight ? `${db === 'oracle' ? `TRUNC(${c})` : `CAST(${c} AS DATE)`} = ${fvDateLit(db, p)}` : `${c} = ${fvDateLit(db, p)}`;
  }
  if (f.kind === 'int' || f.kind === 'num') {
    const n = fvNum(raw); if (n === null || (n === '' && key)) return null;
    return n === '' ? (f.kind === 'num' ? `(${c} IS NULL OR ${c} = 0)` : `${c} IS NULL`) : `${c} = ${n}`;
  }
  const s = String(raw ?? '');
  if (s === '') return key ? null : db === 'oracle' ? `${c} IS NULL` : `(${c} IS NULL OR ${c} = N'')`;
  return `${c} = ${fvText(db, s)}`;
}
// Uma linha do DIVERGE → { text } (UPDATE + conferência de 1 linha), { text: '' } (nenhum campo marcado divergiu) ou { error }.
// row: keys = valores do RM na chave; now = valor do RM em cada campo marcado; want = valor da carga; diff = campos divergentes.
function fvStatement(fv, row) {
  const at = fv.fields.map((f, i) => i).filter((i) => row.diff.has(fv.fields[i].rm));
  if (!at.length) return { text: '' };
  const where = []; const set = [];
  for (let i = 0; i < fv.keys.length; i++) {
    const c = fvEq(fv.db, fv.keys[i], row.keys[i], true);
    if (!c) return { error: `chave ${fv.keys[i].rm} sem valor reconhecido no RM` };
    where.push(c);
  }
  for (const i of at) {
    const f = fv.fields[i];
    const v = fvValue(fv.db, f, row.want[i]); if (!v) return { error: `${f.rm}: valor da carga não reconhecido (${String(row.want[i]).slice(0, 40)})` };
    const c = fvEq(fv.db, f, row.now[i], false); if (!c) return { error: `${f.rm}: valor do RM não reconhecido (${String(row.now[i]).slice(0, 40)})` };
    set.push(`${f.rm} = ${v}`); where.push(c);
  }
  const who = `${fv.table} ${row.keys.map((k) => String(k ?? '').trim()).join(' ')}`.replace(/[^\p{L}\p{N} ._/-]/gu, '').slice(0, 180);
  const upd = `UPDATE ${fv.table} SET ${set.join(', ')} WHERE ${where.join(' AND ')};`;
  return { text: fv.db === 'oracle'
    ? `${upd} IF SQL%ROWCOUNT <> 1 THEN RAISE_APPLICATION_ERROR(-20001, '${who} mudou no RM. Nada foi alterado.'); END IF;`
    : `${upd} IF @@ROWCOUNT <> 1 THROW 50001, N'${who} mudou no RM. Nada foi alterado.', 1;` };
}

// Entrada da tela → regras limpas (só o que difere do padrão do modelo). Campo/modo/valor fora do permitido = erro claro.
function cleanRules(input, tables) {
  const out = { tables: {} };
  const scope = cleanScope(input && typeof input === 'object' ? input.scope : null);
  if (scope.length) out.scope = scope;
  const rmDb = input && typeof input === 'object' && input.rmDb ? String(input.rmDb) : '';
  if (rmDb && !RM_DBS[rmDb]) throw fail(`Banco do RM inválido (${rmDb}): escolha Oracle ou SQL Server.`);
  if (rmDb) out.rmDb = rmDb;
  const fvAt = [];
  const src = input && typeof input === 'object' && input.tables && typeof input.tables === 'object' ? input.tables : {};
  for (const t of tables) {
    const r = src[t.table];
    if (!r || typeof r !== 'object' || !t.folha) continue;
    const tr = {}; const fields = {};
    const extra = cleanExtra(t, r.extra);
    if (extra.length) tr.extra = extra;
    const def = withExtra(t.folha, { tables: { [t.table]: { extra } } });
    for (const f of def.fields) {
      const x = r.fields && typeof r.fields === 'object' ? r.fields[f.rm] : null;
      if (!x || typeof x !== 'object') continue;
      const mode = x.mode === undefined || x.mode === null || x.mode === '' ? f.mode : String(x.mode);
      if (!modesFor(f).includes(mode)) throw fail(`${t.table}.${f.rm}: “${MODE_LABEL[mode] || mode}” não se aplica a este campo.`);
      const o = {};
      if (mode === 'tolerancia') {
        const tol = Number(String(x.tol ?? '').replace(',', '.'));
        if (!(tol >= TOL_MIN && tol <= TOL_MAX)) throw fail(`${t.table}.${f.rm}: informe a tolerância (ex.: 0,01).`);
        Object.assign(o, { mode, tol });
      } else if (mode !== f.mode) o.mode = mode;
      // corrigir no RM: só campo de valor que é comparado (a chave decide a linha; "não comparar" nunca diverge)
      if (x.fv === true) {
        if (f.key) throw fail(`${t.table}.${f.rm}: a Fórmula Visual não corrige campo da chave.`);
        if (mode === 'ignorar') throw fail(`${t.table}.${f.rm}: campo em “não comparar” não diverge — tire o modo ou a correção no RM.`);
        o.fv = true; fvAt.push(`${t.table}.${f.rm}`);
      }
      if (Object.keys(o).length) fields[f.rm] = o;
    }
    if (Object.keys(fields).length) tr.fields = fields;
    const fix = cleanDateFix(t, def, r.dateFix);
    if (fix) tr.dateFix = fix;
    const exclude = [];
    for (const e of Array.isArray(r.exclude) ? r.exclude : []) {
      const f = def.fields.find((x) => x.rm === String(e && e.field));
      if (!f) throw fail(`${t.table}: campo de exclusão desconhecido (${e && e.field}).`);
      const raw = Array.isArray(e.values) ? e.values : String(e.values ?? '').split(/[,;\n]+/);
      const values = [...new Set(raw.map((v) => String(v).trim()).filter(Boolean))];
      if (!values.length) continue;
      if (values.length > MAX_VALUES) throw fail(`${t.table}: no máximo ${MAX_VALUES} valores por exclusão.`);
      for (const v of values) if (!VALUE_RE.test(v)) throw fail(`${t.table}: valor “${v}” inválido para exclusão (só letras, números, espaço, ponto, hífen, barra e sublinhado; até 40 caracteres).`);
      exclude.push({ field: f.rm, values });
    }
    if (exclude.length > MAX_EXCLUDE) throw fail(`${t.table}: no máximo ${MAX_EXCLUDE} exclusões.`);
    if (exclude.length) tr.exclude = exclude;
    if (Object.keys(tr).length) out.tables[t.table] = tr;
  }
  if (fvAt.length && !out.rmDb) throw fail(`Escolha o banco do RM (Oracle ou SQL Server) para gerar a Fórmula Visual de ${fvAt.join(', ')}.`);
  return out;
}

// Texto curto das regras de uma tabela (resumo e tela). Vazio = padrão do modelo.
function describeRules(def, rules) {
  const tr = (rules && rules.tables && rules.tables[def.table]) || {};
  const out = [];
  for (const e of tr.extra || []) out.push(`+ ${e.rm} × carga “${e.src}” (${KIND_LABEL[e.kind]})`);
  for (const [col, x] of Object.entries(tr.fields || {})) {
    if (x.mode) out.push(`${col}: ${x.mode === 'tolerancia' ? `tolerância ${String(x.tol).replace('.', ',')}` : MODE_LABEL[x.mode]}`);
    if (x.fv) out.push(`${col}: corrigir no RM (Fórmula Visual ${RM_DBS[rules.rmDb] || 'sem banco escolhido'})`);
  }
  if (tr.dateFix) out.push(`${tr.dateFix.field}: data corrigida pela ${tr.dateFix.table} (${tr.dateFix.wrong} → ${tr.dateFix.right})`);
  for (const e of tr.exclude || []) out.push(`ignora ${e.field} em ${e.values.length > 6 ? `${e.values.slice(0, 6).join(', ')}… (${e.values.length})` : e.values.join(', ')}`);
  return out;
}

// ---------- Colunas ----------
// Comparação tolerante: sem acento, sem caixa, pontuação/espaços como um só separador ("Fêrias" = "Férias", "Chapa" = "CHAPA").
const normName = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
function resolver(cols) {
  const list = (cols || []).map((c) => ({ name: String(c.name), type: String(c.type || '').toLowerCase() }));
  return (want) => {
    const w = String(want);
    const exact = list.find((c) => c.name.toLowerCase() === w.toLowerCase());
    if (exact) return exact;
    const n = normName(w);
    const hits = list.filter((c) => normName(c.name) === n);
    return hits.length === 1 ? hits[0] : null;
  };
}

// ---------- Expressões (SQL Server) ----------
const DATE_TYPES = new Set(['date', 'datetime', 'datetime2', 'smalldatetime', 'datetimeoffset']);
const NUM_TYPES = new Set(['int', 'bigint', 'smallint', 'tinyint', 'decimal', 'numeric', 'float', 'real', 'money', 'smallmoney', 'bit']);
const txtOf = (x, n = 400) => `LTRIM(RTRIM(CAST(${x} AS NVARCHAR(${n}))))`;
function normExpr(kind, mode, x, type) {
  if (kind === 'int') return NUM_TYPES.has(type) ? `TRY_CAST(${x} AS BIGINT)` : `TRY_CAST(TRY_CAST(NULLIF(REPLACE(${txtOf(x, 100)}, N',', N'.'), N'') AS DECIMAL(38, 6)) AS BIGINT)`;
  if (kind === 'num') return NUM_TYPES.has(type) ? `TRY_CAST(${x} AS FLOAT)` : `TRY_CAST(NULLIF(REPLACE(${txtOf(x, 100)}, N',', N'.'), N'') AS FLOAT)`;
  if (kind === 'date') {
    if (DATE_TYPES.has(type)) return `REPLACE(CONVERT(NCHAR(10), CAST(${x} AS DATE), 103), N'/', N'')`;
    const t = txtOf(x, 40);
    // RM (texto ISO "2024-03-05T00:00:00-03:00") → ddmmaaaa; carga "ddmmaaaa[ hh:mm:ss]" ou "dd/mm/aaaa" → ddmmaaaa
    return `CASE WHEN SUBSTRING(${t}, 5, 1) = N'-' THEN REPLACE(CONVERT(NCHAR(10), TRY_CONVERT(DATE, LEFT(${t}, 10)), 103), N'/', N'') ELSE NULLIF(LEFT(REPLACE(${t}, N'/', N''), 8), N'') END`;
  }
  const t = txtOf(x);
  return mode === 'zeros' ? `NULLIF(SUBSTRING(${t}, PATINDEX(N'%[^0]%', ${t} + N'.'), 400), N'')` : `NULLIF(${t}, N'')`;
}
const tolLit = (t) => Number(t).toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
function eqExpr(u, a = 'Z', b = 'R') {
  const x = `${a}.${qn(u.alias)}`; const y = `${b}.${qn(u.alias)}`;
  if (u.f.kind === 'num') return `ABS(ISNULL(${x}, 0) - ISNULL(${y}, 0)) <= ${tolLit(u.mode === 'tolerancia' ? u.tol : TOL_MIN)}`;
  const eq = `(${x} = ${y} OR (${x} IS NULL AND ${y} IS NULL))`;
  // ajuste de data: o RM ainda com a data provisória também conta como igual (é "ajuste pendente", contado à parte)
  return u.fix ? `(${eq} OR (${a}.${qn('LV~F')} IS NOT NULL AND ${a}.${qn('LV~F')} = ${y}))` : eq;
}

// ---------- Regras de importação (modelo da tabela) ----------
// Cada regra é uma lista de condições (todas juntas) sobre colunas do RM do modelo, conferida no RM e na carga da mesma pessoa:
// vale no RM e NÃO na carga = ERRO DA CARGA (a importação perdeu ou trocou o dado); vale nos dois = OBSERVAÇÃO (já veio assim na
// carga: o dado de origem, que a migração só espelha). Só para chaves que estão no RM (a que falta já é FALTA).
// Condições: ['vazio', c] · ['preenchido', c] · ['igual', c, v] · ['diferente', c, v] (vazio conta como diferente) ·
// ['em', c, [v…]] · ['antes', a, b] (data a < data b) · ['zerado', c] (vazio ou ≤ 0) · ['incompleto', [c…]] (uns preenchidos, outros não).
const CHECK_OPS = new Set(['vazio', 'preenchido', 'igual', 'diferente', 'em', 'antes', 'zerado', 'incompleto']);
const checkCols = (c) => [...new Set(c.when.flatMap((w) => (w[0] === 'incompleto' ? w[1] : w[0] === 'antes' ? [w[1], w[2]] : [w[1]])))];
function cleanChecks(table, fields, list) {
  return (list || []).map((c, i) => {
    if (!c || !c.label || !Array.isArray(c.when) || !c.when.length) throw new Error(`Modelo da Folha: regra ${i + 1} de ${table} inválida`);
    for (const w of c.when) {
      if (!CHECK_OPS.has(w[0])) throw new Error(`Modelo da Folha: condição ${w[0]} desconhecida em ${table}`);
      if (['igual', 'diferente'].includes(w[0]) && typeof w[2] !== 'string' && !Number.isFinite(w[2])) throw new Error(`Modelo da Folha: valor inválido em ${table}`);
      if (w[0] === 'em' && !(Array.isArray(w[2]) && w[2].length && w[2].every((v) => typeof v === 'string'))) throw new Error(`Modelo da Folha: lista inválida em ${table}`);
    }
    for (const col of checkCols(c)) if (!fields.some((f) => f.rm === col)) throw new Error(`Modelo da Folha: regra “${c.label}” usa ${col}, que não está no modelo de ${table}`);
    return { id: i + 1, label: String(c.label), when: c.when };
  });
}
// Condição SQL de uma regra; v(col) = expressão normalizada da coluna (texto aparado/nulo, número, data ddmmaaaa); kind(col) = tipo.
function checkCond(c, v, kind) {
  const isNum = (col) => kind(col) === 'int' || kind(col) === 'num';
  const val = (col, x) => (isNum(col) ? String(Number(x)) : lit(x));
  const day = (col) => `TRY_CONVERT(DATE, RIGHT(${v(col)}, 4) + SUBSTRING(${v(col)}, 3, 2) + LEFT(${v(col)}, 2), 112)`;
  const nul = (col) => (isNum(col) ? `${v(col)} IS NULL` : `${v(col)} IS NULL`);
  return c.when.map((w) => {
    const [op, col, x] = w;
    if (op === 'vazio') return nul(col);
    if (op === 'preenchido') return `${v(col)} IS NOT NULL`;
    if (op === 'igual') return isNum(col) ? `ISNULL(${v(col)}, 0) = ${val(col, x)}` : `${v(col)} = ${val(col, x)}`;
    if (op === 'diferente') return isNum(col) ? `ISNULL(${v(col)}, 0) <> ${val(col, x)}` : `(${v(col)} IS NULL OR ${v(col)} <> ${val(col, x)})`;
    if (op === 'em') return `${v(col)} IN (${x.map((y) => val(col, y)).join(', ')})`;
    if (op === 'antes') return `${day(col)} < ${day(x)}`;
    if (op === 'zerado') return `ISNULL(${v(col)}, 0) <= 0`;
    return `((${col.map((k) => `${v(k)} IS NULL`).join(' OR ')}) AND (${col.map((k) => `${v(k)} IS NOT NULL`).join(' OR ')}))`;
  }).join(' AND ');
}

function assertRead(sql, what) {
  const r = checkReadOnly(sql);
  if (!r.ok) throw new Error(`Consulta ${what} bloqueada pela trava de leitura: ${r.errors.join(' ')}`);
  return r.sql;
}

// ---------- Montagem ----------
// def: item .folha do modelo; zCols/rmCols: [{ name, type }] na ordem das colunas (sys.columns); coligadas: lista ou null;
// rmEmpty: o RM não tem linhas nas coligadas (toda a carga é FALTA, sem comparar com cópia antiga).
// Devolve { error } ou { sql: { carga, excluded, falta, diverge, dup }, outColumns, txt, keyCols, compared, warnings, notes, scoped,
// owner }. owner: escopo da migração ativo → FALTA e DIVERGE ganham a última coluna LV~C (1 = do cliente, 0 = da migração).
function build(model, { zCols, rmCols = [], coligadas = null, rules = null, rmEmpty = false, fixCols = [] }) {
  const def = withExtra(model, rules);
  const Zr = resolver(zCols); const Rr = resolver(rmCols);
  const tr = (rules && rules.tables && rules.tables[def.table]) || {};
  const warnings = []; const notes = [];
  if (!zCols || !zCols.length) return { error: `Tabela da carga ${def.source} não existe na base.` };
  if (!rmEmpty && !(rmCols && rmCols.length)) return { error: `A cópia do RM (dbo.${def.table}) não existe na base: extraia a tabela do RM antes.` };
  const zColig = Zr('CODCOLIGADA');
  const cols = coligadas && coligadas.length ? coligadas.map(Number) : null;
  if (cols && cols.some((c) => !Number.isInteger(c) || c < 0 || c > 32767)) return { error: 'Coligada inválida.' };
  let colZ;
  const zWhere = [];
  if (zColig) {
    colZ = `TRY_CAST(Z0.${qn(zColig.name)} AS INT)`;
    if (cols) zWhere.push(`${colZ} IN (${cols.join(', ')})`);
  } else {
    if (!cols || cols.length !== 1) return { error: `A carga ${def.source} não tem a coluna CODCOLIGADA: informe UMA coligada (cada carga sem a coluna é de uma coligada só).` };
    colZ = `CAST(${cols[0]} AS INT)`;
    notes.push(`carga sem CODCOLIGADA: tratada como coligada ${cols[0]}`);
  }
  const used = []; const lackingKey = [];
  def.fields.forEach((f) => {
    const fr = (tr.fields && tr.fields[f.rm]) || {};
    const mode = fr.mode || f.mode;
    if (mode === 'ignorar') return;
    const z = f.rm === 'CODCOLIGADA' ? { name: null } : Zr(f.src);
    if (!z) { if (f.key) lackingKey.push(f.src); else warnings.push(`coluna “${f.src}” não existe na carga: ${f.rm} não foi comparado`); return; }
    if (z.name && z.name !== f.src && z.name.toLowerCase() !== f.src.toLowerCase()) notes.push(`“${z.name}” da carga usada como “${f.src}”`);
    const r = rmEmpty ? { name: f.rm, type: '' } : Rr(f.rm);
    if (!r) { warnings.push(f.key ? `a cópia do RM não tem ${f.rm} (chave): comparada sem ela — extraia a tabela do RM de novo` : `a cópia do RM não tem ${f.rm}: campo não comparado — extraia a tabela do RM de novo`); return; }
    const i = used.length + 1;
    used.push({ f, mode, tol: fr.tol, z, r, alias: `${f.key ? 'LV~K' : 'LV~V'}${i}`, raw: `LV~R${i}` });
  });
  if (lackingKey.length) return { error: `A carga ${def.source} não tem a(s) coluna(s) da chave: ${lackingKey.join(', ')}. Confira o nome no layout.` };
  const keys = used.filter((u) => u.f.key); const vals = used.filter((u) => !u.f.key);
  // Fórmula Visual: campos marcados "corrigir no RM" (com o banco do RM escolhido na regra da base)
  const fvOn = rmEmpty ? [] : vals.filter((u) => ((tr.fields || {})[u.f.rm] || {}).fv);
  const fvDb = rules && RM_DBS[rules.rmDb] ? rules.rmDb : null;
  if (fvOn.length && !fvDb) { warnings.push('Fórmula Visual não gerada: escolha o banco do RM nas regras da base'); fvOn.length = 0; }
  // chave além da pessoa (ex.: data, evento) tem de existir na cópia; tabela cuja chave é só a pessoa (PFUNC) precisa da CHAPA
  const extraKeys = def.fields.some((f) => f.key && f.rm !== 'CODCOLIGADA' && f.rm !== 'CHAPA');
  if (!rmEmpty && (extraKeys ? !keys.some((u) => u.f.rm !== 'CODCOLIGADA' && u.f.rm !== 'CHAPA') : !keys.some((u) => u.f.rm === 'CHAPA'))) return { error: `A cópia do RM (dbo.${def.table}) não tem as colunas da chave (${def.fields.filter((f) => f.key).map((f) => f.rm).join(', ')}): extraia a tabela do RM de novo.` };

  // exclusões (lado da carga; nulo nunca é excluído)
  const notExcluded = [];
  for (const e of tr.exclude || []) {
    const f = def.fields.find((x) => x.rm === e.field);
    const z = f && (f.rm === 'CODCOLIGADA' ? (zColig ? { name: zColig.name, type: zColig.type } : null) : Zr(f.src));
    if (!z) { warnings.push(`exclusão por ${e.field} ignorada: a coluna não existe na carga`); continue; }
    const x = normExpr(f.kind === 'date' ? 'date' : 'text', 'exato', `Z0.${qn(z.name)}`, z.type);
    notExcluded.push(`(${x} IS NULL OR ${x} NOT IN (${e.values.map(lit).join(', ')}))`);
  }
  const zExpr = (u) => (u.f.rm === 'CODCOLIGADA' ? colZ : normExpr(u.f.kind, u.mode, `Z0.${qn(u.z.name)}`, u.z.type));
  // ajuste de data (regra da base): tabela de apoio com a chave + data provisória + data correta
  let fix = null;
  const df = rmEmpty ? null : dateFixOf(def, rules);
  if (df) {
    const fu = vals.find((u) => u.f.rm === df.field && u.f.kind === 'date');
    const Dr = resolver(fixCols);
    const dk = keys.map((u) => ({ u, d: Dr(u.f.rm) }));
    const w = Dr(df.wrong); const r = Dr(df.right);
    const why = !fu ? `${df.field} não é comparado (modo “não comparar” ou coluna ausente)` : !fixCols.length ? `a tabela ${df.table} não existe na base`
      : dk.some((x) => !x.d) ? `a tabela ${df.table} não tem a(s) coluna(s) da chave ${dk.filter((x) => !x.d).map((x) => x.u.f.rm).join(', ')}`
        : !w || !r ? `a tabela ${df.table} não tem a coluna ${!w ? df.wrong : df.right}` : null;
    if (why) warnings.push(`ajuste de data não aplicado: ${why}`);
    else {
      fu.fix = true;
      const dKey = (x) => (x.u.f.rm === 'CODCOLIGADA' ? `TRY_CAST(D0.${qn(x.d.name)} AS INT)` : normExpr(x.u.f.kind, x.u.mode, `D0.${qn(x.d.name)}`, x.d.type));
      const cte = `DF AS (\n  SELECT D0.*, ${dk.map((x, i) => `${dKey(x)} AS ${qn(`LV~DK${i}`)}`).join(', ')},\n    ${normExpr('date', 'exato', `D0.${qn(w.name)}`, w.type)} AS ${qn('LV~DW')}, ${normExpr('date', 'exato', `D0.${qn(r.name)}`, r.type)} AS ${qn('LV~DR')},\n`
        + `    ROW_NUMBER() OVER (PARTITION BY ${dk.map((x) => dKey(x)).join(', ')} ORDER BY (SELECT 0)) AS ${qn('LV~DN')}\n  FROM [dbo].${qn(df.table)} AS D0\n)`;
      fix = { u: fu, df, dk, cte, cols: fixCols.map((c) => c.name), on: (z) => [`DF.${qn('LV~DN')} = 1`, ...dk.map((x, i) => `DF.${qn(`LV~DK${i}`)} = ${z(x.u)}`)].join(' AND ') };
      notes.push(`${df.field}: esperado no RM = ${df.right} da ${df.table} quando a chave está lá; RM ainda com ${df.wrong} = ajuste pendente (contado à parte)`);
    }
  }
  const zSel = [`${colZ} AS ${qn('LV~COL')}`, ...used.map((u) => `${u.fix ? `CASE WHEN DF.${qn('LV~DR')} IS NOT NULL THEN DF.${qn('LV~DR')} ELSE ${zExpr(u)} END` : zExpr(u)} AS ${qn(u.alias)}`), ...(fix ? [`DF.${qn('LV~DW')} AS ${qn('LV~F')}`] : [])];
  const zFrom = `FROM [dbo].${qn(def.source)} AS Z0`;
  const zAll = [...zWhere, ...notExcluded];
  const cteZ = `${fix ? `${fix.cte},\n` : ''}Z AS (\n  SELECT Z0.*,\n    ${zSel.join(',\n    ')}\n  ${zFrom}${fix ? `\n  LEFT JOIN DF ON ${fix.on(zExpr)}` : ''}${zAll.length ? `\n  WHERE ${zAll.join('\n    AND ')}` : ''}\n)`;
  // escopo da migração: só com todas as colunas das condições na cópia do RM (senão, compara como antes e avisa)
  let owner = null;
  if (!rmEmpty && scopeOf(rules).length) {
    const lack = scopeOf(rules).map((c) => c.field).filter((c) => !Rr(c));
    if (lack.length) warnings.push(`a cópia do RM não tem ${[...new Set(lack)].join(', ')}: o escopo da migração não foi aplicado nesta tabela — extraia a tabela do RM de novo`);
    else owner = { cond: scopeOf(rules).map((c) => scopeCond(c, Rr(c.field))).join(' AND '), cols: scopeCols(rules).map((c) => ({ rm: c, r: Rr(c) })).filter((x) => x.r && !vals.some((u) => u.f.rm === x.rm)) };
  }
  const rSel = used.flatMap((u) => [`${u.f.rm === 'CODCOLIGADA' ? `TRY_CAST(R0.${qn(u.r.name)} AS INT)` : normExpr(u.f.kind, u.mode, `R0.${qn(u.r.name)}`, u.r.type)} AS ${qn(u.alias)}`, ...(u.f.key && !fvOn.length ? [] : [`R0.${qn(u.r.name)} AS ${qn(u.raw)}`])]);
  if (owner) rSel.push(`CASE WHEN ${owner.cond} THEN 1 ELSE 0 END AS ${qn('LV~M')}`, ...owner.cols.map((x) => `R0.${qn(x.r.name)} AS ${qn(`LV~A ${x.rm}`)}`));
  const cteR = `R AS (\n  SELECT ${rSel.join(',\n    ')}\n  FROM [dbo].${qn(def.table)} AS R0${cols && Rr('CODCOLIGADA') ? `\n  WHERE TRY_CAST(R0.${qn(Rr('CODCOLIGADA').name)} AS INT) IN (${cols.join(', ')})` : ''}\n)`;
  const keyEq = keys.map((u) => `R.${qn(u.alias)} = Z.${qn(u.alias)}`).join(' AND ');

  // saída: colunas da carga na ordem da tabela (+ a coligada calculada, para separar os TXT)
  const outColumns = zCols.map((c) => c.name);
  const outSel = outColumns.map((c) => `Z.${qn(c)}`).join(', ');
  const order = [];
  for (const o of def.txtOrder || []) {
    if (o.col === 'CODCOLIGADA') { order.push(`Z.${qn('LV~COL')}`); continue; }
    const z = Zr(o.col); if (!z) continue;
    order.push(`${o.num ? normExpr('num', 'exato', `Z.${qn(z.name)}`, z.type) : `Z.${qn(z.name)}`}${o.desc ? ' DESC' : ''}`);
  }
  const orderBy = order.length ? `\nORDER BY ${order.join(', ')}` : '';

  const sql = {};
  sql.carga = assertRead(`WITH ${cteZ}\nSELECT Z.${qn('LV~COL')} AS c, COUNT_BIG(*) AS n FROM Z GROUP BY Z.${qn('LV~COL')}`, 'de contagem');
  sql.excluded = notExcluded.length ? assertRead(`SELECT COUNT_BIG(*) AS n ${zFrom}\nWHERE ${[...zWhere, `NOT (${notExcluded.join(' AND ')})`].join('\n  AND ')}`, 'de exclusões') : null;
  sql.dup = keys.length ? assertRead(`WITH ${cteZ}\nSELECT ISNULL(SUM(D.n), 0) AS n FROM (SELECT COUNT_BIG(*) AS n FROM Z GROUP BY ${[`Z.${qn('LV~COL')}`, ...keys.filter((u) => u.f.rm !== 'CODCOLIGADA').map((u) => `Z.${qn(u.alias)}`)].join(', ')} HAVING COUNT_BIG(*) > 1) AS D`, 'de chaves repetidas') : null;
  if (rmEmpty) {
    sql.falta = assertRead(`WITH ${cteZ}\nSELECT ${outSel}, Z.${qn('LV~COL')}\nFROM Z${orderBy}`, 'FALTA');
    sql.diverge = null;
  } else {
    if (owner) {
      // pessoa + mês com linha do cliente no RM (em conjunto, sem laço por linha)
      const person = keys.filter((u) => ['CODCOLIGADA', 'CHAPA'].includes(u.f.rm)); const k = (n) => keys.find((u) => u.f.rm === n);
      const dt = k('DATAPAGTO') || keys.find((u) => u.f.kind === 'date');
      const month = (a) => (k('ANOCOMP') && k('MESCOMP') ? `${a}.${qn(k('ANOCOMP').alias)} * 100 + ${a}.${qn(k('MESCOMP').alias)}` : dt ? `RIGHT(${a}.${qn(dt.alias)}, 6)` : '1');
      const cteC = `C AS (SELECT DISTINCT ${person.map((u) => `R.${qn(u.alias)}`).join(', ')}, ${month('R')} AS ${qn('LV~P')} FROM R WHERE R.${qn('LV~M')} = 0)`;
      sql.falta = assertRead(`WITH ${cteZ},\n${cteR},\n${cteC}\nSELECT ${outSel}, Z.${qn('LV~COL')}, CASE WHEN C.${qn('LV~P')} IS NULL THEN 0 ELSE 1 END AS ${qn('LV~C')}\nFROM Z\nLEFT JOIN C ON ${person.map((u) => `C.${qn(u.alias)} = Z.${qn(u.alias)}`).join(' AND ')} AND C.${qn('LV~P')} = ${month('Z')}\nWHERE NOT EXISTS (SELECT 1 FROM R WHERE ${keyEq})${orderBy}`, 'FALTA');
    } else sql.falta = assertRead(`WITH ${cteZ},\n${cteR}\nSELECT ${outSel}, Z.${qn('LV~COL')}\nFROM Z\nWHERE NOT EXISTS (SELECT 1 FROM R WHERE ${keyEq})${orderBy}`, 'FALTA');
    if (vals.length) {
      const diff = vals.map((u) => `CASE WHEN ${eqExpr(u)} THEN N'' ELSE ${lit(`${u.f.rm} `)} END`);
      const score = vals.map((u) => `CASE WHEN ${eqExpr(u)} THEN 0 ELSE 1 END`).join(' + ');
      // Em conjunto (sem laço por linha — a cópia do RM não tem índice): G = combinações distintas chave+valores da carga; P = cada
      // uma × as linhas do RM com a mesma chave (junção por hash), numeradas pela quantidade de diferenças. DIVERGE = a melhor
      // linha do RM ainda difere (equivale a "não existe linha do RM com a chave e todos os valores iguais"); mostra essa linha.
      const kv = [...[...keys, ...vals].map((u) => `Z.${qn(u.alias)}`), ...(fix ? [`Z.${qn('LV~F')}`] : [])].join(', ');
      const same = (u) => (u.f.key ? `P.${qn(u.alias)} = Z.${qn(u.alias)}` : `(P.${qn(u.alias)} = Z.${qn(u.alias)} OR (P.${qn(u.alias)} IS NULL AND Z.${qn(u.alias)} IS NULL))`);
      const sameF = fix ? [`(P.${qn('LV~F')} = Z.${qn('LV~F')} OR (P.${qn('LV~F')} IS NULL AND Z.${qn('LV~F')} IS NULL))`] : [];
      // Fórmula Visual (no fim, fora do CSV): chave do RM como está, valor atual do RM e valor da carga de cada campo marcado.
      // Valor da carga: data normalizada (já com o ajuste de data), número como texto, texto como veio (sem tirar zeros à esquerda).
      const fvNew = (u) => (u.f.kind === 'date' ? `Z.${qn(u.alias)}` : u.f.kind === 'text' ? `NULLIF(${txtOf(`Z.${qn(u.z.name)}`)}, N'')` : `CONVERT(NVARCHAR(60), CAST(Z.${qn(u.alias)} AS DECIMAL(38, 6)))`);
      const fvCols = fvOn.length ? `, ${[...keys.map((u) => `P.${qn(`LV~Q ${u.f.rm}`)}`), ...fvOn.map((u) => `P.${qn(`RM ${u.f.rm}`)} AS ${qn(`LV~QO ${u.f.rm}`)}`), ...fvOn.map((u) => `${fvNew(u)} AS ${qn(`LV~QN ${u.f.rm}`)}`)].join(', ')}` : '';
      const aud = owner ? owner.cols : [];
      sql.diverge = assertRead(`WITH ${cteZ},\n${cteR},\nG AS (SELECT DISTINCT ${kv} FROM Z),\n`
        + `P AS (\n  SELECT ${kv}, RTRIM(CONCAT(${diff.join(', ')}, N'')) AS ${qn('CAMPOS DIVERGENTES')}, ${[...vals.map((u) => `R.${qn(u.raw)} AS ${qn(`RM ${u.f.rm}`)}`), ...aud.map((x) => `R.${qn(`LV~A ${x.rm}`)} AS ${qn(`RM ${x.rm}`)}`), ...(owner ? [`R.${qn('LV~M')} AS ${qn('LV~M')}`] : []), ...(fvOn.length ? keys.map((u) => `R.${qn(u.raw)} AS ${qn(`LV~Q ${u.f.rm}`)}`) : [])].join(', ')},\n`
        + `    ${score} AS ${qn('LV~S')}, ROW_NUMBER() OVER (PARTITION BY ${kv} ORDER BY ${owner ? `CASE WHEN ${score} = 0 THEN 0 ELSE 1 END, R.${qn('LV~M')} DESC, ` : ''}${score}) AS ${qn('LV~N')}\n  FROM G AS Z JOIN R ON ${keyEq}\n)\n`
        + `SELECT ${outSel}, P.${qn('CAMPOS DIVERGENTES')}, ${[...vals.map((u) => u.f.rm), ...aud.map((x) => x.rm)].map((c) => `P.${qn(`RM ${c}`)}`).join(', ')}, Z.${qn('LV~COL')}${owner ? `, 1 - P.${qn('LV~M')} AS ${qn('LV~C')}` : ''}${fvCols}\nFROM Z\n`
        + `JOIN P ON ${[...[...keys, ...vals].map(same), ...sameF].join(' AND ')}\nWHERE P.${qn('LV~N')} = 1 AND P.${qn('LV~S')} > 0${orderBy}`, 'DIVERGE');
    } else sql.diverge = null;
  }

  // Ajuste de data: situação de cada linha da carga que está na tabela de apoio (contagem por coligada + lista do que não está ajustado)
  if (fix) {
    const v = fix.u; const k0 = keys[0];
    const st = `CASE WHEN R.${qn(k0.alias)} IS NULL THEN N'falta' WHEN R.${qn(v.alias)} = Z.${qn(v.alias)} THEN N'ajustado' WHEN R.${qn(v.alias)} = Z.${qn('LV~F')} THEN N'pendente' ELSE N'outra' END`;
    const lbl = `CASE WHEN R.${qn(k0.alias)} IS NULL THEN N'NÃO ESTÁ NO RM: importar e depois ajustar' WHEN R.${qn(v.alias)} = Z.${qn('LV~F')} THEN N'PENDENTE: o RM ainda está com a data provisória' ELSE N'OUTRA DATA NO RM: conferir' END`;
    const from = `FROM Z\nLEFT JOIN R ON ${keyEq}`;
    sql.dateFix = assertRead(`WITH ${cteZ},\n${cteR}\nSELECT Z.${qn('LV~COL')} AS c, ${st} AS st, COUNT_BIG(*) AS n\n${from}\nWHERE Z.${qn('LV~F')} IS NOT NULL\nGROUP BY Z.${qn('LV~COL')}, ${st}`, 'do ajuste de data');
    sql.dateFixList = assertRead(`WITH ${cteZ},\n${cteR}\nSELECT ${lbl} AS ${qn('SITUACAO')}, R.${qn(v.raw)} AS ${qn(`RM ${v.f.rm}`)}, ${fix.cols.map((c) => `DF.${qn(c)}`).join(', ')}, Z.${qn('LV~COL')}\n${from}\n`
      + `JOIN DF ON ${fix.on((u) => `Z.${qn(u.alias)}`)}\nWHERE Z.${qn('LV~F')} IS NOT NULL AND NOT (${st} = N'ajustado')\nORDER BY Z.${qn('LV~COL')}, ${keys.filter((u) => u.f.rm !== 'CODCOLIGADA').map((u) => `Z.${qn(u.alias)}`).join(', ')}`, 'da lista do ajuste de data');
    sql.fixDup = assertRead(`WITH ${fix.cte}\nSELECT COUNT_BIG(*) AS n FROM DF WHERE DF.${qn('LV~DN')} = 2`, 'de chaves repetidas na tabela de ajuste');
  }

  // Regras de importação do modelo (ex.: PFUNC): conferidas no RM e na carga da mesma chave → ERRO DA CARGA × OBSERVAÇÃO
  let checks = null;
  if (!rmEmpty && Array.isArray(def.checks) && def.checks.length) {
    const need = [...new Set(def.checks.flatMap(checkCols))];
    const cm = new Map(need.map((rm, i) => { const f = def.fields.find((x) => x.rm === rm); return [rm, { f, z: Zr(f.src), r: Rr(rm), alias: `LV~X${i}` }]; }));
    const ok = []; const skipped = [];
    for (const c of def.checks) { const lack = checkCols(c).filter((rm) => !cm.get(rm).z || !cm.get(rm).r); if (lack.length) skipped.push(`${c.label} (falta ${lack.join(', ')} na ${lack.some((rm) => !cm.get(rm).z) ? 'carga' : 'cópia do RM'})`); else ok.push(c); }
    if (skipped.length) warnings.push(`regra(s) não conferida(s): ${skipped.join('; ')}${skipped.some((s) => s.includes('cópia do RM')) ? ' — extraia a tabela do RM de novo' : ''}`);
    if (ok.length) {
      const live = [...cm.entries()].filter(([rm]) => ok.some((c) => checkCols(c).includes(rm)));
      const kind = (rm) => cm.get(rm).f.kind;
      const zk = [`${colZ} AS ${qn('LV~COL')}`, ...keys.map((u) => `${zExpr(u)} AS ${qn(u.alias)}`), ...live.map(([, x]) => `${normExpr(x.f.kind, 'exato', `Z0.${qn(x.z.name)}`, x.z.type)} AS ${qn(x.alias)}`)];
      const rk = [...keys.map((u) => `${u.f.rm === 'CODCOLIGADA' ? `TRY_CAST(R0.${qn(u.r.name)} AS INT)` : normExpr(u.f.kind, u.mode, `R0.${qn(u.r.name)}`, u.r.type)} AS ${qn(u.alias)}`), ...live.map(([, x]) => `${normExpr(x.f.kind, 'exato', `R0.${qn(x.r.name)}`, x.r.type)} AS ${qn(x.alias)}`)];
      const ctes = `ZK AS (\n  SELECT ${zk.join(',\n    ')}\n  ${zFrom}${zAll.length ? `\n  WHERE ${zAll.join('\n    AND ')}` : ''}\n),\n`
        + `RK AS (\n  SELECT ${rk.join(',\n    ')}\n  FROM [dbo].${qn(def.table)} AS R0${cols && Rr('CODCOLIGADA') ? `\n  WHERE TRY_CAST(R0.${qn(Rr('CODCOLIGADA').name)} AS INT) IN (${cols.join(', ')})` : ''}\n),\n`
        + `J AS (\n  SELECT Z.${qn('LV~COL')}, ${keys.map((u) => `Z.${qn(u.alias)}`).join(', ')}, ${live.map(([, x]) => `Z.${qn(x.alias)} AS ${qn(`Z${x.alias}`)}, R.${qn(x.alias)} AS ${qn(`R${x.alias}`)}`).join(', ')}\n  FROM ZK AS Z JOIN RK AS R ON ${keys.map((u) => `R.${qn(u.alias)} = Z.${qn(u.alias)}`).join(' AND ')}\n)`;
      const show = (c, side) => `CONCAT(${checkCols(c).map((rm, i) => `${lit(`${i ? '; ' : ''}${rm}=`)}, J.${qn(`${side}${cm.get(rm).alias}`)}`).join(', ')})`;
      const branch = (c) => {
        const condR = checkCond(c, (rm) => `J.${qn(`R${cm.get(rm).alias}`)}`, kind); const condZ = checkCond(c, (rm) => `J.${qn(`Z${cm.get(rm).alias}`)}`, kind);
        return `SELECT ${keys.map((u) => `J.${qn(u.alias)} AS ${qn(u.f.rm)}`).join(', ')}, ${lit(c.label)} AS ${qn('REGRA')}, CASE WHEN ${condZ} THEN N'OBSERVAÇÃO: já veio assim na carga' ELSE N'ERRO DA CARGA' END AS ${qn('SITUACAO')}, ${show(c, 'R')} AS ${qn('NO RM')}, ${show(c, 'Z')} AS ${qn('NA CARGA')}, J.${qn('LV~COL')}, CASE WHEN ${condZ} THEN 0 ELSE 1 END AS ${qn('LV~E')}, ${c.id} AS ${qn('LV~O')}\nFROM J WHERE ${condR}`;
      };
      sql.checks = assertRead(`WITH ${ctes}\nSELECT K.* FROM (\n${ok.map(branch).join('\nUNION ALL\n')}\n) AS K\nORDER BY K.${qn('LV~COL')}, ${keys.filter((u) => u.f.rm !== 'CODCOLIGADA').map((u) => `K.${qn(u.f.rm)}`).join(', ')}, K.${qn('LV~O')}`, 'das regras de importação');
      checks = { rules: ok.map((c) => ({ id: c.id, label: c.label })), columns: [...keys.map((u) => u.f.rm), 'REGRA', 'SITUACAO', 'NO RM', 'NA CARGA'] };
    }
  }

  // TXT: colunas da carga sem CODCOLIGADA (layout do Hop), com a conversão pelo tipo da coluna
  const txtCols = zCols.filter((c) => String(c.name).toUpperCase() !== 'CODCOLIGADA');
  const kinds = txtCols.map((c) => txtType(c.type));
  const bad = txtCols.filter((c, i) => !kinds[i]);
  const txt = { columns: txtCols.map((c) => c.name), index: txtCols.map((c) => outColumns.indexOf(c.name)), kinds, pending: bad.length ? `tipo sem conversão conferida para o TXT: ${bad.map((c) => `${c.name} (${c.type})`).join(', ')}` : null };
  return { sql, outColumns, txt, checks, dateFix: fix ? { field: fix.u.f.rm, table: fix.df.table, columns: ['SITUACAO', `RM ${fix.u.f.rm}`, ...fix.cols] } : null, keyCols: keys.map((u) => u.f.rm), compared: vals.map((u) => (u.mode === 'exato' ? u.f.rm : `${u.f.rm} (${u.mode === 'tolerancia' ? `±${String(u.tol).replace('.', ',')}` : MODE_LABEL[u.mode]})`)), warnings, notes, scoped: !!(zColig && cols), owner: !!owner,
    divColumns: ['CAMPOS DIVERGENTES', ...vals.map((u) => `RM ${u.f.rm}`), ...(owner ? owner.cols.map((x) => `RM ${x.rm}`) : [])],
    // para o resumo do DIVERGE: de cada campo comparado, a coluna da carga (no layout) e a posição do valor do RM
    divMap: { keys: keys.map((u) => ({ rm: u.f.rm, src: u.f.rm === 'CODCOLIGADA' ? null : u.z.name })), fields: vals.map((u) => ({ rm: u.f.rm, src: u.z.name, kind: u.f.kind })), fv: fvOn.map((u) => u.f.rm) },
    fv: fvOn.length && sql.diverge ? { db: fvDb, table: def.table, keys: keys.map((u) => ({ rm: u.f.rm, kind: u.f.rm === 'CODCOLIGADA' ? 'int' : u.f.kind })), fields: fvOn.map((u) => ({ rm: u.f.rm, kind: u.f.kind })) } : null };
}

// ---------- TXT do Hop ----------
// Linha como o Apache Hop grava a ZMIGRA (Text file output dos pipelines de entregáveis, conferido byte a byte): trim, separador
// ";", aspas só se o valor tiver ";" ou aspas, UTF-8 sem BOM, CRLF. Inteiro como está; decimal/float como o Java (Double.toString:
// 1 → "1.0"); nulo → vazio. Tipos sem conversão conferida (data, bit, binário…) não geram TXT (a tabela fica pendente no resumo).
const TXT_TEXT = new Set(['char', 'varchar', 'nchar', 'nvarchar', 'text', 'ntext', 'sysname']);
const TXT_INT = new Set(['int', 'bigint', 'smallint', 'tinyint']);
const TXT_DOUBLE = new Set(['decimal', 'numeric', 'float', 'real', 'money', 'smallmoney']);
function javaDouble(x) {
  const n = Number(x);
  if (!Number.isFinite(n)) return String(n);
  if (n === 0) return Object.is(n, -0) ? '-0.0' : '0.0';
  const a = Math.abs(n);
  if (a >= 1e-3 && a < 1e7) { const s = String(n); return /[.e]/i.test(s) ? s : `${s}.0`; }
  const [m, e] = n.toExponential().split('e');
  return `${m.includes('.') ? m : `${m}.0`}E${Number(e)}`;
}
function txtType(type) {
  const t = String(type || '').toLowerCase();
  return TXT_TEXT.has(t) ? 'text' : TXT_INT.has(t) ? 'int' : TXT_DOUBLE.has(t) ? 'double' : null;
}
function txtLine(values, kinds) {
  let enclosed = 0;
  const cells = values.map((v, i) => {
    if (v === null || v === undefined) return '';
    const s = kinds[i] === 'double' ? javaDouble(v) : kinds[i] === 'int' ? String(v) : String(v).trim();
    if (s.includes(';') || s.includes('"')) { enclosed++; return `"${s.replace(/"/g, '""')}"`; }
    return s;
  });
  return { line: `${cells.join(';')}\r\n`, enclosed };
}
// Nome como nos entregáveis: ZMIGRA_PFFINANC + coligada 5 → COL_5\PFFINANC_COL_5.txt
function txtName(source, coligada) {
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(String(source))) throw new Error(`Tabela da carga inválida: ${source}`);
  const c = Number(coligada);
  if (!Number.isInteger(c) || c < 0 || c > 32767) throw new Error('Coligada inválida.');
  return { folder: `COL_${c}`, file: `${String(source).replace(/^ZMIGRA_/i, '')}_COL_${c}.txt` };
}

// Modelo para a tela: campos com os modos permitidos (sem SQL).
const publicModel = (tables) => tables.filter((t) => t.folha).map((t) => ({ table: t.table, title: t.title, source: t.folha.source,
  fields: t.folha.fields.map((f) => ({ rm: f.rm, src: f.src, kind: f.kind, key: f.key, mode: f.mode, modes: modesFor(f) })) }));

module.exports = { RM_DBS, fvStatement, fvDate, cleanChecks, checkCols, checkCond, cleanDateFix, dateFixOf, MODE_LABEL, KINDS, KIND_LABEL, MAX_EXTRA, modesFor, cleanExtra, withExtra, rmSqlOf, SCOPE_FIELDS, SCOPE_OPS, cleanScope, scopeOf, scopeCols, describeScope, cleanRules, describeRules, normName, resolver, normExpr, build, javaDouble, txtType, txtLine, txtName, publicModel };
