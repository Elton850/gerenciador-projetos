// Gera src/tools/load-validator/catalog-folha.js a partir de docs/fontes/"SQL FOLHA - VERIFICA DIFERENCA ENTRE RM E ORIGEM.txt"
// (cópia do "SQL - VERIFICA DIFERENÇA ENTRE RM E ORIGEM" da área de migração). Uso: node scripts/gera-catalogo-folha.js
//
// Cada bloco do arquivo: título entre linhas "=====", "-USAR NO RM" + consulta do RM e (quase sempre) a consulta de validação na
// base de migração (ZMIGRA_* × cópia do RM). Adaptações, nada além disso:
//  1. Coligada: o arquivo da Folha não filtra; acrescenta "WHERE CODCOLIGADA = {{CODCOLIGADA}}" (o do Educacional já tinha o filtro).
//     Fora isso a consulta do RM fica IGUAL à da origem: SQL simples, que roda em RM sobre SQL Server ou Oracle (sem CONVERT etc.).
//  2. Datas, tratadas NA BASE DE MIGRAÇÃO (SQL Server): a cópia do RM é texto e a API devolve "2026-02-04T00:00:00-03:00"; nas
//     validações, FORMAT(<tabela RM>.<data>, ...) e CAST(<tabela RM>.<data> AS DATE) viram ...CAST(LEFT(<tabela RM>.<data>, 10) AS DATE)...
//     (os 10 primeiros caracteres = AAAA-MM-DD; FORMAT não aceita texto e CAST não aceita o fuso).
//  3. Valores numéricos que podem estar vazios dos dois lados: nas validações, a condição de valor convertido
//     ("AND A = CAST(REPLACE(...) AS FLOAT)" ou o inverso) vira "AND (A = B OR (A IS NULL AND B IS NULL))".
//     Com "=", NULL nunca é igual a NULL e o período aparecia como "não subiu" sem diferença real
//     (BOA LOCAÇÃO, 19/11/2026: 30.638 linhas da PFPERFF com base vazia na carga e no RM).
'use strict';
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', 'docs', 'fontes', 'SQL FOLHA - VERIFICA DIFERENCA ENTRE RM E ORIGEM.txt');
const OUT = path.join(__dirname, '..', 'src', 'tools', 'load-validator', 'catalog-folha.js');

function blocks(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const out = []; let cur = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^=+$/.test(l.trim()) && lines[i + 1] && /=+$/.test(lines[i + 1].trim()) && !/^=+$/.test(lines[i + 1].trim())) {
      cur = { title: lines[i + 1].replace(/=+$/, '').trim(), body: [] }; out.push(cur); i += 2; continue;
    }
    if (cur) cur.body.push(l);
  }
  return out;
}

// Separa o bloco em: consulta do RM (depois de "-USAR NO RM") e consulta de validação (o SELECT seguinte, até o fim).
function split(body) {
  const text = body.join('\n');
  const rmAt = text.search(/^-USAR NO RM\s*$/m);
  if (rmAt < 0) throw new Error('bloco sem -USAR NO RM');
  const after = text.slice(rmAt).split('\n').slice(1).join('\n');
  const parts = after.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const rm = parts.shift();
  const rest = parts.join('\n\n').replace(/^-[^\n]*\n/gm, '').trim(); // tira rótulos como "-VERIFICA PERIODOS DE FICHA"
  return { rm, validation: rest || null };
}

function adaptRm(sql) {
  const m = sql.match(/^SELECT\s+([\s\S]*?)\s+FROM\s+(\w+)\s*$/i);
  if (!m) throw new Error(`consulta do RM fora do formato esperado:\n${sql}`);
  const cols = m[1].split(',').map((c) => c.trim()).filter(Boolean);
  const table = m[2].toUpperCase();
  if (cols.some((c) => !/^[A-Z][A-Z0-9_]*$/i.test(c))) throw new Error(`consulta do RM com expressão (só colunas simples):\n${sql}`);
  return { table, cols, sql: `SELECT\n  ${cols.join(',\n  ')}\nFROM ${table}\nWHERE CODCOLIGADA = {{CODCOLIGADA}}` };
}

// Adaptação 3: comparação de valor convertido (CAST(... AS FLOAT)) aceita vazio dos dois lados.
function nullSafeValue(line) {
  if (!/CAST\s*\([\s\S]*\sAS\s+FLOAT\s*\)/i.test(line)) return line;
  const m = line.match(/^(\s*AND\s+)(.+?)\s+=\s+(.+?)\s*$/i);
  if (!m || /=/.test(m[2]) || /=/.test(m[3])) return line;
  return `${m[1]}(${m[2]} = ${m[3]} OR (${m[2]} IS NULL AND ${m[3]} IS NULL))`;
}

function adaptValidation(sql, table) {
  const day = (c) => `CAST(LEFT(${table}.${c}, 10) AS DATE)`;
  return sql.split('\n').map(nullSafeValue).join('\n').replace(new RegExp(`CAST\\(\\s*${table}\\.(\\w+)\\s+AS\\s+DATE\\s*\\)`, 'gi'), (_, c) => day(c))
    .replace(new RegExp(`FORMAT\\(\\s*${table}\\.(\\w+)\\s*,`, 'g'), (_, c) => `FORMAT(${day(c)},`)
    .replace(/[ \t]+$/gm, '').replace(/\t/g, ' ');
}

// Chave primária de cada tabela NO RM, lida do dicionário de um RM real (CorporeRM: sys.indexes, is_primary_key) em 03/12/2026, sem
// LOGID (coluna técnica do RM, não vem da carga). Usada para separar o "não subiu" em FALTA (a chave não existe no RM → vai para o TXT
// complementar) e DIVERGE (a chave existe, outro campo comparado difere → análise, nunca vai para o TXT, para não duplicar no RM).
const RM_KEYS = {
  PFDEPEND: ['CODCOLIGADA', 'CHAPA', 'NRODEPEND'], PFUFERIAS: ['CODCOLIGADA', 'CHAPA', 'FIMPERAQUIS'],
  PFUFERIASPER: ['CODCOLIGADA', 'CHAPA', 'FIMPERAQUIS', 'DATAPAGTO'], PFUFERIASRECIBO: ['CODCOLIGADA', 'CHAPA', 'FIMPERAQUIS', 'DATAPAGTO'],
  PFUFERIASVERBAS: ['CODCOLIGADA', 'CHAPA', 'FIMPERAQUIS', 'DATAPAGTO', 'CODEVENTO'], PFHSTSAL: ['CODCOLIGADA', 'CHAPA', 'DTMUDANCA', 'NROSALARIO'],
  PFHSTFCO: ['CODCOLIGADA', 'CHAPA', 'DTMUDANCA'], PFHSTSEC: ['CODCOLIGADA', 'CHAPA', 'DTMUDANCA'], PFHSTSIT: ['CODCOLIGADA', 'CHAPA', 'DATAMUDANCA'],
  PFHSTCSD: ['CODCOLIGADA', 'CHAPA', 'DTCONTRIBUICAO'], PFHSTNDP: ['CODCOLIGADA', 'CHAPA', 'DTMUDANCA'], PFHSTAFT: ['CODCOLIGADA', 'CHAPA', 'DTINICIO'],
  PFPERFF: ['CODCOLIGADA', 'CHAPA', 'ANOCOMP', 'MESCOMP', 'NROPERIODO'], PFFINANC: ['CODCOLIGADA', 'CHAPA', 'ANOCOMP', 'MESCOMP', 'NROPERIODO', 'CODEVENTO'],
};

// Ordem das linhas no TXT, a mesma dos pipelines de entregáveis da Folha no Hop (MIGRACAO\PIPELINES\ENTREGAVEIS\*.hpl: passo
// "Sort rows" e, na PFHSTSAL, o ORDER BY do Table input), lida em 03/12/2026. Coluna da carga (nome da ZMIGRA); "desc" = decrescente;
// "expr" = expressão fixa do pipeline. Na geração do TXT entram só as colunas que existem na ZMIGRA (sem CODCOLIGADA, no padrão do Hop).
const TXT_ORDER = {
  PFDEPEND: ['CODCOLIGADA', 'CHAPA', 'Nº do Dependente'],
  PFUFERIAS: ['CODCOLIGADA', 'CHAPA', { col: 'Indicativo de período aquisitivo aberto', desc: true }, 'Data final do período aquisitivo'],
  PFUFERIASPER: ['CODCOLIGADA', 'CHAPA', 'Data final do período aquisitivo'],
  PFUFERIASRECIBO: ['CODCOLIGADA', 'CHAPA', 'Data final do período aquisitivo'],
  PFUFERIASVERBAS: ['CODCOLIGADA', 'CHAPA', 'Data final do período aquisitivo', 'CODEVENTO'],
  PFHSTSAL: ['CODCOLIGADA', 'CHAPA', { expr: "CAST(REPLACE([Valor atual do salário], ',', '.') AS FLOAT)", col: 'Valor atual do salário' }],
  PFHSTFCO: ['CODCOLIGADA', 'CHAPA', 'Data da Mudança (ddmmaaaa hh:mm:ss)'],
  PFHSTSEC: ['CODCOLIGADA', 'CHAPA', 'Data da Mudança (ddmmaaaa hh:mm:ss)'],
  PFHSTSIT: ['CODCOLIGADA', 'CHAPA', 'DATAMUDANCA'],
  PFHSTCSD: ['CODCOLIGADA', 'CHAPA', 'Data de contribuição'],
  PFHSTNDP: ['CODCOLIGADA', 'CHAPA', 'Data de mudança (ddmmaaaa hh:mm:ss)'],
  PFHSTAFT: ['CODCOLIGADA', 'CHAPA', 'Data de início'],
  PFPERFF: ['CODCOLIGADA', 'CHAPA', 'ANOCOMP', 'MESCOMP', 'NROPERIODO'],
  PFFINANC: ['CODCOLIGADA', 'CHAPA', 'Ano de Competência', 'Mês de Competência', 'Número do Período', 'Código do Evento'],
};
const orderOf = (t) => (TXT_ORDER[t] || []).map((o) => (typeof o === 'string' ? { col: o } : o));

const tables = blocks(fs.readFileSync(SRC, 'utf8')).map((b) => {
  const { rm, validation } = split(b.body);
  const r = adaptRm(rm);
  if (!RM_KEYS[r.table]) throw new Error(`tabela sem chave do RM em RM_KEYS: ${r.table}`);
  if (!TXT_ORDER[r.table]) throw new Error(`tabela sem ordem do TXT em TXT_ORDER: ${r.table}`);
  return { table: r.table, title: b.title, rmSql: r.sql, rmKey: RM_KEYS[r.table], txtOrder: orderOf(r.table), validations: validation ? [{ label: r.table, sql: adaptValidation(validation, r.table) }] : [] };
});

const head = `// GERADO por scripts/gera-catalogo-folha.js a partir de docs/fontes/"SQL FOLHA - VERIFICA DIFERENCA ENTRE RM E ORIGEM.txt".
// Não editar à mão: rode o gerador. Adaptações: filtro da coligada (consulta do RM igual à da origem, roda em SQL Server ou
// Oracle), datas tratadas na base (CAST(LEFT(col, 10) AS DATE)) e valor convertido aceitando vazio dos dois lados
// (A = B OR (A IS NULL AND B IS NULL)) nas validações. Parâmetro: {{CODCOLIGADA}}.
// TABLES: ordem do arquivo de origem. rmSql roda NO RM (consulta temporária, sistema P); validations rodam NA BASE DE MIGRAÇÃO (só
// leitura) e devolvem as linhas da carga (ZMIGRA_*) que não estão na cópia do RM. rmKey: chave primária da tabela no RM (sem LOGID),
// separa FALTA × DIVERGE. txtOrder: ordem das linhas no TXT, a dos pipelines do Hop. COMPLEMENT: vazio — na Folha o TXT complementar sai das próprias linhas da ZMIGRA (catalog.folhaTxtLine),
// porque o TXT do Hop é a ZMIGRA inteira, coluna por coluna (conferido byte a byte com os TXT entregues).
'use strict';

`;
const body = `const TABLES = ${JSON.stringify(tables.map(({ title, ...t }) => ({ ...t, title })), null, 2)};

const COMPLEMENT = [];

module.exports = { TABLES, COMPLEMENT };
`;
// --check: só confere se o arquivo atual é a saída do gerador (ignora CRLF × LF do checkout do Windows); não grava nada.
if (process.argv.includes('--check')) {
  const norm = (s) => s.replace(/\r\n/g, '\n');
  const same = fs.existsSync(OUT) && norm(fs.readFileSync(OUT, 'utf8')) === norm(head + body);
  console.log(same ? 'catalog-folha.js confere com o arquivo de origem' : 'catalog-folha.js DIFERENTE do que o gerador produz: rode node scripts/gera-catalogo-folha.js');
  process.exit(same ? 0 : 1);
}
fs.writeFileSync(OUT, head + body);
console.log(`${tables.length} tabelas → ${path.relative(process.cwd(), OUT)}`);
for (const t of tables) console.log(`  ${t.table.padEnd(16)} validações: ${t.validations.length}  (${t.title})`);
