// Validação de Carga — modelo da FOLHA (sistema P do RM), ESTRUTURADO. Nasceu do "SQL FOLHA - VERIFICA DIFERENCA ENTRE RM E ORIGEM"
// (docs/fontes, referência da área de migração) e virou dados: por tabela, a carga (ZMIGRA_*), os campos comparados (coluna do RM ×
// coluna da carga, tipo, se é chave) e a ordem das linhas no TXT do Hop. O SQL de comparação é MONTADO por folha.js a partir deste
// modelo + as regras da base (Validação de Carga → Folha → Regras de comparação), nunca vem da tela.
//
// Campo: [colunaRM, colunaCarga, tipo, opções]
//   tipo: 'int' | 'text' | 'num' (valor com vírgula na carga) | 'date' (ddmmaaaa[ hh:mm:ss] na carga × data ISO no RM: compara o dia)
//   opções.key: faz parte da chave do registro no RM (PK sem LOGID) → separa FALTA (chave não existe no RM) × DIVERGE (existe com
//               outro valor). CODCOLIGADA e CHAPA são chave em todas.
//   opções.mode: modo padrão do campo de valor ('exato' | 'ignorar'). 'ignorar' = disponível nas regras, desligado por padrão
//               (o arquivo de origem não comparava).
// colunaCarga: nome do layout do TXT (a ZMIGRA tem as mesmas colunas + CODCOLIGADA, acrescentada depois). A resolução na base é
// tolerante a acento/caixa/espaços (ex.: "Fêrias" × "Férias").
// txtOrder: ORDER BY dos pipelines do Hop (MIGRACAO\PIPELINES\ENTREGAVEIS), conferido com os TXT entregues. num: ordena como número.
// rmSql: só as colunas do RM dos campos (a extração traz exatamente o que a comparação usa) e o filtro da coligada. Campos a mais
// da base (regras) entram na consulta na hora de Conferir (api.js, folha.withExtra + folha.rmSqlOf).
'use strict';
const { rmSqlOf } = require('./folha');

const K = { key: true };
const CHAVE = [['CODCOLIGADA', 'CODCOLIGADA', 'int', K], ['CHAPA', 'CHAPA', 'text', K]];

const MODEL = [
  { table: 'PFDEPEND', title: 'Dependentes', source: 'ZMIGRA_PFDEPEND',
    fields: [...CHAVE, ['NRODEPEND', 'Nº do Dependente', 'int', K], ['NOME', 'Nome do Dependente', 'text'], ['CPF', 'CPF do Dependente', 'text', { mode: 'ignorar' }], ['DTNASCIMENTO', 'Data de Nasc. Do Dependente', 'date', { mode: 'ignorar' }]],
    txtOrder: [{ col: 'CODCOLIGADA' }, { col: 'CHAPA' }, { col: 'Nº do Dependente' }] },
  { table: 'PFUFERIAS', title: 'Período aquisitivo', source: 'ZMIGRA_PFUFERIAS',
    fields: [...CHAVE, ['FIMPERAQUIS', 'Data final do período aquisitivo', 'date', K], ['INICIOPERAQUIS', 'Data inicial do período aquisitivo', 'date'], ['PERIODOABERTO', 'Indicativo de período aquisitivo aberto', 'int', { mode: 'ignorar' }]],
    txtOrder: [{ col: 'CODCOLIGADA' }, { col: 'CHAPA' }, { col: 'Indicativo de período aquisitivo aberto', desc: true }, { col: 'Data final do período aquisitivo' }] },
  { table: 'PFUFERIASPER', title: 'Período de gozo', source: 'ZMIGRA_PFUFERIASPER',
    fields: [...CHAVE, ['FIMPERAQUIS', 'Data final do período aquisitivo', 'date', K], ['DATAPAGTO', 'Data de pagamento das férias', 'date', K], ['DATAINICIO', 'Data de início das férias', 'date'], ['DATAFIM', 'Data de fim das férias', 'date'], ['DATAAVISO', 'Data de aviso das férias', 'date']],
    txtOrder: [{ col: 'CODCOLIGADA' }, { col: 'CHAPA' }, { col: 'Data final do período aquisitivo' }] },
  { table: 'PFUFERIASRECIBO', title: 'Recibo de férias', source: 'ZMIGRA_PFUFERIASRECIBO',
    fields: [...CHAVE, ['FIMPERAQUIS', 'Data final do período aquisitivo', 'date', K], ['DATAPAGTO', 'Data de pagamento das férias', 'date', K], ['IRRF', 'Desconto de Irrf', 'num'], ['BASEIRRF', 'Base de Irrf', 'num'], ['LIQUIDO', 'Valor Líquido do Recibo de Férias', 'num']],
    txtOrder: [{ col: 'CODCOLIGADA' }, { col: 'CHAPA' }, { col: 'Data final do período aquisitivo' }] },
  { table: 'PFUFERIASVERBAS', title: 'Verbas de férias', source: 'ZMIGRA_PFUFERIASVERBAS',
    fields: [...CHAVE, ['FIMPERAQUIS', 'Data final do período aquisitivo', 'date', K], ['DATAPAGTO', 'Data de pagamento das férias', 'date', K], ['CODEVENTO', 'CODEVENTO', 'text', K], ['REF', 'Valor referência do evento', 'num'], ['VALOR', 'Valor da verba', 'num']],
    txtOrder: [{ col: 'CODCOLIGADA' }, { col: 'CHAPA' }, { col: 'Data final do período aquisitivo' }, { col: 'CODEVENTO' }] },
  { table: 'PFHSTSAL', title: 'Histórico de salário', source: 'ZMIGRA_PFHSTSAL',
    fields: [...CHAVE, ['DTMUDANCA', 'Data de mudança (ddmmaaaa hh:mm:ss)', 'date', K], ['NROSALARIO', 'Número do salário', 'int', K], ['MOTIVO', 'Motivo de alteração salarial', 'text'], ['SALARIO', 'Valor atual do salário', 'num']],
    txtOrder: [{ col: 'CODCOLIGADA' }, { col: 'CHAPA' }, { col: 'Valor atual do salário', num: true }] },
  { table: 'PFHSTFCO', title: 'Histórico de função', source: 'ZMIGRA_PFHSTFCO',
    fields: [...CHAVE, ['DTMUDANCA', 'Data da Mudança (ddmmaaaa hh:mm:ss)', 'date', K], ['MOTIVO', 'Código do Motivo da Mud. De Função', 'text'], ['CODFUNCAO', 'Código da Função', 'text']],
    txtOrder: [{ col: 'CODCOLIGADA' }, { col: 'CHAPA' }, { col: 'Data da Mudança (ddmmaaaa hh:mm:ss)' }] },
  { table: 'PFHSTSEC', title: 'Histórico de seção', source: 'ZMIGRA_PFHSTSEC',
    fields: [...CHAVE, ['DTMUDANCA', 'Data da Mudança (ddmmaaaa hh:mm:ss)', 'date', K], ['MOTIVO', 'Código do Motivo da Mud. De Seção', 'text'], ['CODSECAO', 'Código da Seção', 'text']],
    txtOrder: [{ col: 'CODCOLIGADA' }, { col: 'CHAPA' }, { col: 'Data da Mudança (ddmmaaaa hh:mm:ss)' }] },
  // PFHSTSIT: duas mudanças no mesmo dia (ex.: 38→A e 39→R) vêm com a mesma hora na carga; o RM separa somando 1 minuto. Como a
  // data compara pelo dia, a NOVASITUACAO entra na chave (visto na BOA LOCAÇÃO: dia+situação é único no RM, dia sozinho não).
  { table: 'PFHSTSIT', title: 'Histórico de situação', source: 'ZMIGRA_PFHSTSIT',
    fields: [...CHAVE, ['DATAMUDANCA', 'DATAMUDANCA', 'date', K], ['NOVASITUACAO', 'NOVASITUACAO', 'text', K], ['MOTIVO', 'MOTIVO', 'text']],
    txtOrder: [{ col: 'CODCOLIGADA' }, { col: 'CHAPA' }, { col: 'DATAMUDANCA' }] },
  { table: 'PFHSTCSD', title: 'Contribuição sindical', source: 'ZMIGRA_PFHSTCSD',
    fields: [...CHAVE, ['DTCONTRIBUICAO', 'Data de contribuição', 'date', K], ['CODSINDICATO', 'Código do sindicato', 'text']],
    txtOrder: [{ col: 'CODCOLIGADA' }, { col: 'CHAPA' }, { col: 'Data de contribuição' }] },
  { table: 'PFHSTNDP', title: 'Nº de dependentes', source: 'ZMIGRA_PFHSTNDEP',
    fields: [...CHAVE, ['DTMUDANCA', 'Data de mudança (ddmmaaaa hh:mm:ss)', 'date', K], ['NRODEPENDIRRF', 'Número de dep. que incidem no IRRF', 'int'], ['NRODEPENDSALFAM', 'Número de dependentes de salário família', 'int']],
    txtOrder: [{ col: 'CODCOLIGADA' }, { col: 'CHAPA' }, { col: 'Data de mudança (ddmmaaaa hh:mm:ss)' }] },
  { table: 'PFHSTAFT', title: 'Afastamentos', source: 'ZMIGRA_PFHSTAFT',
    fields: [...CHAVE, ['DTINICIO', 'Data de início', 'date', K], ['DTFINAL', 'Data final', 'date'], ['TIPO', 'Tipo', 'text'], ['MOTIVO', 'Motivo do afastamento', 'text']],
    txtOrder: [{ col: 'CODCOLIGADA' }, { col: 'CHAPA' }, { col: 'Data de início' }] },
  { table: 'PFPERFF', title: 'Períodos da ficha financeira', source: 'ZMIGRA_PFPERFF',
    fields: [...CHAVE, ['ANOCOMP', 'ANOCOMP', 'int', K], ['MESCOMP', 'MESCOMP', 'int', K], ['NROPERIODO', 'NROPERIODO', 'int', K], ['BASEINSS', 'BASEINSS', 'num'], ['BASEIRRF', 'BASEIRRF', 'num'], ['BASEFGTS', 'BASEFGTS', 'num']],
    txtOrder: [{ col: 'CODCOLIGADA' }, { col: 'CHAPA' }, { col: 'ANOCOMP' }, { col: 'MESCOMP' }, { col: 'NROPERIODO' }] },
  { table: 'PFFINANC', title: 'Ficha financeira', source: 'ZMIGRA_PFFINANC',
    fields: [...CHAVE, ['ANOCOMP', 'Ano de Competência', 'int', K], ['MESCOMP', 'Mês de Competência', 'int', K], ['NROPERIODO', 'Número do Período', 'int', K], ['CODEVENTO', 'Código do Evento', 'text', K],
      ['DTPAGTO', 'Data de Pagamento', 'date'], ['REF', 'Referência', 'num'], ['VALOR', 'Valor', 'num'], ['VALORORIGINAL', 'Valor original', 'num']],
    txtOrder: [{ col: 'CODCOLIGADA' }, { col: 'CHAPA' }, { col: 'Ano de Competência' }, { col: 'Mês de Competência' }, { col: 'Número do Período' }, { col: 'Código do Evento' }] },
];

const KINDS = new Set(['int', 'text', 'num', 'date']);
const RM_COL = /^[A-Z][A-Z0-9_]{0,63}$/;
function fieldOf([rm, src, kind, opt = {}]) {
  if (!RM_COL.test(rm) || !KINDS.has(kind) || !src) throw new Error(`Modelo da Folha: campo inválido ${rm}`);
  return { rm, src, kind, key: !!opt.key, mode: opt.key ? 'exato' : opt.mode || 'exato' };
}

const TABLES = MODEL.map((m) => {
  const fields = m.fields.map(fieldOf);
  const rmSql = rmSqlOf(m.table, fields);
  return { table: m.table, title: m.title, rmSql, validations: [{ label: m.table, source: m.source, folha: true }], folha: { table: m.table, source: m.source, fields, txtOrder: m.txtOrder } };
});

const COMPLEMENT = []; // a Folha gera o complemento das próprias linhas da carga (folha.js), não de TXT + chaves

module.exports = { TABLES, COMPLEMENT };
