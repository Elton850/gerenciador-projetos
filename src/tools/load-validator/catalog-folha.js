// GERADO por scripts/gera-catalogo-folha.js a partir de docs/fontes/"SQL FOLHA - VERIFICA DIFERENCA ENTRE RM E ORIGEM.txt".
// Não editar à mão: rode o gerador. Adaptações: filtro da coligada (consulta do RM igual à da origem, roda em SQL Server ou
// Oracle), datas tratadas na base (CAST(LEFT(col, 10) AS DATE)) e valor convertido aceitando vazio dos dois lados
// (A = B OR (A IS NULL AND B IS NULL)) nas validações. Parâmetro: {{CODCOLIGADA}}.
// TABLES: ordem do arquivo de origem. rmSql roda NO RM (consulta temporária, sistema P); validations rodam NA BASE DE MIGRAÇÃO (só
// leitura) e devolvem as linhas da carga (ZMIGRA_*) que não estão na cópia do RM. rmKey: chave primária da tabela no RM (sem LOGID),
// separa FALTA × DIVERGE. txtOrder: ordem das linhas no TXT, a dos pipelines do Hop. COMPLEMENT: vazio — na Folha o TXT complementar sai das próprias linhas da ZMIGRA (catalog.folhaTxtLine),
// porque o TXT do Hop é a ZMIGRA inteira, coluna por coluna (conferido byte a byte com os TXT entregues).
'use strict';

const TABLES = [
  {
    "table": "PFDEPEND",
    "rmSql": "SELECT\n  CODCOLIGADA,\n  CHAPA,\n  NOME,\n  NRODEPEND,\n  CPF,\n  DTNASCIMENTO\nFROM PFDEPEND\nWHERE CODCOLIGADA = {{CODCOLIGADA}}",
    "rmKey": [
      "CODCOLIGADA",
      "CHAPA",
      "NRODEPEND"
    ],
    "txtOrder": [
      {
        "col": "CODCOLIGADA"
      },
      {
        "col": "CHAPA"
      },
      {
        "col": "Nº do Dependente"
      }
    ],
    "validations": [
      {
        "label": "PFDEPEND",
        "sql": "SELECT ZMIGRA_PFDEPEND.*\nFROM ZMIGRA_PFDEPEND\nLEFT JOIN PFDEPEND\n   ON PFDEPEND.CODCOLIGADA = ZMIGRA_PFDEPEND.CODCOLIGADA\n  AND PFDEPEND.CHAPA  = ZMIGRA_PFDEPEND.CHAPA\n  AND PFDEPEND.NOME   = ZMIGRA_PFDEPEND.[Nome do Dependente]\nWHERE PFDEPEND.CHAPA IS NULL\nORDER BY 1, 2"
      }
    ],
    "title": "DEPENDENTES"
  },
  {
    "table": "PFUFERIAS",
    "rmSql": "SELECT\n  CODCOLIGADA,\n  CHAPA,\n  FIMPERAQUIS,\n  INICIOPERAQUIS,\n  PERIODOABERTO\nFROM PFUFERIAS\nWHERE CODCOLIGADA = {{CODCOLIGADA}}",
    "rmKey": [
      "CODCOLIGADA",
      "CHAPA",
      "FIMPERAQUIS"
    ],
    "txtOrder": [
      {
        "col": "CODCOLIGADA"
      },
      {
        "col": "CHAPA"
      },
      {
        "col": "Indicativo de período aquisitivo aberto",
        "desc": true
      },
      {
        "col": "Data final do período aquisitivo"
      }
    ],
    "validations": [
      {
        "label": "PFUFERIAS",
        "sql": "SELECT ZMIGRA_PFUFERIAS.*, PFUFERIAS.CHAPA\nFROM ZMIGRA_PFUFERIAS\nLEFT JOIN PFUFERIAS\n   ON PFUFERIAS.CODCOLIGADA = ZMIGRA_PFUFERIAS.CODCOLIGADA\n  AND PFUFERIAS.CHAPA = ZMIGRA_PFUFERIAS.CHAPA\n  AND FORMAT(CAST(LEFT(PFUFERIAS.INICIOPERAQUIS, 10) AS DATE), 'ddMMyyyy') = ZMIGRA_PFUFERIAS.[Data inicial do período aquisitivo]\n  AND FORMAT(CAST(LEFT(PFUFERIAS.FIMPERAQUIS, 10) AS DATE), 'ddMMyyyy') = ZMIGRA_PFUFERIAS.[Data final do período aquisitivo]\nWHERE PFUFERIAS.CHAPA IS NULL\nORDER BY 1,2"
      }
    ],
    "title": "PERIODO AQUISISTIVO"
  },
  {
    "table": "PFUFERIASPER",
    "rmSql": "SELECT\n  CODCOLIGADA,\n  CHAPA,\n  FIMPERAQUIS,\n  DATAPAGTO,\n  DATAINICIO,\n  DATAFIM,\n  DATAAVISO\nFROM PFUFERIASPER\nWHERE CODCOLIGADA = {{CODCOLIGADA}}",
    "rmKey": [
      "CODCOLIGADA",
      "CHAPA",
      "FIMPERAQUIS",
      "DATAPAGTO"
    ],
    "txtOrder": [
      {
        "col": "CODCOLIGADA"
      },
      {
        "col": "CHAPA"
      },
      {
        "col": "Data final do período aquisitivo"
      }
    ],
    "validations": [
      {
        "label": "PFUFERIASPER",
        "sql": "SELECT ZMIGRA_PFUFERIASPER.*\nFROM ZMIGRA_PFUFERIASPER\nLEFT JOIN PFUFERIASPER\n   ON PFUFERIASPER.CODCOLIGADA = ZMIGRA_PFUFERIASPER.CODCOLIGADA\n  AND PFUFERIASPER.CHAPA = ZMIGRA_PFUFERIASPER.CHAPA\n  AND FORMAT(CAST(LEFT(PFUFERIASPER.FIMPERAQUIS, 10) AS DATE), 'ddMMyyyy') = ZMIGRA_PFUFERIASPER.[Data final do período aquisitivo]\n  AND FORMAT(CAST(LEFT(PFUFERIASPER.DATAPAGTO, 10) AS DATE), 'ddMMyyyy') = ZMIGRA_PFUFERIASPER.[Data de pagamento das férias]\n  AND FORMAT(CAST(LEFT(PFUFERIASPER.DATAINICIO, 10) AS DATE), 'ddMMyyyy') = ZMIGRA_PFUFERIASPER.[Data de início das férias]\n  AND FORMAT(CAST(LEFT(PFUFERIASPER.DATAFIM, 10) AS DATE), 'ddMMyyyy') = ZMIGRA_PFUFERIASPER.[Data de fim das férias]\n  AND FORMAT(CAST(LEFT(PFUFERIASPER.DATAAVISO, 10) AS DATE), 'ddMMyyyy') = ZMIGRA_PFUFERIASPER.[Data de aviso das férias]\nWHERE PFUFERIASPER.CHAPA IS NULL\nORDER BY 1,2"
      }
    ],
    "title": "PERIODO DE GOZO"
  },
  {
    "table": "PFUFERIASRECIBO",
    "rmSql": "SELECT\n  CODCOLIGADA,\n  CHAPA,\n  FIMPERAQUIS,\n  DATAPAGTO,\n  IRRF,\n  BASEIRRF,\n  LIQUIDO\nFROM PFUFERIASRECIBO\nWHERE CODCOLIGADA = {{CODCOLIGADA}}",
    "rmKey": [
      "CODCOLIGADA",
      "CHAPA",
      "FIMPERAQUIS",
      "DATAPAGTO"
    ],
    "txtOrder": [
      {
        "col": "CODCOLIGADA"
      },
      {
        "col": "CHAPA"
      },
      {
        "col": "Data final do período aquisitivo"
      }
    ],
    "validations": [
      {
        "label": "PFUFERIASRECIBO",
        "sql": "SELECT ZMIGRA_PFUFERIASRECIBO.*\nFROM ZMIGRA_PFUFERIASRECIBO\nLEFT JOIN PFUFERIASRECIBO\n   ON PFUFERIASRECIBO.CODCOLIGADA          = ZMIGRA_PFUFERIASRECIBO.CODCOLIGADA\n  AND PFUFERIASRECIBO.CHAPA            = ZMIGRA_PFUFERIASRECIBO.CHAPA\n  AND FORMAT(CAST(LEFT(PFUFERIASRECIBO.FIMPERAQUIS, 10) AS DATE), 'ddMMyyyy')  = ZMIGRA_PFUFERIASRECIBO.[Data final do período aquisitivo]\n  AND FORMAT(CAST(LEFT(PFUFERIASRECIBO.DATAPAGTO, 10) AS DATE), 'ddMMyyyy')  = ZMIGRA_PFUFERIASRECIBO.[Data de pagamento das férias]\n  AND (PFUFERIASRECIBO.IRRF = CAST(REPLACE(ZMIGRA_PFUFERIASRECIBO.[Desconto de Irrf], ',', '.') AS FLOAT) OR (PFUFERIASRECIBO.IRRF IS NULL AND CAST(REPLACE(ZMIGRA_PFUFERIASRECIBO.[Desconto de Irrf], ',', '.') AS FLOAT) IS NULL))\n  AND (PFUFERIASRECIBO.BASEIRRF = CAST(REPLACE(ZMIGRA_PFUFERIASRECIBO.[Base de Irrf], ',', '.') AS FLOAT) OR (PFUFERIASRECIBO.BASEIRRF IS NULL AND CAST(REPLACE(ZMIGRA_PFUFERIASRECIBO.[Base de Irrf], ',', '.') AS FLOAT) IS NULL))\n  AND (PFUFERIASRECIBO.LIQUIDO = CAST(REPLACE(ZMIGRA_PFUFERIASRECIBO.[Valor Líquido do Recibo de Fêrias], ',', '.') AS FLOAT) OR (PFUFERIASRECIBO.LIQUIDO IS NULL AND CAST(REPLACE(ZMIGRA_PFUFERIASRECIBO.[Valor Líquido do Recibo de Fêrias], ',', '.') AS FLOAT) IS NULL))\nWHERE PFUFERIASRECIBO.CHAPA IS NULL\nORDER BY 1,2"
      }
    ],
    "title": "RECIBO DE FERIAS"
  },
  {
    "table": "PFUFERIASVERBAS",
    "rmSql": "SELECT\n  CODCOLIGADA,\n  CHAPA,\n  FIMPERAQUIS,\n  DATAPAGTO,\n  CODEVENTO,\n  REF,\n  VALOR\nFROM PFUFERIASVERBAS\nWHERE CODCOLIGADA = {{CODCOLIGADA}}",
    "rmKey": [
      "CODCOLIGADA",
      "CHAPA",
      "FIMPERAQUIS",
      "DATAPAGTO",
      "CODEVENTO"
    ],
    "txtOrder": [
      {
        "col": "CODCOLIGADA"
      },
      {
        "col": "CHAPA"
      },
      {
        "col": "Data final do período aquisitivo"
      },
      {
        "col": "CODEVENTO"
      }
    ],
    "validations": [
      {
        "label": "PFUFERIASVERBAS",
        "sql": "SELECT ZMIGRA_PFUFERIASVERBAS.*\nFROM ZMIGRA_PFUFERIASVERBAS\nLEFT JOIN PFUFERIASVERBAS\n   ON PFUFERIASVERBAS.CODCOLIGADA          = ZMIGRA_PFUFERIASVERBAS.CODCOLIGADA\n  AND PFUFERIASVERBAS.CHAPA            = ZMIGRA_PFUFERIASVERBAS.CHAPA\n  AND FORMAT(CAST(LEFT(PFUFERIASVERBAS.FIMPERAQUIS, 10) AS DATE), 'ddMMyyyy')  = ZMIGRA_PFUFERIASVERBAS.[Data final do período aquisitivo]\n  AND FORMAT(CAST(LEFT(PFUFERIASVERBAS.DATAPAGTO, 10) AS DATE), 'ddMMyyyy')  = ZMIGRA_PFUFERIASVERBAS.[Data de pagamento das férias]\n  AND PFUFERIASVERBAS.CODEVENTO           = ZMIGRA_PFUFERIASVERBAS.CODEVENTO\n  AND (PFUFERIASVERBAS.REF = CAST(REPLACE(ZMIGRA_PFUFERIASVERBAS.[Valor referência do evento], ',','.') AS FLOAT) OR (PFUFERIASVERBAS.REF IS NULL AND CAST(REPLACE(ZMIGRA_PFUFERIASVERBAS.[Valor referência do evento], ',','.') AS FLOAT) IS NULL))\n  AND (PFUFERIASVERBAS.VALOR = CAST(REPLACE(ZMIGRA_PFUFERIASVERBAS.[Valor da verba], ',','.') AS FLOAT) OR (PFUFERIASVERBAS.VALOR IS NULL AND CAST(REPLACE(ZMIGRA_PFUFERIASVERBAS.[Valor da verba], ',','.') AS FLOAT) IS NULL))\nWHERE PFUFERIASVERBAS.CHAPA IS NULL\nORDER BY 1,2"
      }
    ],
    "title": "VERBAS DE FERIAS"
  },
  {
    "table": "PFHSTSAL",
    "rmSql": "SELECT\n  CODCOLIGADA,\n  CHAPA,\n  DTMUDANCA,\n  MOTIVO,\n  SALARIO\nFROM PFHSTSAL\nWHERE CODCOLIGADA = {{CODCOLIGADA}}",
    "rmKey": [
      "CODCOLIGADA",
      "CHAPA",
      "DTMUDANCA",
      "NROSALARIO"
    ],
    "txtOrder": [
      {
        "col": "CODCOLIGADA"
      },
      {
        "col": "CHAPA"
      },
      {
        "expr": "CAST(REPLACE([Valor atual do salário], ',', '.') AS FLOAT)",
        "col": "Valor atual do salário"
      }
    ],
    "validations": [
      {
        "label": "PFHSTSAL",
        "sql": "SELECT ZMIGRA_PFHSTSAL.*\nFROM ZMIGRA_PFHSTSAL\nLEFT JOIN PFHSTSAL\n   ON PFHSTSAL.CODCOLIGADA      = ZMIGRA_PFHSTSAL.CODCOLIGADA\n  AND PFHSTSAL.CHAPA       = ZMIGRA_PFHSTSAL.Chapa\n  AND FORMAT(CAST(LEFT(PFHSTSAL.DTMUDANCA, 10) AS DATE), 'ddMMyyyy') = LEFT(ZMIGRA_PFHSTSAL.[Data de mudança (ddmmaaaa hh:mm:ss)],8)\n  AND PFHSTSAL.MOTIVO       = ZMIGRA_PFHSTSAL.[Motivo de alteração salarial]\n  AND (PFHSTSAL.SALARIO = CAST(REPLACE(ZMIGRA_PFHSTSAL.[Valor atual do salário],',','.') AS FLOAT) OR (PFHSTSAL.SALARIO IS NULL AND CAST(REPLACE(ZMIGRA_PFHSTSAL.[Valor atual do salário],',','.') AS FLOAT) IS NULL))\nWHERE PFHSTSAL.CHAPA IS NULL"
      }
    ],
    "title": "HISTORIO DE SALARIO"
  },
  {
    "table": "PFHSTFCO",
    "rmSql": "SELECT\n  CODCOLIGADA,\n  CHAPA,\n  DTMUDANCA,\n  MOTIVO,\n  CODFUNCAO\nFROM PFHSTFCO\nWHERE CODCOLIGADA = {{CODCOLIGADA}}",
    "rmKey": [
      "CODCOLIGADA",
      "CHAPA",
      "DTMUDANCA"
    ],
    "txtOrder": [
      {
        "col": "CODCOLIGADA"
      },
      {
        "col": "CHAPA"
      },
      {
        "col": "Data da Mudança (ddmmaaaa hh:mm:ss)"
      }
    ],
    "validations": [
      {
        "label": "PFHSTFCO",
        "sql": "SELECT ZMIGRA_PFHSTFCO.*\nFROM ZMIGRA_PFHSTFCO\nLEFT JOIN PFHSTFCO\n   ON PFHSTFCO.CODCOLIGADA      = ZMIGRA_PFHSTFCO.CODCOLIGADA\n  AND PFHSTFCO.CHAPA       = ZMIGRA_PFHSTFCO.Chapa\n  AND FORMAT(CAST(LEFT(PFHSTFCO.DTMUDANCA, 10) AS DATE), 'ddMMyyyy') = LEFT(ZMIGRA_PFHSTFCO.[Data da Mudança (ddmmaaaa hh:mm:ss)],8)\n  AND PFHSTFCO.MOTIVO       = ZMIGRA_PFHSTFCO.[Código do Motivo da Mud. De Função]\n  AND PFHSTFCO.CODFUNCAO      = ZMIGRA_PFHSTFCO.[Código da Função]\nWHERE PFHSTFCO.CHAPA IS NULL"
      }
    ],
    "title": "HISTORIO DE FUNCAO"
  },
  {
    "table": "PFHSTSEC",
    "rmSql": "SELECT\n  CODCOLIGADA,\n  CHAPA,\n  DTMUDANCA,\n  MOTIVO,\n  CODSECAO\nFROM PFHSTSEC\nWHERE CODCOLIGADA = {{CODCOLIGADA}}",
    "rmKey": [
      "CODCOLIGADA",
      "CHAPA",
      "DTMUDANCA"
    ],
    "txtOrder": [
      {
        "col": "CODCOLIGADA"
      },
      {
        "col": "CHAPA"
      },
      {
        "col": "Data da Mudança (ddmmaaaa hh:mm:ss)"
      }
    ],
    "validations": [
      {
        "label": "PFHSTSEC",
        "sql": "SELECT ZMIGRA_PFHSTSEC.*\nFROM ZMIGRA_PFHSTSEC\nLEFT JOIN PFHSTSEC\n   ON PFHSTSEC.CODCOLIGADA      = ZMIGRA_PFHSTSEC.CODCOLIGADA\n  AND PFHSTSEC.CHAPA       = ZMIGRA_PFHSTSEC.Chapa\n  AND FORMAT(CAST(LEFT(PFHSTSEC.DTMUDANCA, 10) AS DATE), 'ddMMyyyy') = LEFT(ZMIGRA_PFHSTSEC.[Data da Mudança (ddmmaaaa hh:mm:ss)],8)\n  AND PFHSTSEC.MOTIVO       = ZMIGRA_PFHSTSEC.[Código do Motivo da Mud. De Seção]\n  AND PFHSTSEC.CODSECAO       = ZMIGRA_PFHSTSEC.[Código da Seção]\nWHERE PFHSTSEC.CHAPA IS NULL"
      }
    ],
    "title": "HISTORIO DE SECAO"
  },
  {
    "table": "PFHSTSIT",
    "rmSql": "SELECT\n  CODCOLIGADA,\n  CHAPA,\n  DATAMUDANCA,\n  MOTIVO,\n  NOVASITUACAO\nFROM PFHSTSIT\nWHERE CODCOLIGADA = {{CODCOLIGADA}}",
    "rmKey": [
      "CODCOLIGADA",
      "CHAPA",
      "DATAMUDANCA"
    ],
    "txtOrder": [
      {
        "col": "CODCOLIGADA"
      },
      {
        "col": "CHAPA"
      },
      {
        "col": "DATAMUDANCA"
      }
    ],
    "validations": [
      {
        "label": "PFHSTSIT",
        "sql": "SELECT ZMIGRA_PFHSTSIT.*\nFROM ZMIGRA_PFHSTSIT\nLEFT JOIN PFHSTSIT\n   ON PFHSTSIT.CODCOLIGADA      = ZMIGRA_PFHSTSIT.CODCOLIGADA\n  AND PFHSTSIT.CHAPA       = ZMIGRA_PFHSTSIT.Chapa\n  AND FORMAT(CAST(LEFT(PFHSTSIT.DATAMUDANCA, 10) AS DATE), 'ddMMyyyy') = LEFT(ZMIGRA_PFHSTSIT.DATAMUDANCA,8)\n  AND PFHSTSIT.MOTIVO       = ZMIGRA_PFHSTSIT.MOTIVO\n  AND PFHSTSIT.NOVASITUACAO      = ZMIGRA_PFHSTSIT.NOVASITUACAO\nWHERE PFHSTSIT.CHAPA IS NULL"
      }
    ],
    "title": "HISTORIO DE SITUACAO"
  },
  {
    "table": "PFHSTCSD",
    "rmSql": "SELECT\n  CODCOLIGADA,\n  CHAPA,\n  DTCONTRIBUICAO,\n  CODSINDICATO\nFROM PFHSTCSD\nWHERE CODCOLIGADA = {{CODCOLIGADA}}",
    "rmKey": [
      "CODCOLIGADA",
      "CHAPA",
      "DTCONTRIBUICAO"
    ],
    "txtOrder": [
      {
        "col": "CODCOLIGADA"
      },
      {
        "col": "CHAPA"
      },
      {
        "col": "Data de contribuição"
      }
    ],
    "validations": [
      {
        "label": "PFHSTCSD",
        "sql": "SELECT ZMIGRA_PFHSTCSD.*\nFROM ZMIGRA_PFHSTCSD\nLEFT JOIN PFHSTCSD\n   ON PFHSTCSD.CODCOLIGADA       = ZMIGRA_PFHSTCSD.CODCOLIGADA\n  AND PFHSTCSD.CHAPA        = ZMIGRA_PFHSTCSD.Chapa\n  AND FORMAT(CAST(LEFT(PFHSTCSD.DTCONTRIBUICAO, 10) AS DATE), 'ddMMyyyy') = LEFT(ZMIGRA_PFHSTCSD.[Data de contribuição],8)\n  AND PFHSTCSD.CODSINDICATO       = ZMIGRA_PFHSTCSD.[Código do sindicato]\nWHERE PFHSTCSD.CHAPA IS NULL"
      }
    ],
    "title": "HISTORIO DE CONTRIBUICAO SINDICAL"
  },
  {
    "table": "PFHSTNDP",
    "rmSql": "SELECT\n  CODCOLIGADA,\n  CHAPA,\n  DTMUDANCA,\n  NRODEPENDIRRF,\n  NRODEPENDSALFAM\nFROM PFHSTNDP\nWHERE CODCOLIGADA = {{CODCOLIGADA}}",
    "rmKey": [
      "CODCOLIGADA",
      "CHAPA",
      "DTMUDANCA"
    ],
    "txtOrder": [
      {
        "col": "CODCOLIGADA"
      },
      {
        "col": "CHAPA"
      },
      {
        "col": "Data de mudança (ddmmaaaa hh:mm:ss)"
      }
    ],
    "validations": [],
    "title": "HISTORIO DE NÚMERO DE DEPENDENTES"
  },
  {
    "table": "PFHSTAFT",
    "rmSql": "SELECT\n  CODCOLIGADA,\n  CHAPA,\n  DTINICIO,\n  DTFINAL,\n  TIPO,\n  MOTIVO\nFROM PFHSTAFT\nWHERE CODCOLIGADA = {{CODCOLIGADA}}",
    "rmKey": [
      "CODCOLIGADA",
      "CHAPA",
      "DTINICIO"
    ],
    "txtOrder": [
      {
        "col": "CODCOLIGADA"
      },
      {
        "col": "CHAPA"
      },
      {
        "col": "Data de início"
      }
    ],
    "validations": [
      {
        "label": "PFHSTAFT",
        "sql": "SELECT ZMIGRA_PFHSTAFT.*\nFROM ZMIGRA_PFHSTAFT\nLEFT JOIN PFHSTAFT\n   ON PFHSTAFT.CODCOLIGADA                      = ZMIGRA_PFHSTAFT.CODCOLIGADA\n  AND PFHSTAFT.CHAPA                            = ZMIGRA_PFHSTAFT.Chapa\n  AND FORMAT(CAST(LEFT(PFHSTAFT.DTINICIO, 10) AS DATE), 'ddMMyyyy')     = ZMIGRA_PFHSTAFT.[Data de início]\n\nAND (\n (\n  PFHSTAFT.DTFINAL IS NULL AND ZMIGRA_PFHSTAFT.[Data final] IS NULL\n ) OR (\n  FORMAT(CAST(LEFT(PFHSTAFT.DTFINAL, 10) AS DATE), 'ddMMyyyy')      = ZMIGRA_PFHSTAFT.[Data final]\n )\n  )\n  AND PFHSTAFT.TIPO                             = ZMIGRA_PFHSTAFT.Tipo\n  AND PFHSTAFT.MOTIVO                           = ZMIGRA_PFHSTAFT.[Motivo do afastamento]\nWHERE PFHSTAFT.CHAPA IS NULL\nORDER BY 1,2"
      }
    ],
    "title": "HISTORIO DE AFASTAMENTO"
  },
  {
    "table": "PFPERFF",
    "rmSql": "SELECT\n  CODCOLIGADA,\n  CHAPA,\n  ANOCOMP,\n  MESCOMP,\n  NROPERIODO,\n  BASEINSS,\n  BASEIRRF,\n  BASEFGTS\nFROM PFPERFF\nWHERE CODCOLIGADA = {{CODCOLIGADA}}",
    "rmKey": [
      "CODCOLIGADA",
      "CHAPA",
      "ANOCOMP",
      "MESCOMP",
      "NROPERIODO"
    ],
    "txtOrder": [
      {
        "col": "CODCOLIGADA"
      },
      {
        "col": "CHAPA"
      },
      {
        "col": "ANOCOMP"
      },
      {
        "col": "MESCOMP"
      },
      {
        "col": "NROPERIODO"
      }
    ],
    "validations": [
      {
        "label": "PFPERFF",
        "sql": "SELECT\n ZMIGRA_PFPERFF.*\nFROM ZMIGRA_PFPERFF\nLEFT JOIN PFPERFF\n   ON PFPERFF.CODCOLIGADA = ZMIGRA_PFPERFF.CODCOLIGADA\n  AND PFPERFF.CHAPA   = ZMIGRA_PFPERFF.CHAPA\n  AND PFPERFF.ANOCOMP  = ZMIGRA_PFPERFF.ANOCOMP\n  AND PFPERFF.MESCOMP  = ZMIGRA_PFPERFF.MESCOMP\n  AND PFPERFF.NROPERIODO = ZMIGRA_PFPERFF.NROPERIODO\n  AND (PFPERFF.BASEINSS = CAST(REPLACE(ZMIGRA_PFPERFF.BASEINSS,',','.') AS FLOAT) OR (PFPERFF.BASEINSS IS NULL AND CAST(REPLACE(ZMIGRA_PFPERFF.BASEINSS,',','.') AS FLOAT) IS NULL))\n  AND (PFPERFF.BASEIRRF = CAST(REPLACE(ZMIGRA_PFPERFF.BASEIRRF,',','.') AS FLOAT) OR (PFPERFF.BASEIRRF IS NULL AND CAST(REPLACE(ZMIGRA_PFPERFF.BASEIRRF,',','.') AS FLOAT) IS NULL))\n  AND (PFPERFF.BASEFGTS = CAST(REPLACE(ZMIGRA_PFPERFF.BASEFGTS,',','.') AS FLOAT) OR (PFPERFF.BASEFGTS IS NULL AND CAST(REPLACE(ZMIGRA_PFPERFF.BASEFGTS,',','.') AS FLOAT) IS NULL))\nWHERE PFPERFF.CHAPA IS NULL"
      }
    ],
    "title": "PERIODO DE FICHA FINANCEIRA"
  },
  {
    "table": "PFFINANC",
    "rmSql": "SELECT\n  CODCOLIGADA,\n  CHAPA,\n  ANOCOMP,\n  MESCOMP,\n  NROPERIODO,\n  CODEVENTO,\n  DTPAGTO,\n  REF,\n  VALOR,\n  VALORORIGINAL\nFROM PFFINANC\nWHERE CODCOLIGADA = {{CODCOLIGADA}}",
    "rmKey": [
      "CODCOLIGADA",
      "CHAPA",
      "ANOCOMP",
      "MESCOMP",
      "NROPERIODO",
      "CODEVENTO"
    ],
    "txtOrder": [
      {
        "col": "CODCOLIGADA"
      },
      {
        "col": "CHAPA"
      },
      {
        "col": "Ano de Competência"
      },
      {
        "col": "Mês de Competência"
      },
      {
        "col": "Número do Período"
      },
      {
        "col": "Código do Evento"
      }
    ],
    "validations": [
      {
        "label": "PFFINANC",
        "sql": "SELECT\n ZMIGRA_PFFINANC.*\nFROM ZMIGRA_PFFINANC\nLEFT JOIN PFFINANC\n  ON ZMIGRA_PFFINANC.CODCOLIGADA = PFFINANC.CODCOLIGADA\n  AND ZMIGRA_PFFINANC.CHAPA = PFFINANC.CHAPA\n  AND ZMIGRA_PFFINANC.[Ano de Competência] = PFFINANC.ANOCOMP\n  AND ZMIGRA_PFFINANC.[Mês de Competência] = PFFINANC.MESCOMP\n  AND ZMIGRA_PFFINANC.[Número do Período] = PFFINANC.NROPERIODO\n  AND ZMIGRA_PFFINANC.[Código do Evento] = PFFINANC.CODEVENTO\n  AND ZMIGRA_PFFINANC.[Data de Pagamento] = FORMAT(CAST(LEFT(PFFINANC.DTPAGTO, 10) AS DATE), 'ddMMyyyy')\n  AND (CAST(REPLACE(ZMIGRA_PFFINANC.[Referência],',','.') AS float) = PFFINANC.REF OR (CAST(REPLACE(ZMIGRA_PFFINANC.[Referência],',','.') AS float) IS NULL AND PFFINANC.REF IS NULL))\n  AND (CAST(REPLACE(ZMIGRA_PFFINANC.[Valor],',','.') AS float) = PFFINANC.VALOR OR (CAST(REPLACE(ZMIGRA_PFFINANC.[Valor],',','.') AS float) IS NULL AND PFFINANC.VALOR IS NULL))\n  AND (CAST(REPLACE(ZMIGRA_PFFINANC.[Valor original],',','.') AS float) = PFFINANC.VALORORIGINAL OR (CAST(REPLACE(ZMIGRA_PFFINANC.[Valor original],',','.') AS float) IS NULL AND PFFINANC.VALORORIGINAL IS NULL))\nWHERE PFFINANC.CHAPA IS NULL"
      }
    ],
    "title": "FICHA FINANCEIRA"
  }
];

const COMPLEMENT = [];

module.exports = { TABLES, COMPLEMENT };
