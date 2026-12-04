# BACKUP-RESTORE — levar tudo para outra máquina

> O aplicativo é **local**: tudo fica na pasta `data\` (ao lado da pasta do aplicativo). Para mudar de máquina ou guardar uma cópia:
> **Configurações → Backup e Restauração**. Código: `src/backup.js` (regras) · `src/backup-channel.js` (backup no canal) ·
> `src/backup-api.js` (rotas) · `public/backup.js` (tela).

## Exportar
1. **Configurações → Backup e Restauração → Exportar tudo**.
2. Deixe marcado **Proteger backup com senha** (recomendado) e informe a senha duas vezes (mínimo de 10 caracteres).
   Opcional: **Incluir as senhas das conexões de banco** (só com senha no backup).
3. Escolha onde salvar. Sai **um arquivo**: `GerenciadorProjetos-Backup-AAAA-MM-DD.gpbackup`.

A senha do backup **não é guardada** em lugar nenhum: sem ela o arquivo não abre. Anote-a no seu gerenciador de senhas.

## Backup no canal (Google Drive) — sem copiar à mão
O **canal** é a pasta de publicação escolhida em **Configurações → Atualizações** (ex.: `G:\Meu Drive\GerenciadorProjetos-canal`).
- **Salvar no canal** (mesmo card do Exportar): grava direto em `<canal>\backups\<COMPUTADOR>\GerenciadorProjetos-Backup-AAAAMMDD-HHMMSS[-partes].gpbackup`.
  **Sempre com senha**: a pasta do canal pode ser compartilhada (configurações da equipe). O app nunca apaga backups manuais.
- **Backup automático no canal** (card próprio; v1.30.0): ligado, faz nos **horários escolhidos** (até 12, ex.: `12:00, 18:00`) nos
  **dias da semana** marcados, com as **partes** marcadas (abaixo). Sem horários: **um por dia** (como antes). O app confere a cada
  minuto (primeira vez ~2 min depois de abrir); fechado no horário = faz **um** ao abrir. Grava em
  `<canal>\backups\<COMPUTADOR>\auto\` e mantém só os **N mais novos** (3 a 60, padrão 10). Falhou ao gravar: espera 30 min.
  A senha dos automáticos fica guardada **protegida pela DPAPI** (só este usuário do Windows abre; nunca volta para a tela).
  Drive fechado/canal inacessível: não grava, mostra “canal inacessível” e tenta de novo depois.
- **Restaurar do canal…** (card Restauração): lista os backups do canal de **todos os computadores** (mais novo primeiro), escolhe →
  senha → mesmo resumo e confirmação do Importar. A tela escolhe pelo id relativo (`backups/PC/arquivo`), nunca por caminho do disco.
- Gravação atômica (temporário + renomear): o Drive nunca sincroniza um backup pela metade. O app nunca cria a pasta do canal.
- Auditoria: `backup-canal-salvo`, `backup-canal-automatico`, `backup-canal-ajustado` (só metadados).

## Partes do backup (v1.30.0)
Cada backup (manual ou automático) leva **tudo** ou só as partes marcadas:

| Parte | O que leva |
|---|---|
| Configurações e cadastros | ciclos, estágios, checklists e itens (modelos), tipos, sistemas de origem, responsáveis, conexões, documentos e modelos (com os arquivos), modelos de e-mail e imagens, ferramentas, Workspace, ajustes, preferências da tela, auditoria |
| Projetos | projetos (cronograma, checklists, contatos, bases, planilhas…), scripts SQL (com versões), evidências do checklist, lembretes, comunicações e documentos gerados |
| Controle de Horas | jornada, apontamentos, cronômetros, observações e seus anexos (`evidencias/horas`) |

- Toda chave do estado e todo arquivo pertence a **uma** parte (`src/backup.js` `partOfKey`/`partOfFile`); o que não é de projetos nem de
  horas é configuração — um campo novo nunca fica fora de um backup completo.
- Backup parcial: nome com sufixo (`-horas`, `-projetos_horas`…) e **formato 2** no manifesto (`parts`). Versões anteriores do app
  recusam o formato 2 (elas substituiriam tudo e apagariam o que não veio). Backup completo continua no formato 1.
- **Restaurar** tudo ou só algumas partes (das que o backup tem): só as marcadas são trocadas; o resto deste computador fica como está
  (`stageAndSwapParts`: mesma troca de pastas, conferência e desfazer da importação completa). Restaurar parcial exige o mesmo esquema
  de dados do app; backup de esquema anterior só restaura completo.

## Importar (outra máquina ou a mesma)
1. Instale/copie o aplicativo e abra (começa vazio).
2. **Configurações → Backup e Restauração → Importar backup** → escolha o `.gpbackup` → senha, se houver.
3. Confira o resumo (data do backup, quantidade de projetos, checklists, scripts, documentos, evidências, horas…) → **Importar**.
4. O aplicativo:
   - salva um **backup automático do estado atual** em `%LOCALAPPDATA%\GerenciadorProjetos\backups\antes-importacao-<data>.gpbackup`;
   - monta os dados novos numa pasta ao lado, confere cada arquivo e troca as pastas;
   - recarrega e **compara** com o backup (resultado: “0 diferenças”). Se algo falhar, **volta ao estado anterior** — nunca fica metade importada.
5. **Caminhos que não existem nesta máquina** (pasta do projeto, bases, Workspace…) aparecem em lista: “Escolher nova pasta…” troca o caminho
   e tudo o que estiver dentro dele. Os demais dados já estão restaurados.

A importação **substitui** os dados atuais — todos, ou só as partes marcadas (não mescla registros de duas máquinas dentro de uma parte).

## O que entra
| Entra | Detalhe |
|---|---|
| Projetos e tudo dentro deles | ciclo, etapas, checklists, pendências herdadas, dependências, observações, bases, planilhas e configurações de importação, cronograma, correções, ambientes RM, contatos |
| Configurações | tipos de projeto, ciclos, estágios, checklists e itens (modelos), responsáveis, sistemas de origem, alertas, jornada e metas de horas, Workspace |
| Comunicações | modelos de e-mail, histórico dos e-mails gerados, imagens dos modelos |
| Documentos e Modelos | o cadastro **e uma cópia dos arquivos** (até 200 MB cada). Na máquina nova, se o caminho original não existir, o arquivo vai para `data\documentos\` |
| Scripts SQL | conteúdo, versões antigas (`.versoes`) e removidos |
| Evidências | arquivos do checklist (inclusive os removidos, que nunca são apagados) |
| Controle de horas | apontamentos, cronômetros, observações do dia e seus anexos |
| Conexões | cadastro (servidor, base, usuário…). Senha: veja abaixo |
| Auditoria | `audit.log` |

| Preferências da tela | tema, menu recolhido, largura da lateral, preferências do Workspace e do “executar script” |

**Não entra:** últimas pastas usadas nos seletores (são caminhos desta máquina), o adiamento do aviso de expediente, as cópias `.bak`
internas, a pasta de publicação de atualizações (escolha de novo na máquina nova) e a chave de publicação.

## Senhas das conexões
- No computador, as senhas ficam protegidas pela **DPAPI do Windows** — só abrem neste usuário, nesta máquina. Esse valor protegido **nunca** vai para o backup.
- **Com** “Incluir as senhas das conexões” (exige senha no backup): as senhas são abertas só em memória, vão **dentro do pacote cifrado** e,
  na importação, são protegidas de novo com a DPAPI da máquina nova. Nunca são gravadas em texto puro no disco.
- **Sem** a opção: depois de importar, o aplicativo lista as conexões que precisam da senha de novo (Configurações → Conexões).

## Segurança do arquivo
- O backup contém **todos** os seus dados (clientes, contatos, e-mails, horas). Trate-o como confidencial.
- Protegido por senha: o pacote inteiro é cifrado com **AES-256-GCM**, chave derivada da senha com **scrypt** (sal aleatório). Senha errada
  ou arquivo alterado: recusado com “Senha incorreta ou arquivo de backup corrompido”.
- Sem senha: é um ZIP comum (dá para abrir no Windows) — use só em local seguro.
- Integridade: o `manifest.json` interno traz versão do formato, data, contagens e o **SHA-256 de cada arquivo**. Qualquer divergência,
  arquivo faltando/sobrando, caminho estranho ou versão de formato mais nova → nada é importado e a mensagem diz o motivo.
- Backups automáticos (`antes-importacao-*`) ficam só neste computador; apague os antigos quando não precisar mais.

## Formato (para manutenção)
```
.gpbackup sem senha = ZIP:  manifest.json · data/projects.json · data/<pastas da aplicação> · documentos/<id>/<arquivo>
.gpbackup com senha = "GPBACKUP-ENC1\n" + tamanho do cabeçalho + cabeçalho JSON (scrypt N/r/p/sal, iv) + AES-256-GCM(ZIP acima) + tag
                       (o cabeçalho é autenticado junto: AAD)
manifest.json = { format: "GerenciadorProjetosBackup", version: 1 (completo) | 2 (parcial), parts: ["config","projects","hours"],
                  appVersion, createdAt, encrypted, includesCredentials, sections: {projects, cycles, …}, documents: [...],
                  files: [{ path, size, sha256 }] }
```
O manifesto também traz `appVersion` (versão do aplicativo que gerou) e `schemaVersion` (esquema dos dados). Formato mais novo que o app (hoje: 3+) ou
dados de esquema mais novo que o aplicativo: recusado com mensagem clara (“atualize o aplicativo”). Backup de esquema **anterior**: importado
e migrado na hora (src/migrations.js), com a cópia `projects.json.antes-esquema-<n>.bak`. Tela: “Último backup” mostra data, arquivo e versão.
