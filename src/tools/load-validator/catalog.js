// Validação de Carga — regras PURAS (sem HTTP, disco ou banco): modelos por sistema, montagem das consultas, código das consultas
// temporárias no RM, trava de SELECT e a comparação do complemento (porta do gera_complemento.py).
'use strict';
const EDU = require('./catalog-educacional');
const FOLHA = require('./catalog-folha');

// Coluna usada para DIVIDIR a extração de cada tabela em partes (faixas de valor): um ID inteiro da tabela raiz que sai na consulta
// e é chave (ou começo de chave) no RM, para cada parte ser uma leitura por faixa. Sem coluna = a tabela sai numa chamada só
// (cadastros pequenos; históricos têm chave texto — RA — e ficam com o aviso de tabela grande).
const EDU_PARTS = {
  PPESSOA: 'CODIGO', SALUNO: 'CODPESSOA', SPROFESSOR: 'CODPESSOA',
  SHABILITACAOFILIAL: 'IDHABILITACAOFILIAL', SHABILITACAOFILIALPL: 'IDPERLET', SHABILITACAOALUNO: 'IDHABILITACAOFILIAL',
  STURMA: 'IDPERLET', SMATRICPL: 'IDPERLET', SHORARIOPROFESSOR: 'IDHORARIOTURMA',
  STURMADISC: 'IDTURMADISC', SPROFESSORTURMA: 'IDTURMADISC', SHORARIOTURMA: 'IDTURMADISC', SETAPAS: 'IDTURMADISC', SMATRICULA: 'IDTURMADISC',
  SPROVAS: 'IDTURMADISC', SNOTAETAPA: 'IDTURMADISC', SNOTAS: 'IDTURMADISC', SPLANOAULA: 'IDTURMADISC', SFREQUENCIA: 'IDTURMADISC',
};

// Folha: só as tabelas grandes de competência têm um inteiro na consulta (ANOCOMP, começo da competência). As demais (férias,
// históricos, dependentes) têm chave texto (CHAPA) e saem numa chamada só, com o aviso de tabela grande se passarem do limite.
// Uma competência (ano) maior que o limite não se divide mais: a conferência avisa.
const FOLHA_PARTS = { PFFINANC: 'ANOCOMP', PFPERFF: 'ANOCOMP' };

// Sistemas da ferramenta. Folha = sistema P do RM (Folha de Pagamento), sem complemento (não há chaves de TXT da Folha).
const SYSTEMS = {
  educacional: { id: 'educacional', name: 'Educacional', codSistema: 'S', tables: EDU.TABLES, complement: EDU.COMPLEMENT, ready: true, parts: EDU_PARTS },
  folha: { id: 'folha', name: 'Folha', codSistema: 'P', tables: FOLHA.TABLES, complement: FOLHA.COMPLEMENT, ready: true, parts: FOLHA_PARTS },
};

const PREFIX = 'ZMV.'; // consultas temporárias desta ferramenta no RM (GCONSSQL.CODSENTENCA tem no máximo 16 caracteres)
const MARKER = 'MIGRACAO - EXTRACAO TEMPORARIA'; // início do TITULO: só consultas com ele podem ser apagadas
const TABLE_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
const CODE_RE = /^ZMV\.[A-Z0-9_]{1,12}$/;

// CRC-32 (IEEE) — o mesmo do zlib.crc32 do Python, para o código ficar igual ao do extrator em linha de comando.
const CRC_TABLE = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
function crc32(text) { let c = -1; for (const b of Buffer.from(text, 'utf8')) c = CRC_TABLE[(c ^ b) & 0xFF] ^ (c >>> 8); return (c ^ -1) >>> 0; }

function consultaCode(table) {
  if (!TABLE_RE.test(table)) throw new Error(`Nome de tabela inválido: ${table}`);
  const name = table.length <= 12 ? table : `${table.slice(0, 7)}_${(crc32(table) & 0xFFFF).toString(16).toUpperCase().padStart(4, '0')}`;
  const code = PREFIX + name;
  if (!CODE_RE.test(code) || code.length > 16) throw new Error(`Código de consulta inválido: ${code}`);
  return code;
}

// Parâmetros vindos da tela: coligada(s) (inteiros) e períodos letivos (texto curto, sem aspas). Nada mais entra no SQL.
// coligadas: "1, 2, 5" (ou lista) — uma ou várias; `coligada` (a primeira) continua para o contexto da API e o complemento.
const MAX_COLIGADAS = 50;
function cleanColigadas(p = {}) {
  const raw = p.coligadas !== undefined && p.coligadas !== null && p.coligadas !== '' ? p.coligadas : p.coligada;
  const list = (Array.isArray(raw) ? raw : String(raw ?? '').split(/[,;\s]+/)).map((x) => String(x).trim()).filter(Boolean);
  if (!list.length) throw new Error('Informe a(s) coligada(s): números inteiros separados por vírgula (ex.: 1, 2, 5).');
  const nums = list.map((x) => {
    if (!/^\d{1,5}$/.test(x) || Number(x) > 32767) throw new Error(`Coligada inválida: "${x}" (use números inteiros separados por vírgula).`);
    return Number(x);
  });
  const out = [...new Set(nums)].sort((a, b) => a - b);
  if (out.length > MAX_COLIGADAS) throw new Error(`No máximo ${MAX_COLIGADAS} coligadas por execução.`);
  return out;
}
function cleanParams(p = {}) {
  const coligadas = cleanColigadas(p);
  const raw = Array.isArray(p.periods) ? p.periods : String(p.periods || '').split(/[,;\s]+/);
  const periods = [...new Set(raw.map((x) => String(x).trim()).filter(Boolean))];
  for (const x of periods) if (!/^[A-Za-z0-9._/-]{1,20}$/.test(x)) throw new Error(`Período letivo inválido: "${x}" (use só letras, números, ponto, hífen ou barra).`);
  if (periods.length > 20) throw new Error('No máximo 20 períodos letivos.');
  return { coligada: coligadas[0], coligadas, periods };
}
// Filtro de coligada no RM: "= 2" ou "IN (1, 2, 5)" (SQL comum a SQL Server e Oracle).
const coligadaFilter = (coligadas) => (coligadas.length === 1 ? `= ${coligadas[0]}` : `IN (${coligadas.join(', ')})`);

// Consulta do RM pronta: troca os parâmetros. Sem período informado, a linha do filtro de períodos sai inteira.
// Os modelos só usam a coligada na forma "<coluna> = {{CODCOLIGADA}}"; qualquer outra forma sobra e é recusada abaixo.
function renderRm(def, params) {
  const { coligadas, periods } = cleanParams(params);
  let sql = def.rmSql;
  if (!periods.length) sql = sql.split('\n').filter((l) => !l.includes('{{CODPERLETS}}')).join('\n');
  sql = sql.replace(/=\s*\{\{CODCOLIGADA\}\}/g, coligadaFilter(coligadas)).replace(/\{\{CODPERLETS\}\}/g, periods.map((x) => `'${x}'`).join(', '));
  if (/\{\{\w+\}\}/.test(sql)) throw new Error(`Parâmetro sem valor na consulta de ${def.table}.`);
  checkSelect(sql);
  return sql;
}

// Só leitura: a sentença gravada no RM tem de ser um SELECT/WITH sem comandos de escrita (analisa fora de textos e comentários).
const WRITE_RE = /\b(INSERT|UPDATE|DELETE|MERGE|DROP|TRUNCATE|ALTER|CREATE|EXEC|EXECUTE|INTO|GRANT|REVOKE|DENY|BACKUP|RESTORE|DBCC|OPENROWSET|OPENQUERY|OPENDATASOURCE|WAITFOR|SHUTDOWN|KILL)\b/i;
function checkSelect(sql) {
  const code = String(sql).replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ').replace(/'(?:[^']|'')*'/g, "''");
  if (!/^\s*(SELECT|WITH)\b/i.test(code)) throw new Error('A consulta precisa começar com SELECT ou WITH.');
  const m = code.match(WRITE_RE);
  if (m) throw new Error(`Consulta bloqueada: contém ${m[1].toUpperCase()}.`);
  if (/;\s*\S/.test(code)) throw new Error('Consulta bloqueada: mais de um comando.');
  return true;
}

// ---------- Contagem e divisão em partes (para o RM Host nunca montar uma resposta gigante) ----------
// Valores lidos na hora (não congelados no require) para os testes poderem usar partes pequenas.
const LIMITS = { rowsPerPart: 200000, bigTable: 2000000, maxParts: 500 };
const COL_RE = /^[A-Z][A-Z0-9_]{0,127}$/;

// Colunas que a consulta devolve (lista entre o SELECT e o FROM de nível 0; usa o alias do AS ou o nome depois do ponto).
function outputColumns(sql) {
  const s = String(sql);
  let depth = 0; let start = -1; let end = -1;
  const re = /\(|\)|\bSELECT\b|\bFROM\b/gi;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const t = m[0].toUpperCase();
    if (t === '(') depth++; else if (t === ')') depth--;
    else if (t === 'SELECT' && depth === 0 && start < 0) start = m.index + 6;
    else if (t === 'FROM' && depth === 0 && start >= 0) { end = m.index; break; }
  }
  if (start < 0 || end < 0) return [];
  const items = []; let cur = ''; depth = 0;
  for (const ch of s.slice(start, end)) {
    if (ch === '(') depth++; if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { items.push(cur); cur = ''; } else cur += ch;
  }
  items.push(cur);
  return items.map((x) => { const t = x.trim(); const a = t.match(/\bAS\s+\[?(\w+)\]?$/i); return (a ? a[1] : t.split('.').pop().replace(/[[\]]/g, '')).toUpperCase(); });
}

function partColumnOf(system, table) {
  const col = (system.parts || {})[table] || null;
  if (col && !COL_RE.test(col)) throw new Error(`Coluna de divisão inválida em ${table}: ${col}`);
  return col;
}
// SQL que roda no RM montado pela ferramenta: só sintaxe comum a SQL Server E Oracle (o RM pode estar em qualquer um — a BOA
// LOCAÇÃO é Oracle: COUNT_BIG, [colchetes] e "AS" no apelido de subselect deram ORA-00936 em 09/11/2026). Sem COUNT_BIG, sem
// colchetes (a coluna já passou por COL_RE: só maiúsculas, dígitos e _), apelido do subselect sem AS.
const wrap = (sql) => `FROM (\n${sql}\n) Q`;

// Contagem no RM (só SQL no banco do RM; o Host devolve uma linha): total, não nulos, menor e maior valor da coluna de divisão.
function statsSql(sql, col) {
  if (col && !COL_RE.test(String(col))) throw new Error(`Coluna de divisão inválida: ${col}`);
  const out = col
    ? `SELECT COUNT(*) AS N, COUNT(Q.${col}) AS NN, MIN(Q.${col}) AS LO, MAX(Q.${col}) AS HI ${wrap(sql)}`
    : `SELECT COUNT(*) AS N ${wrap(sql)}`;
  checkSelect(out);
  return out;
}

// Partes a partir da contagem: faixas de mesmo tamanho entre LO e HI (+ uma parte para a coluna nula, se houver).
// Tabela pequena, sem coluna ou com valores não inteiros = uma parte só ({ kind: 'all' }).
function planParts(stats, col, limits = LIMITS) {
  const n = Number(stats && stats.N); const nn = Number(stats && stats.NN); const lo = Number(stats && stats.LO); const hi = Number(stats && stats.HI);
  if (!Number.isFinite(n) || n < 0) throw new Error('Contagem do RM inválida.');
  if (!col || n <= limits.rowsPerPart || !(nn > 0) || !Number.isSafeInteger(lo) || !Number.isSafeInteger(hi) || hi < lo) return [{ kind: 'all' }];
  const span = hi - lo + 1;
  const k = Math.min(span, limits.maxParts, Math.ceil(nn / limits.rowsPerPart));
  const width = Math.ceil(span / k);
  const parts = [];
  for (let a = lo; a <= hi; a += width) parts.push({ kind: 'range', lo: a, hi: Math.min(hi, a + width - 1) });
  if (n > nn) parts.push({ kind: 'null' });
  return parts;
}

// Sentença de uma parte. A consulta do modelo vira uma tabela derivada (Q) e o filtro da faixa vai na coluna de divisão.
function partSql(sql, col, part) {
  if (!part || part.kind === 'all') return sql;
  if (!COL_RE.test(String(col))) throw new Error(`Coluna de divisão inválida: ${col}`);
  let where;
  if (part.kind === 'range') {
    if (!Number.isSafeInteger(part.lo) || !Number.isSafeInteger(part.hi)) throw new Error('Faixa de divisão inválida.');
    where = `Q.${col} BETWEEN ${part.lo} AND ${part.hi}`;
  } else if (part.kind === 'null') where = `Q.${col} IS NULL`;
  else throw new Error('Parte desconhecida.');
  const out = `SELECT * ${wrap(sql)} WHERE ${where}`;
  checkSelect(out);
  return out;
}
const partLabel = (p) => (p.kind === 'range' ? `${p.lo}–${p.hi}` : p.kind === 'null' ? 'sem valor' : 'inteira');

function systemOf(id) {
  const s = SYSTEMS[String(id || 'educacional')];
  if (!s) throw new Error('Sistema desconhecido.');
  if (!s.ready) throw new Error(`O modelo do ${s.name} ainda não está disponível nesta versão.`);
  return s;
}

// Tabelas escolhidas (na ordem do modelo). Vazio = todas.
function pickTables(system, names) {
  const want = new Set((names || []).map((n) => String(n).toUpperCase()));
  const out = system.tables.filter((t) => !want.size || want.has(t.table));
  if (want.size && out.length !== want.size) throw new Error(`Tabela fora do modelo: ${[...want].filter((n) => !system.tables.some((t) => t.table === n)).join(', ')}`);
  return out;
}

// Origem (tabela da carga) de uma consulta de validação: o primeiro FROM.
const sourceOf = (sql) => (String(sql).match(/\bFROM\s+\[?(\w+)\]?/i) || [])[1] || null;

// ---------- Coligadas na validação (roda NA BASE DE MIGRAÇÃO, SQL Server) ----------
// A carga (ZMIGRA_*) pode ter várias coligadas num arquivo só: a validação conta só as coligadas escolhidas.
// TRY_CAST: a coluna da carga é texto; valor que não é número não entra (nem derruba a consulta).
const SRC_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
function coligadaWhere(source, coligadas) {
  if (!SRC_RE.test(String(source))) throw new Error(`Tabela da carga inválida: ${source}`);
  const list = cleanColigadas({ coligadas });
  return `TRY_CAST([${source}].[CODCOLIGADA] AS INT) IN (${list.join(', ')})`;
}
// A validação do modelo termina em "WHERE <condição> [ORDER BY ...]": a condição vai entre parênteses e ganha o filtro.
function scopeValidation(sql, source, coligadas) {
  if (!SRC_RE.test(String(source))) throw new Error(`Tabela da carga inválida: ${source}`);
  const s = String(sql);
  const ws = [...s.matchAll(/\bWHERE\b/gi)];
  if (!ws.length) throw new Error(`Validação sem WHERE (${source}): não dá para filtrar as coligadas.`);
  const at = ws[ws.length - 1].index;
  const rest = s.slice(at + 5);
  const ob = rest.search(/\bORDER\s+BY\b/i);
  const cond = (ob < 0 ? rest : rest.slice(0, ob)).trim();
  const order = ob < 0 ? '' : `\n${rest.slice(ob).trim()}`;
  const out = `${s.slice(0, at)}WHERE (${cond})\n  AND ${coligadaWhere(source, coligadas)}${order}`;
  checkSelect(out);
  return out;
}
// Tabela do RM sem nenhuma linha para as coligadas escolhidas: tudo o que está na carga dessas coligadas "não subiu".
function allRowsSql(source, coligadas) {
  if (!SRC_RE.test(String(source))) throw new Error(`Tabela da carga inválida: ${source}`);
  const out = `SELECT [${source}].* FROM [${source}]${coligadas ? `\nWHERE ${coligadaWhere(source, coligadas)}` : ''}`;
  checkSelect(out);
  return out;
}

// ---------- Complemento (porta do gera_complemento.py) ----------
// Mesmo valor vindo do TXT ou da base vira o mesmo texto: 8 = 8.0 = '8'; 07:00 = 07:00:00; datas em AAAA-MM-DD.
const DATA_ISO = /^(\d{4})-(\d{2})-(\d{2})(?:[ T]00:00(?::00(?:\.0+)?)?)?$/;
const DATA_BR = /^(\d{2})\/(\d{2})\/(\d{4})(?: 00:00(?::00)?)?$/;
const HORA = /^(\d{1,2}):(\d{2})(?::00(?:\.0+)?)?$/;
function norm(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'number' && Number.isInteger(v)) v = String(v);
  else if (typeof v === 'number' && Number.isInteger(Number(v.toFixed(6)))) v = String(Math.round(v));
  let s = String(v).trim().toUpperCase();
  if (/^\d+$/.test(s)) return String(BigInt(s));
  if (/^\d+\.0+$/.test(s)) return String(BigInt(s.split('.')[0]));
  let m = s.match(DATA_ISO); if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(DATA_BR); if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  m = s.match(HORA); if (m) return `${String(Number(m[1])).padStart(2, '0')}:${m[2]}`;
  return s;
}

const decoder = new TextDecoder('windows-1252');
// Linhas de um TXT do Hop (bytes preservados) e a quebra usada.
function splitTxt(buf) {
  const crlf = buf.includes(Buffer.from('\r\n'));
  const sep = Buffer.from(crlf ? '\r\n' : '\n');
  const lines = []; let start = 0;
  for (let i = buf.indexOf(sep); i !== -1; i = buf.indexOf(sep, start)) { lines.push(buf.subarray(start, i)); start = i + sep.length; }
  if (start < buf.length) lines.push(buf.subarray(start));
  return { lines: lines.filter((l) => l.toString('latin1').trim()), eol: sep };
}
function keyOf(line, positions) {
  const fields = decoder.decode(line).split(';');
  return positions.map((p) => norm(p < fields.length ? fields[p] : '')).join('\u0001');
}

// rmRows: linhas da tabela do RM gravada na base (objetos com as colunas da chave, CODCOLIGADA e as do filtro).
// Devolve as linhas do TXT cuja chave não está no RM + contagens e avisos (os mesmos do script).
function computeComplement(def, txtBuf, rmRows, coligada) {
  const { lines, eol } = splitTxt(txtBuf);
  const keys = lines.map((l) => keyOf(l, def.positions));
  const rm = new Map();
  for (const r of rmRows || []) {
    if ('CODCOLIGADA' in r && norm(r.CODCOLIGADA) !== String(coligada)) continue;
    if (Object.entries(def.filter || {}).some(([c, v]) => norm(r[c]) !== norm(v))) continue;
    const k = def.columns.map((c) => norm(r[c])).join('\u0001');
    rm.set(k, (rm.get(k) || 0) + 1);
  }
  const missing = []; const txtCount = new Map();
  lines.forEach((l, i) => { txtCount.set(keys[i], (txtCount.get(keys[i]) || 0) + 1); if (!rm.has(keys[i])) missing.push(l); });
  const txtKeys = new Set(keys);
  const onlyRm = [...rm.keys()].filter((k) => !txtKeys.has(k)).length;
  const dupRm = [...rm.values()].reduce((n, x) => n + (x > 1 ? x - 1 : 0), 0);
  const dupTxt = [...txtCount.values()].reduce((n, x) => n + (x > 1 ? x - 1 : 0), 0);
  const warnings = [];
  if (rm.size && lines.length && missing.length === lines.length) warnings.push('Nenhuma chave do TXT bateu com o RM. Confira a tabela do RM na base (colunas/formato) antes de importar.');
  if (dupRm) warnings.push(`${dupRm} linha(s) repetida(s) no RM (mesma chave). Confira se é duplicidade de importação.`);
  if (onlyRm) warnings.push(`${onlyRm} chave(s) no RM que não estão no TXT (cadastro manual ou linha que saiu da origem).`);
  if (dupTxt) warnings.push(`${dupTxt} linha(s) com chave repetida no próprio TXT.`);
  const content = missing.length ? Buffer.concat([...missing.flatMap((l) => [l, eol])]) : null;
  return { inRm: rm.size, txtLines: lines.length, toLoad: missing.length, onlyRm, dupRm, dupTxt, warnings, content };
}

// ---------- Folha: TXT complementar e análise qualitativa (FALTA × DIVERGE) ----------
// REFERÊNCIA = a consulta de validação da ferramenta: o TXT complementar tem EXATAMENTE as linhas que ela aponta como "não subiu"
// (só as colunas da carga), para importar no RM e a validação seguinte dar 100%.
// A validação compara chave + valores, então essas linhas são de dois tipos (análise, não muda o TXT):
//  FALTA   = a chave do registro (rmKey, PK do RM) não existe no RM: importação nova;
//  DIVERGE = a chave existe no RM com outro valor comparado (valor, motivo, função…): DIVERGE_<tabela>.csv mostra a carga e o RM
//            lado a lado. São as linhas que o RM pode recusar ou duplicar ao importar — conferir antes.
// Chave de identidade = colunas da rmKey que a validação compara. Se ela não vai além de CODCOLIGADA/CHAPA (ex.: PFDEPEND compara
// pelo nome, não pelo NRODEPEND), não há como separar (split = false): sem análise de divergência para a tabela.

// Condições de topo de "A AND B AND (C OR D)" (respeita parênteses, textos '...' e nomes [..]).
function topAnd(s) {
  const out = []; let depth = 0; let cur = ''; let str = false; let br = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (!br && ch === "'") str = !str;
    else if (!str && ch === '[') br = true;
    else if (br && ch === ']') br = false;
    else if (!str && !br) {
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      else if (depth === 0 && /\s/.test(s[i - 1] || ' ') && /^AND\s/i.test(s.slice(i, i + 4))) { out.push(cur.trim()); cur = ''; i += 3; continue; }
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

// Validação no formato do modelo da Folha: SELECT … FROM <carga> LEFT JOIN <RM> ON <condições> WHERE <filtro> [ORDER BY …].
const ORDER_RE = /\s+ORDER\s+BY\s+[^()]*$/i;
function parseValidation(sql) {
  const s = String(sql).trim().replace(/;\s*$/, '');
  const m = s.match(/^SELECT\s+[\s\S]*?\s+FROM\s+\[?(\w+)\]?\s+LEFT\s+JOIN\s+\[?(\w+)\]?\s+ON\s+([\s\S]*)\s+WHERE\s+([\s\S]*)$/i);
  if (!m) return null;
  const [, source, rm, on, tail] = m;
  const om = tail.match(ORDER_RE);
  const where = (om ? tail.slice(0, om.index) : tail).trim();
  const order = om ? om[0].trim() : '';
  const colRe = new RegExp(`(?<![\\w.\\]])${rm}\\.\\[?(\\w+)\\]?`, 'i');
  const conds = topAnd(on).map((c) => ({ sql: c, col: ((c.match(colRe) || [])[1] || '').toUpperCase() }));
  if (!conds.length || conds.some((c) => !c.col)) return null;
  return { source, rm, conds, where, order };
}

// Identidade do registro para a tabela do modelo (def = item de TABLES com rmKey) a partir da validação.
function identityOf(def, parsed) {
  const key = (def && def.rmKey) || [];
  const compared = new Set(parsed.conds.map((c) => c.col));
  const id = key.filter((k) => compared.has(k));
  const split = id.some((k) => k !== 'CODCOLIGADA' && k !== 'CHAPA');
  return { split, idCols: split ? id : parsed.conds.map((c) => c.col), valueCols: split ? parsed.conds.map((c) => c.col).filter((c) => !id.includes(c)) : [] };
}

// Carga SEM a coluna CODCOLIGADA (padrão das ZMIGRA geradas pelo Hop): cada carga é de UMA coligada, informada na tela. As
// referências <carga>.CODCOLIGADA da validação viram essa coligada (número validado). Só a carga; a cópia do RM mantém a coluna.
function refsColigada(sql, source) {
  return new RegExp(`(?<![\\w.\\]])\\[?${source}\\]?\\.\\[?CODCOLIGADA\\]?(?![\\w\\]])`, 'i').test(String(sql));
}
function withoutColigada(sql, source, coligada) {
  if (!SRC_RE.test(String(source))) throw new Error(`Tabela da carga inválida: ${source}`);
  const [c] = cleanColigadas({ coligadas: [coligada] });
  const out = String(sql).replace(new RegExp(`(?<![\\w.\\]])\\[?${source}\\]?\\.\\[?CODCOLIGADA\\]?(?![\\w\\]])`, 'gi'), String(c));
  checkSelect(out);
  return out;
}

// Consultas a partir da validação que rodou (já com coligada aplicada). Só leitura (checkSelect).
// txt: as MESMAS linhas da validação, só com as colunas da carga (a validação pode trazer colunas do RM, ex.: PFUFERIAS.CHAPA).
// diverge: as linhas da validação cuja chave existe no RM + [CAMPOS DIVERGENTES] (comparações que não bateram com o registro do RM de
// mesma chave) + os valores do RM desse registro ([RM <coluna>]), para a análise lado a lado.
const qn = (s) => `[${String(s).replace(/]/g, ']]')}]`;
// ORDER BY do TXT, o mesmo dos pipelines do Hop (def.txtOrder), só com as colunas que a carga tem (columns = nomes reais da tabela;
// comparação sem caixa). Sem nenhuma coluna → '' (fica a ordem da validação).
function txtOrderSql(order, columns) {
  const byLower = new Map((columns || []).map((c) => [String(c).toLowerCase(), c]));
  const parts = [];
  for (const o of order || []) {
    const real = byLower.get(String(o.col || '').toLowerCase());
    if (!real) continue;
    parts.push(o.expr ? o.expr : `${qn(real)}${o.desc ? ' DESC' : ''}`);
  }
  return parts.length ? `ORDER BY ${parts.join(', ')}` : '';
}
function classifySql(sql, def, { orderBy = '' } = {}) {
  const p = parseValidation(sql);
  if (!p) return null;
  const id = identityOf(def, p);
  const re = new RegExp(`(?<![\\w.\\]])${p.rm}\\.`, 'gi');
  const asRm = (c) => c.sql.replace(re, 'LV_RM.');
  const idConds = p.conds.filter((c) => id.idCols.includes(c.col)).map(asRm);
  const head = `SELECT ${qn(p.source)}.*\nFROM ${qn(p.source)}\nLEFT JOIN ${qn(p.rm)}\n   ON ${p.conds.map((c) => c.sql).join('\n  AND ')}\nWHERE (${p.where})`;
  const exists = `EXISTS (SELECT 1 FROM ${qn(p.rm)} AS LV_RM WHERE ${idConds.join(' AND ')})`;
  const tailOrder = p.order ? `\n${p.order}` : '';
  const txt = `${head}${orderBy ? `\n${orderBy}` : tailOrder}`;
  let diverge = null;
  if (id.split) {
    const valueConds = p.conds.filter((c) => !id.idCols.includes(c.col));
    const diff = valueConds.map((c) => `CASE WHEN NOT EXISTS (SELECT 1 FROM ${qn(p.rm)} AS LV_RM WHERE ${idConds.join(' AND ')} AND ${asRm(c)}) THEN '${c.col} ' ELSE '' END`);
    const rmCols = [...new Set(valueConds.map((c) => c.col))];
    diverge = `SELECT ${qn(p.source)}.*, RTRIM(CONCAT(${diff.join(', ')}, '')) AS [CAMPOS DIVERGENTES], ${rmCols.map((c) => `LV_R.${qn(c)} AS ${qn(`RM ${c}`)}`).join(', ')}\n`
      + `FROM ${qn(p.source)}\nLEFT JOIN ${qn(p.rm)}\n   ON ${p.conds.map((c) => c.sql).join('\n  AND ')}\n`
      + `OUTER APPLY (SELECT TOP 1 ${rmCols.map((c) => `LV_RM.${qn(c)}`).join(', ')} FROM ${qn(p.rm)} AS LV_RM WHERE ${idConds.join(' AND ')}) AS LV_R\n`
      + `WHERE (${p.where})\n  AND ${exists}${tailOrder}`;
  }
  checkSelect(txt); if (diverge) checkSelect(diverge);
  return { txt, diverge, split: id.split, idCols: id.idCols, valueCols: id.valueCols, source: p.source, rm: p.rm };
}

// Linha do TXT como o Apache Hop grava a ZMIGRA (Text file output dos pipelines de entregáveis, conferido byte a byte):
// campos String sem máscara, trim nos dois lados, separador ";", aspas só se o valor tiver ";" ou aspas, UTF-8 sem BOM, CRLF.
// O Hop converte o tipo lido da tabela: inteiro → como está; decimal/float → como o Java (Double.toString: 1 → "1.0");
// nulo → vazio. Tipos sem conversão conferida (data, bit, binário…) não são gerados: a tabela vai para o resumo como pendência.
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
// values/kinds sem a coluna CODCOLIGADA. Devolve { line, enclosed } (enclosed = campos que precisaram de aspas: aviso no resumo).
function folhaTxtLine(values, kinds) {
  let enclosed = 0;
  const cells = values.map((v, i) => {
    if (v === null || v === undefined) return '';
    const s = kinds[i] === 'double' ? javaDouble(v) : kinds[i] === 'int' ? String(v) : String(v).trim();
    if (s.includes(';') || s.includes('"')) { enclosed++; return `"${s.replace(/"/g, '""')}"`; }
    return s;
  });
  return { line: `${cells.join(';')}\r\n`, enclosed };
}
// Nome do arquivo como nos entregáveis: ZMIGRA_PFFINANC + coligada 5 → COL_5\PFFINANC_COL_5.txt
function folhaTxtName(source, coligada) {
  if (!SRC_RE.test(String(source))) throw new Error(`Tabela da carga inválida: ${source}`);
  const [c] = cleanColigadas({ coligadas: [coligada] });
  return { folder: `COL_${c}`, file: `${String(source).replace(/^ZMIGRA_/i, '')}_COL_${c}.txt` };
}

module.exports = { SYSTEMS, PREFIX, MARKER, CODE_RE, TABLE_RE, consultaCode, cleanParams, renderRm, checkSelect, systemOf, pickTables, sourceOf, norm, splitTxt, keyOf, computeComplement, crc32,
  LIMITS, outputColumns, partColumnOf, statsSql, planParts, partSql, partLabel, cleanColigadas, coligadaFilter, coligadaWhere, scopeValidation, allRowsSql,
  topAnd, parseValidation, identityOf, refsColigada, withoutColigada, classifySql, txtOrderSql, javaDouble, txtType, folhaTxtLine, folhaTxtName };
