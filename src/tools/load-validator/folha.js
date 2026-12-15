// Validação de Carga — FOLHA: comparação estruturada carga (ZMIGRA_*) × cópia do RM gravada na base de migração. Regras PURAS
// (sem banco): regras por base, resolução tolerante das colunas, montagem do SQL (só leitura) e o layout do TXT do Hop.
//
// Para cada linha da carga (nas coligadas escolhidas, menos as excluídas pelas regras):
//   NO RM   = existe no RM um registro com a mesma CHAVE (PK do RM) e os mesmos valores comparados;
//   FALTA   = a chave não existe no RM → vai para o TXT complementar (layout do Hop, um arquivo por coligada) e FALTA_<tabela>.csv;
//   DIVERGE = a chave existe com outro valor → DIVERGE_<tabela>.csv (carga + campos divergentes + valor do RM lado a lado).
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

// Entrada da tela → regras limpas (só o que difere do padrão do modelo). Campo/modo/valor fora do permitido = erro claro.
function cleanRules(input, tables) {
  const out = { tables: {} };
  const scope = cleanScope(input && typeof input === 'object' ? input.scope : null);
  if (scope.length) out.scope = scope;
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
      const mode = String(x.mode || '');
      if (!modesFor(f).includes(mode)) throw fail(`${t.table}.${f.rm}: “${MODE_LABEL[mode] || mode}” não se aplica a este campo.`);
      if (mode === 'tolerancia') {
        const tol = Number(String(x.tol ?? '').replace(',', '.'));
        if (!(tol >= TOL_MIN && tol <= TOL_MAX)) throw fail(`${t.table}.${f.rm}: informe a tolerância (ex.: 0,01).`);
        fields[f.rm] = { mode, tol };
      } else if (mode !== f.mode) fields[f.rm] = { mode };
    }
    if (Object.keys(fields).length) tr.fields = fields;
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
  return out;
}

// Texto curto das regras de uma tabela (resumo e tela). Vazio = padrão do modelo.
function describeRules(def, rules) {
  const tr = (rules && rules.tables && rules.tables[def.table]) || {};
  const out = [];
  for (const e of tr.extra || []) out.push(`+ ${e.rm} × carga “${e.src}” (${KIND_LABEL[e.kind]})`);
  for (const [col, x] of Object.entries(tr.fields || {})) out.push(`${col}: ${x.mode === 'tolerancia' ? `tolerância ${String(x.tol).replace('.', ',')}` : MODE_LABEL[x.mode]}`);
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
  return `(${x} = ${y} OR (${x} IS NULL AND ${y} IS NULL))`;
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
function build(model, { zCols, rmCols = [], coligadas = null, rules = null, rmEmpty = false }) {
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
  if (!rmEmpty && !keys.some((u) => u.f.rm !== 'CODCOLIGADA' && u.f.rm !== 'CHAPA')) return { error: `A cópia do RM (dbo.${def.table}) não tem as colunas da chave (${def.fields.filter((f) => f.key).map((f) => f.rm).join(', ')}): extraia a tabela do RM de novo.` };

  // exclusões (lado da carga; nulo nunca é excluído)
  const notExcluded = [];
  for (const e of tr.exclude || []) {
    const f = def.fields.find((x) => x.rm === e.field);
    const z = f && (f.rm === 'CODCOLIGADA' ? (zColig ? { name: zColig.name, type: zColig.type } : null) : Zr(f.src));
    if (!z) { warnings.push(`exclusão por ${e.field} ignorada: a coluna não existe na carga`); continue; }
    const x = normExpr(f.kind === 'date' ? 'date' : 'text', 'exato', `Z0.${qn(z.name)}`, z.type);
    notExcluded.push(`(${x} IS NULL OR ${x} NOT IN (${e.values.map(lit).join(', ')}))`);
  }
  const zSel = [`${colZ} AS ${qn('LV~COL')}`, ...used.map((u) => `${u.f.rm === 'CODCOLIGADA' ? colZ : normExpr(u.f.kind, u.mode, `Z0.${qn(u.z.name)}`, u.z.type)} AS ${qn(u.alias)}`)];
  const zFrom = `FROM [dbo].${qn(def.source)} AS Z0`;
  const zAll = [...zWhere, ...notExcluded];
  const cteZ = `Z AS (\n  SELECT Z0.*,\n    ${zSel.join(',\n    ')}\n  ${zFrom}${zAll.length ? `\n  WHERE ${zAll.join('\n    AND ')}` : ''}\n)`;
  // escopo da migração: só com todas as colunas das condições na cópia do RM (senão, compara como antes e avisa)
  let owner = null;
  if (!rmEmpty && scopeOf(rules).length) {
    const lack = scopeOf(rules).map((c) => c.field).filter((c) => !Rr(c));
    if (lack.length) warnings.push(`a cópia do RM não tem ${[...new Set(lack)].join(', ')}: o escopo da migração não foi aplicado nesta tabela — extraia a tabela do RM de novo`);
    else owner = { cond: scopeOf(rules).map((c) => scopeCond(c, Rr(c.field))).join(' AND '), cols: scopeCols(rules).map((c) => ({ rm: c, r: Rr(c) })).filter((x) => x.r && !vals.some((u) => u.f.rm === x.rm)) };
  }
  const rSel = used.flatMap((u) => [`${u.f.rm === 'CODCOLIGADA' ? `TRY_CAST(R0.${qn(u.r.name)} AS INT)` : normExpr(u.f.kind, u.mode, `R0.${qn(u.r.name)}`, u.r.type)} AS ${qn(u.alias)}`, ...(u.f.key ? [] : [`R0.${qn(u.r.name)} AS ${qn(u.raw)}`])]);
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
      const kv = [...keys, ...vals].map((u) => `Z.${qn(u.alias)}`).join(', ');
      const same = (u) => (u.f.key ? `P.${qn(u.alias)} = Z.${qn(u.alias)}` : `(P.${qn(u.alias)} = Z.${qn(u.alias)} OR (P.${qn(u.alias)} IS NULL AND Z.${qn(u.alias)} IS NULL))`);
      const aud = owner ? owner.cols : [];
      sql.diverge = assertRead(`WITH ${cteZ},\n${cteR},\nG AS (SELECT DISTINCT ${kv} FROM Z),\n`
        + `P AS (\n  SELECT ${kv}, RTRIM(CONCAT(${diff.join(', ')}, N'')) AS ${qn('CAMPOS DIVERGENTES')}, ${[...vals.map((u) => `R.${qn(u.raw)} AS ${qn(`RM ${u.f.rm}`)}`), ...aud.map((x) => `R.${qn(`LV~A ${x.rm}`)} AS ${qn(`RM ${x.rm}`)}`), ...(owner ? [`R.${qn('LV~M')} AS ${qn('LV~M')}`] : [])].join(', ')},\n`
        + `    ${score} AS ${qn('LV~S')}, ROW_NUMBER() OVER (PARTITION BY ${kv} ORDER BY ${owner ? `CASE WHEN ${score} = 0 THEN 0 ELSE 1 END, R.${qn('LV~M')} DESC, ` : ''}${score}) AS ${qn('LV~N')}\n  FROM G AS Z JOIN R ON ${keyEq}\n)\n`
        + `SELECT ${outSel}, P.${qn('CAMPOS DIVERGENTES')}, ${[...vals.map((u) => u.f.rm), ...aud.map((x) => x.rm)].map((c) => `P.${qn(`RM ${c}`)}`).join(', ')}, Z.${qn('LV~COL')}${owner ? `, 1 - P.${qn('LV~M')} AS ${qn('LV~C')}` : ''}\nFROM Z\n`
        + `JOIN P ON ${[...keys, ...vals].map(same).join(' AND ')}\nWHERE P.${qn('LV~N')} = 1 AND P.${qn('LV~S')} > 0${orderBy}`, 'DIVERGE');
    } else sql.diverge = null;
  }

  // TXT: colunas da carga sem CODCOLIGADA (layout do Hop), com a conversão pelo tipo da coluna
  const txtCols = zCols.filter((c) => String(c.name).toUpperCase() !== 'CODCOLIGADA');
  const kinds = txtCols.map((c) => txtType(c.type));
  const bad = txtCols.filter((c, i) => !kinds[i]);
  const txt = { columns: txtCols.map((c) => c.name), index: txtCols.map((c) => outColumns.indexOf(c.name)), kinds, pending: bad.length ? `tipo sem conversão conferida para o TXT: ${bad.map((c) => `${c.name} (${c.type})`).join(', ')}` : null };
  return { sql, outColumns, txt, keyCols: keys.map((u) => u.f.rm), compared: vals.map((u) => (u.mode === 'exato' ? u.f.rm : `${u.f.rm} (${u.mode === 'tolerancia' ? `±${String(u.tol).replace('.', ',')}` : MODE_LABEL[u.mode]})`)), warnings, notes, scoped: !!(zColig && cols), owner: !!owner,
    divColumns: ['CAMPOS DIVERGENTES', ...vals.map((u) => `RM ${u.f.rm}`), ...(owner ? owner.cols.map((x) => `RM ${x.rm}`) : [])] };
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

module.exports = { MODE_LABEL, KINDS, KIND_LABEL, MAX_EXTRA, modesFor, cleanExtra, withExtra, rmSqlOf, SCOPE_FIELDS, SCOPE_OPS, cleanScope, scopeOf, scopeCols, describeScope, cleanRules, describeRules, normName, resolver, normExpr, build, javaDouble, txtType, txtLine, txtName, publicModel };
