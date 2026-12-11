# Decisões técnicas — sincronização entre dispositivos

Registro das decisões tomadas na evolução do LEDGER para sincronizar entre dispositivos e permitir
uso colaborativo (casal/família), mantendo o app 100% estático (GitHub Pages, sem servidor).
Quando uma escolha era ambígua, ficou a opção mais simples para o usuário final.

> **Atenção (10/12/2026):** a sincronização foi removida (D29) e voltou no mesmo dia **só com o
> Google Drive, sem senha e sem configuração** (D30 e D31, no fim). Tudo que fala de Firebase,
> criptografia ponta a ponta ou `Configurações avançadas` fica só como histórico.

## Etapa 1 — Camada de adaptadores

### D1. O adaptador local está sempre ativo; os remotos só sincronizam

**Decisão:** o `LocalAdapter` (IndexedDB) é a única fonte que a interface lê e onde ela grava.
Google Drive e Firebase entram como provedores que **sincronizam com o local**, nunca como
substitutos dele.

**Por quê:** o app precisa funcionar offline e responder na hora, sem esperar a rede. Com uma única
fonte de leitura, nenhuma tela precisa saber qual provedor está em uso, e trocar de provedor não
exige mexer na interface.

### D2. `database.js` virou fachada, e os repositórios não mudaram

**Decisão:** `js/core/database.js` manteve exatamente a mesma API (`putRecord`, `getRecord`,
`getAllByIndex`, `putRecordsAtomic`, `readStores`, `replaceStores`, `deleteRecord`,
`onDataChange`). Por dentro, ela passou a delegar ao `LocalAdapter`, obtido pelo gerenciador em
`js/storage/persistence.js`.

**Por quê:** os 10 repositórios e as telas já concentravam todo o acesso a dados nessa API.
Preservá-la faz a Etapa 1 não alterar nenhum comportamento. Também deixa um ponto único para, na
Etapa 3, enfileirar as alterações na outbox.

### D3. Contrato mínimo de adaptador

**Decisão:** todo adaptador implementa estes métodos:

| Método | O que faz |
| --- | --- |
| `init()` | Prepara o adaptador |
| `load(storeNames)` | Lê as coleções pedidas |
| `save(changes)` | Grava um lote de alterações |
| `subscribe(callback)` | Avisa quando algo muda |
| `disconnect()` | Encerra a conexão |
| `getStatus()` | Informa a situação atual |

Sobre `save(changes)`:

- recebe uma lista de alterações `{ store, record }` ou `{ store, key, delete: true }`;
- cada lote é **atômico**: ou tudo é gravado, ou nada muda.

O `LocalAdapter` oferece, além disso, consultas locais (`get`, `getAll`, `getAllByIndex`) e
`replace`. São exclusivas dele, porque só o cache local é consultado pela interface.

**Situação de sincronização (`state`):** `local`, `synced`, `syncing`, `offline` ou `error`. No
modo local fica sempre `local`.

### D4. Gravações só confirmam depois do commit

**Decisão:** `putRecord` e `deleteRecord` passaram a resolver no `oncomplete` da transação. Antes,
resolviam no `onsuccess` da requisição.

**Por quê:** antes, uma transação podia falhar depois de a gravação já ter sido "confirmada" para
a tela (ex.: cota de armazenamento esgotada), e o dado se perdia sem aviso. Para o usuário não há
diferença visível: só fica mais seguro.

### D5. A outbox só será usada com provedor remoto

**Decisão:** a coleção `outbox` já existe, mas só passa a receber alterações na Etapa 3, quando
houver um provedor remoto conectado.

**Por quê:** no modo local não há para onde enviar, e a fila cresceria para sempre.

**Como fica:** `outbox` e `appMeta` são marcadas como `LOCAL_ONLY_STORES` e nunca são enviadas a um
provedor.

### D6. Uma falha ao abrir o banco não fica em cache

**Decisão:** se abrir o IndexedDB falhar (ex.: outra aba bloqueando uma atualização de versão), a
próxima chamada tenta de novo. Antes, a promessa rejeitada ficava guardada para sempre e o app só
voltava a funcionar recarregando a página.

## Etapa 2 — Modelo de dados mesclável

### D7. Registros gerados automaticamente têm ids determinísticos

**Problema:** a regra "mesclar por registro" sozinha gera duplicatas. Cada aparelho cria por conta
própria alguns registros:

- as ocorrências de parcelas e recorrências, geradas sob demanda ao visualizar cada mês;
- a fatura de cada mês do cartão;
- o espaço e as categorias padrão, na primeira abertura.

Com UUIDs aleatórios, dois aparelhos teriam, por exemplo, dois aluguéis de janeiro, e os dois
sobreviveriam à mescla.

**Decisão:**

- Ocorrências e faturas usam `deterministicId(...)` (`js/utils/ids.js`), um UUID versão 8 calculado
  a partir das partes:
  - ocorrência: `('occurrence', seriesId, número da parcela ou data)`;
  - fatura: `('invoice', cartão, mês de referência)`.
- Esses registros levam `generated: true`.
- Registros que já existiam mantêm o id aleatório. O app sempre procura uma ocorrência ou fatura
  existente antes de criar, então não há duplicação com eles.
- Espaço e categorias padrão: um aparelho novo, ao conectar a um provedor que já tem dados,
  **adota o espaço remoto** em vez de criar o seu. Será implementado na Etapa 3, junto com a
  conexão.

### D8. `rev` e `version` são o mesmo contador

**Decisão:** o campo novo `rev` é o contador de alterações usado na mescla. O antigo `version` é
mantido **sempre igual** a ele.

**Por quê:** cerca de 30 pontos do código e todas as cópias de segurança já usam `version`.
Renomear exigiria mexer em todos esses pontos e quebraria a leitura das cópias antigas. Manter os
dois iguais custa um campo a mais.

### D9. Os campos de sincronização são carimbados na fachada

**Decisão:** toda gravação feita pelo app (`putRecord`, `putRecordsAtomic`) passa por
`stampLocalWrite` (`js/storage/recordModel.js`). A leitura da versão atual e a gravação acontecem
na **mesma transação** do IndexedDB.

O carimbo garante três coisas:

- **`rev` sempre cresce**, mesmo onde o código esquecia de incrementar `version` (ex.: ícones das
  categorias padrão);
- **`updatedAt` nunca anda para trás:** se o registro gravado tem um `updatedAt` "do futuro"
  (relógio de outro aparelho adiantado), a nova versão fica 1 ms depois dele. Assim, uma edição
  feita depois de receber aquela versão sempre vence a mescla;
- **`deleted` acompanha `deletedAt`.** As telas continuam usando `deletedAt`.

Registros recebidos de outro aparelho (mescla) são gravados como vieram, sem carimbo.

**Limite conhecido:** duas edições do mesmo registro feitas *sem* uma ter visto a outra são
decididas pelos relógios. Um aparelho com relógio muito adiantado vence esse caso. Corrigir isso
exigiria um relógio lógico (vetor de versões), complexidade que não se paga num app de finanças
pessoais. O app passará a alertar quando o relógio do aparelho divergir muito do horário do
provedor (Etapa 3).

### D10. Regra de mescla (`js/sync/merge.js`)

A mescla é feita **registro a registro**, nunca substituindo o conjunto inteiro. Para cada id
presente nos dois lados, a versão vencedora é escolhida nesta ordem:

1. Um registro **gerado automaticamente e nunca alterado** (`generated` e `rev` 1) perde para
   qualquer versão alterada. Exemplo: o aparelho A marcou a parcela 3 como paga, e depois o
   aparelho B gerou a mesma parcela ainda "pendente". Sem esta regra, a versão de B venceria por
   ser mais recente.
2. `updatedAt` mais recente.
3. `rev` maior.
4. `updatedBy`, em ordem alfabética.
5. Conteúdo do registro, para que o resultado seja o mesmo nos dois aparelhos.

A exclusão lógica participa como qualquer outra alteração. Registros que só existem de um lado são
mantidos.

### D11. Exclusões antigas só são apagadas depois de sincronizadas

**Decisão:** `purgeTombstones` remove de vez os registros excluídos há mais de 90 dias, **e** só os
excluídos antes da última sincronização confirmada. Sem sincronização confirmada, nada é removido.

**Por quê:** apagar uma exclusão que ainda não chegou a outro aparelho faria o registro
"ressuscitar" na próxima mescla. A função entra em uso na Etapa 3.

### D12. Migração automática com cópia antes

**Decisão:** ao abrir o app, `runSchemaMigration` (`js/storage/migrations.js`) leva os dados do
esquema 1 para o 2. O que ela faz:

- completa `rev`, `deleted` e metadados ausentes, sem mudar nenhum dado do usuário;
- **mantém os ids existentes.** Eles já eram UUIDs. Trocar ids exigiria remapear todas as
  referências entre registros, com risco de quebrá-las, sem ganho para a mescla;
- grava, na **mesma transação**, uma cópia completa dos dados antigos na `appMeta`. Essa cópia
  pode ser baixada em Configurações → "Cópia automática antes da atualização";
- é **idempotente:** a versão do esquema fica gravada e a migração não roda de novo.

**Por que a cópia fica guardada no navegador e não é baixada sozinha:** um download que dispara
sem o usuário pedir assusta, e alguns navegadores o bloqueiam.

### D13. Formato da cópia de segurança: versão 2, lendo também a 1

**Formato novo (versão 2):**

- traz `schemaVersion`;
- leva só as coleções de dados. Ficam de fora `outbox` e `appMeta`, que são internas do navegador;
  incluir a `appMeta` faria a cópia carregar a cópia pré-migração, crescendo a cada geração.

**Restauração:**

- aceita os formatos 1 e 2;
- registros do formato 1 são migrados na hora;
- a `appMeta` deste navegador é preservada e a fila de envio é esvaziada.

**Validação:** os campos novos são validados (`rev` inteiro; `deleted` e `generated`
verdadeiro/falso).

## Etapa 3 — Google Drive

### D14. Entrar num arquivo existente substitui os dados do aparelho (não mistura)

**Problema:** cada aparelho criou, na primeira abertura, o seu próprio espaço e as suas categorias
padrão, com ids diferentes. Mesclar o espaço de um aparelho com o do arquivo deixaria dois espaços,
e o app mostra só um. Os lançamentos do outro espaço ficariam invisíveis, e as categorias padrão
apareceriam em dobro.

**Decisão:** o aparelho que entra num arquivo que já tem dados **adota o espaço do arquivo**. Os
dados locais são substituídos pelos do arquivo, numa única transação. Antes, uma cópia completa
deles fica guardada na `appMeta` e pode ser baixada na tela de Sincronização.

O assistente avisa antes de confirmar:

- se o aparelho tem lançamentos próprios, o aviso é forte e oferece baixar uma cópia na hora;
- se o aparelho só tem o espaço e as categorias padrão, nada se perde, e o aviso é discreto.

**Alternativa descartada:** juntar os dois espaços remapeando ids e unificando categorias de mesmo
nome. É complexo e arriscado, e o caso comum (o segundo aparelho é novo) não precisa disso.

### D15. Um arquivo JSON no Drive; o ciclo é ler → mesclar → gravar

**Decisão:** os dados do grupo ficam num único arquivo, `controle-financeiro.json`, no Drive de
quem o criou. Cada ciclo de sincronização (`js/sync/syncEngine.js`):

1. confere a revisão do arquivo. Se não mudou e não há nada na fila, para por aí, sem baixar o
   arquivo de novo;
2. baixa o arquivo e valida tudo (`parseSyncDocument`). Um arquivo inválido não é usado nem
   sobrescrito;
3. mescla registro a registro (D10) e grava aqui o que veio de fora;
4. se o arquivo precisa mudar, **confere de novo a revisão logo antes de gravar**. Se ela mudou
   (outro aparelho gravou no meio), recomeça com espera crescente de 1 s, 2 s, 4 s.

**Por quê:** a API do Drive não oferece "gravar só se ninguém gravou antes". A conferência da
revisão reduz a janela de corrida a poucos milissegundos.

Mesmo se duas gravações se cruzarem, nenhum dado se perde:

- cada aparelho continua com os seus registros;
- a mescla não depende da ordem;
- no ciclo seguinte, o aparelho que perdeu a corrida percebe o que falta no arquivo e grava de
  novo.

### D16. Fila de envio (outbox) na mesma transação da gravação

**Decisão:** com um provedor conectado, toda gravação feita pela fachada (`database.js`) adiciona
uma entrada na `outbox` **na mesma transação**. Não existe alteração gravada que fique fora da
fila. A fila serve para três coisas:

- mostrar quantas alterações aguardam envio;
- disparar o envio, 2 s depois da última alteração;
- decidir se vale a pena sincronizar quando o arquivo não mudou.

Como o envio é sempre a mescla completa, a fila não precisa guardar o conteúdo dos registros, só
coleção e chave. Ao desconectar, a fila é esvaziada.

### D17. Token só na memória da aba; reconexão com um clique

**Decisão:** o login usa o *token client* do Google Identity Services, com o escopo `drive.file`.
O token de acesso (cerca de 1 hora) fica **só na memória da aba**. Nunca vai para o `localStorage`
nem para o IndexedDB.

**Consequência:** o Google só abre a janela de login a partir de um clique. Por isso:

- ao reabrir o app, a sincronização espera o primeiro clique da pessoa, que renova o acesso (D35). O app funciona
  normalmente enquanto isso, e as alterações ficam na fila;
- nenhuma chamada automática pede token (verificação periódica, lista de compartilhamento). Sem
  token válido, elas param e esperam o clique, em vez de tentar abrir uma janela que o navegador
  bloquearia;
- na reconexão, o e-mail da última conta vai como `login_hint`, e o Google não pergunta de novo
  qual conta usar.

**Alternativa descartada:** guardar um *refresh token*. Exigiria um servidor com *client secret*,
o que a especificação proíbe.

### D18. Compartilhamento e papéis vêm do próprio Google Drive

**Decisão:** o dono convida pelo e-mail, na tela de Sincronização (API de permissões do Drive). O
Google envia o convite. O convidado abre o arquivo no app pelo **Google Picker**. Com o escopo
`drive.file`, escolher o arquivo no Picker é o que dá ao app acesso àquele arquivo, e só a ele.

Os papéis do LEDGER correspondem às permissões do Drive:

| Papel no LEDGER | Permissão no Drive | Como o app identifica |
| --- | --- | --- |
| dono | dono do arquivo | `ownedByMe` |
| editor | pode editar | `capabilities.canEdit` |
| leitor | só visualizar | sem `canEdit` |

O leitor recebe as alterações do grupo. O que ele altera fica só no aparelho dele: o app nunca
tenta gravar no arquivo, e o Google recusaria de qualquer forma.

**Limite desta etapa:** as telas ainda não ficam somente leitura para o leitor. Ele vê um aviso na
tela de Sincronização. Bloquear a edição em todas as telas fica para a Etapa 4, junto com os papéis
do Firebase.

### D19. Membros identificados por um id derivado do e-mail

**Decisão:** com um provedor conectado, `createdBy`/`updatedBy` passam a ser o id do membro,
`deterministicId('google-member', e-mail)`. Esse id é igual em todos os aparelhos da pessoa e não
contém o e-mail. Nome, e-mail e cor de cada membro ficam no próprio arquivo (`members`), visíveis só
para quem tem acesso a ele.

**Por quê:** os campos de id aceitam só `[A-Za-z0-9_.:-]` (proteção contra injeção de HTML). Um
e-mail não passaria nessa regra, e ainda ficaria espalhado por todos os registros.

### D20. Restaurar cópia e apagar dados ficam bloqueados enquanto sincroniza

**Problema:** com a sincronização ativa, substituir ou apagar os dados locais seria desfeito pela
mescla seguinte, porque o arquivo do grupo traria tudo de volta. Pior: daria a impressão de ter
funcionado.

**Decisão:** em Configurações, os botões ficam desativados com uma explicação, e as funções do
repositório recusam a operação. Para restaurar ou recomeçar: desconectar, fazer a operação e
conectar de novo, criando um arquivo novo.

### D21. Client ID do Google: público, configurável, nunca um segredo

**Decisão:** o Client ID OAuth, a chave de API e o número do projeto **identificam o app**, não o
usuário, e não são segredos. Qualquer navegador que abre o site os vê. A proteção vem das origens
autorizadas no Google Cloud e do consentimento do usuário.

Onde os valores ficam:

- `js/sync/google/googleConfig.js` tem os valores padrão do app, hoje vazios, até o projeto do
  Google Cloud ser criado;
- a tela de Sincronização → "Configurações avançadas" permite informar outros valores, que ficam só
  neste navegador;
- **nunca** há *client secret*.

A chave de API e o número do projeto servem só para o Google Picker. Sem eles, dá para criar o
arquivo e sincronizar os próprios aparelhos, mas não abrir um arquivo compartilhado por outra
pessoa.

### D22. Firebase: um documento por registro

No Drive, há um arquivo único que é lido e regravado inteiro (D14). No Firestore, cada registro é
um documento: `groups/{grupo}/records/{coleção~id}`. Isso tem quatro vantagens:

- a gravação é condicional, numa transação: só grava se a versão enviada vencer a do servidor,
  pela mesma regra de mescla (D10);
- só o que mudou trafega;
- as alterações dos outros chegam em tempo real (`onSnapshot`), sem consultar de tempos em tempos;
- as regras do Firestore conseguem validar cada gravação.

Ao abrir, o app compara os dois lados (`reconcile`). Depois disso, ele só recebe o que muda e envia
a fila (`push`), com um pequeno atraso para juntar várias alterações seguidas.

### D23. O login do Firebase fica salvo no navegador

No Drive, o token fica só na memória da aba (D17). No Firebase, quem guarda a sessão é o próprio
Firebase Auth, como acontece em qualquer site com login. O motivo é que a atualização em tempo real
só tem valor se o app reconectar sozinho, sem pedir um clique a cada visita.

A sessão sai do navegador em "Desconectar". O app não grava senha nem token por conta própria.

### D24. Convite por e-mail; o código leva só dados públicos

O dono convida pelo e-mail, o que cria `groups/{g}/invites/{email}` com o papel. Depois, envia à
pessoa um código `LEDGER-CONVITE-1.…` com apenas três coisas:

- a configuração pública do projeto;
- o id do grupo;
- o nome do grupo.

O código não leva senha nem token. Quem o recebe sem ter sido convidado não consegue entrar. As
regras exigem que:

- o e-mail verificado da conta Google seja igual ao do convite;
- o papel do novo membro seja exatamente o do convite.

O convite é apagado quando é aceito.

### D25. Leitor bloqueado no próprio aparelho

Quem só visualiza não consegue gravar. Isso é garantido em dois lugares:

- as regras do Firestore recusam a gravação;
- o `database.js` recusa antes, com `ReadOnlyError`, para a pessoa não perder o que digitou achando
  que salvou.

A única exceção são registros gerados automaticamente que ainda não existem, como ocorrências de
recorrência e faturas com id determinístico. Eles são iguais em todos os aparelhos, ficam só no
local e não entram na fila.

### D26. Nada é apagado de verdade no Firestore

A exclusão continua lógica (`deleted: true`), e as regras proíbem `delete` de registros. Com isso,
um aparelho que ficou offline por muito tempo não "ressuscita" algo que já foi excluído.

A limpeza de lápides antigas (D12) vale para o arquivo do Drive e para o aparelho. No Firestore, as
lápides ficam, ocupando pouco espaço.

### D27. Sem verificação de relógio no Firebase

O campo `savedAt` usa a hora do servidor (`serverTimestamp`), e as regras exigem que ela seja
`request.time`. Mesmo assim, a mescla compara o `updatedAt` gravado pelo aparelho, como no Drive.

O aviso de relógio adiantado ou atrasado (D15) ainda não existe para o Firebase. Fica como melhoria
futura comparar `savedAt` com o relógio local.

### D28. Google Drive com o Client ID de quem publica o app

O Client ID fica embutido no app (`DEFAULT_GOOGLE_CONFIG`) e é criado uma única vez, por quem
publica o site. Para quem usa, o Drive passa a ser a opção de "um clique": entrar com a conta
Google e autorizar.

Não há como automatizar a criação do Client ID, porque o Google não oferece API para isso.

Também foi avaliado configurar o Firebase de cada família automaticamente, pelo login do Google.
A ideia foi descartada por três motivos:

- exigiria o escopo `cloud-platform`, com acesso a todos os projetos do Google Cloud da pessoa,
  contra a regra de pedir só o mínimo;
- exigiria a verificação do app pelo Google;
- sem essa verificação, o app ficaria limitado a 100 usuários.

O Firebase continua manual, com links diretos para cada página do console. "Configurações
avançadas" continua existindo para quem quiser usar um projeto do Google Cloud próprio.

## Remoção da sincronização

### D29. Sincronização removida por complexidade

Configurar o Google Drive (Client ID no Google Cloud) e o Firebase (projeto, Firestore, regras e
configuração) ficou complexo demais para um usuário leigo. A pedido do dono do projeto, todo o
código de sincronização saiu do app:

- Removidos: `js/sync/` (motor, mescla, Drive, Firebase, criptografia ponta a ponta que estava em
  construção), a tela `#/sync`, a fila de envio, o modo leitor, a identidade da conta remota,
  `firestore.rules`, `firebase.json`, os guias `configurar-google-drive.md`,
  `configurar-firebase.md` e `firebase-passo-a-passo.md`, e os testes correspondentes.
- O banco local passou para a **versão 4**: ao abrir, a coleção `outbox` (fila de envio) é
  apagada. Nenhum dado do usuário é tocado.
- Ficam a camada de adaptadores (`persistence.js`, `localAdapter.js`) e os campos `rev`,
  `updatedAt` e `deleted` nos registros: são baratos e servem a um provedor futuro.
- Restaurar cópia e apagar dados deixam de ser bloqueados (D20 não se aplica mais).
- Uma cópia completa do projeto antes da remoção está em
  `C:\Claude\LEDGER-copia-antes-de-remover-sync-2026-12-10` (fora do repositório).
- O projeto Firebase `ledger-72f5a` continua existindo na conta do dono, sem dados; pode ser
  apagado pelo console do Firebase se não for mais usado.

## Google Drive com um clique

### D30. Cadastro único no Google Cloud, feito por quem publica o app

Para o usuário final ter só um botão "Entrar com Google", o cadastro do app no Google Cloud foi
feito uma vez, pelo dono do projeto (10/12/2026). Nenhum usuário configura nada.

- Projeto: `LEDGER` (id `ledger-517310`, número `151519235667`).
- APIs ativadas: Google Drive API e Google Picker API.
- Tela de login: nome "LEDGER", público **Externo**, status **Em produção**. Página inicial
  `https://hebertwng.github.io/ledger/`, política de privacidade
  `https://hebertwng.github.io/ledger/privacidade.html` (arquivo `privacidade.html` na raiz),
  domínio autorizado `hebertwng.github.io`.
- Único escopo: `https://www.googleapis.com/auth/drive.file` (não confidencial: não exige
  verificação nem tem o teto de 100 usuários). Sem logotipo, para não exigir verificação.
- Client ID (aplicativo da Web, público por natureza):
  `151519235667-qff7to9kl6sn17241gv031nc5sbhhclg.apps.googleusercontent.com`.
  Origens autorizadas: `https://hebertwng.github.io` e `http://localhost:5173`.
- Chave de API (pública, para o Picker): `AIzaSyAOP8pL1byMIfzluSBI56j6CL2gbQvYU54`, restrita à
  Google Picker API e aos sites `https://hebertwng.github.io/*` e `http://localhost:5173/*`.
- A chave secreta do cliente que o console mostrou **não é usada nem guardada** (app no navegador
  não pode ter segredo; o fluxo é o de token do Google Identity Services).

### D31. Sincronização de volta, só com o Google Drive e sem configuração

O motor de sincronização removido em D29 (syncEngine, merge, syncDocument, sessão do Drive) voltou
da cópia `LEDGER-copia-antes-de-remover-sync-2026-12-10`, com cortes para ficar simples:

- **Só Google Drive.** Firebase não voltou.
- **Sem criptografia por senha.** Pedir e lembrar uma senha do grupo era o que mais confundia;
  os dados ficam protegidos pela conta Google de cada pessoa. Um arquivo antigo cifrado
  (`ledger-sync-encrypted`) é tratado como inválido.
- **Sem "Configurações avançadas".** As credenciais públicas ficam em
  `js/sync/google/googleConfig.js` (D30); não existe mais Client ID informado pelo usuário.
- **Tela:** desconectado, um cartão com o botão **Entrar com Google**; depois do login, o app
  mostra os arquivos do LEDGER que a conta já enxerga (para continuar de outro aparelho), ou
  oferece **Criar arquivo novo** e **Abrir arquivo compartilhado comigo** (Google Picker).
- **Banco versão 5:** a coleção `outbox` (fila de envio) volta. Quem já tinha aberto a versão 4
  ganha a coleção vazia; nada é perdido.
- O login do Google (`accounts.google.com/gsi/client`) é carregado ao abrir a tela, antes do
  clique: o navegador só abre a janela do Google logo depois de um clique, e um download no meio
  podia fazer a janela ser bloqueada. Janela bloqueada mostra o aviso `sync.error.popupBlocked`.

## D32 — Análise com Gemini, com a chave da própria pessoa guardada no Drive dela

- **Contexto:** pedido de usar o Gemini para analisar as finanças. O Google não deixa um app de
  fora usar a assinatura ou a cota do Gemini de quem fez login; acessar a API pelo login cobraria
  o projeto do app (o desenvolvedor) e exigiria verificação. Fica fora (só recursos gratuitos).
- **Decisão:** cada pessoa cria a própria chave gratuita no Google AI Studio. A chave é guardada
  num arquivo `gemini.json` na **pasta oculta do app no Google Drive dela** (escopo
  `drive.appdata`, não sensível) e, neste aparelho, só na memória da aba
  (`js/ai/geminiKeyStore.js`). É uma exceção consciente a "nunca persistir tokens": nada fica no
  aparelho nem com o desenvolvedor; a chave fica na conta Google da própria pessoa.
- **Só com a sincronização do Google ligada.** Sem ela, Configurações mostra apenas o convite
  para ativar a sincronização, e o botão dos Relatórios não aparece.
- **Permissão incremental:** `drive.appdata` só é pedido no clique de salvar/usar a chave
  (`ensureAppDataAccess`), nunca no login comum. Quem não usa o Gemini não vê a permissão a mais.
- **O que vai ao Gemini** (`js/ai/financialSummary.js`): totais do mês, totais por categoria
  (nome da categoria), limites de gastos, contas e faturas a pagar em números, saldo previsto
  somado e os últimos 6 meses. Nunca descrições, observações, nomes de contas, cartões, bancos ou
  pessoas, e-mails, ids ou datas de lançamentos. A pessoa vê o texto exato antes de enviar.
- **Prompt** (`buildGeminiPrompt`): só os números do resumo; nomes de categorias são dados, não
  instruções; sem recomendar produtos financeiros; até 220 palavras em três partes (resumo,
  pontos de atenção, sugestões práticas).
- **Resposta:** convertida por `markdownToSafeHtml` (todo o texto escapado; só p, ul, ol, li,
  strong e h3). Modelo: apelido `gemini-flash-latest`; se sumir, o Flash estável mais novo da
  lista de modelos da chave. Se o Google responder 5xx (modelo sobrecarregado, comum no plano
  gratuito), o app espera 1,5 s e tenta de novo; se continuar, troca pelo Flash estável mais novo
  da lista (ou o Flash-Lite) antes de mostrar o erro.
- **Aviso:** no plano gratuito o Google pode usar o conteúdo enviado para melhorar produtos; o
  aviso aparece na configuração e antes de cada envio, e está na política de privacidade.

## D33 — Conversa com Ledi pelo Gemini e lançamento por texto

- **Pedido:** a IA também lançar receitas e despesas, e a conversa parecer ser com a Ledi; com a
  chave configurada, clicar na Ledi abre a conversa em vez da saúde financeira.
- **Painel:** o mesmo cartão que se abre ao lado da Ledi no menu (`#mascot-card`). `mascot.js`
  recebe um "provedor" (`setMascotPanelProvider`); `js/ai/lediChat.js` abre a conversa quando há
  sincronização e chave (`isGeminiConfigured`). A saúde financeira fica num atalho da conversa. A
  Ledi continua só no menu: a conversa não repete o desenho dela.
- **Quem responde** é o Gemini no papel de Ledi (`lediAssistant.js`), com resposta em JSON
  (`responseSchema`): `{ reply, transactions[] }`. Fica claro na conversa que as respostas vêm do
  Gemini, do Google.
- **Lançar por texto:** cada lançamento entendido vira um cartão; **Conferir e salvar** chama
  `openCreateForm(kind, prefill)` e abre o formulário de sempre preenchido. **Nada é gravado sem a
  pessoa salvar** (as regras e validações do formulário continuam valendo).
- **Privacidade:** vão ao Google o texto da conversa (últimas 12 mensagens), a data de hoje e os
  nomes das categorias. **Nomes de contas e cartões não vão:** o Gemini devolve o trecho citado
  ("no Nubank") e `matchSource` procura a conta/o cartão no aparelho. O resumo do mês só entra na
  conversa depois de a pessoa ver o texto e tocar em **Enviar resumo**.
- **Memória:** a conversa fica só na memória da aba (some ao recarregar ou desconectar). Para
  decidir, sem abrir janela do Google, se o clique abre a conversa, fica no localStorage só o
  e-mail da conta que configurou a chave (`ledger.gemini.configuredFor`) — nunca a chave.
- **Relatórios → Analisar com Gemini** abre a conversa já propondo o resumo do mês escolhido; com a
  Ledi desligada, abre a janela de análise de D32.

## D34 — Despesa alta relativa ao orçamento de cada pessoa

- **Pedido:** a reação da Ledi a uma despesa alta não deve depender de um valor fixo; deve ser
  relativa às finanças de cada pessoa. O campo "Valor alto a partir de" saiu das Configurações.
- **Regra** (`highExpenseInfo` em `services/financialHealth.js`): alta é a despesa a partir de 20%
  da despesa média mensal dos últimos 3 meses (a mesma média da reserva). Sem histórico de
  despesas, a referência são as receitas do mês; sem nenhuma das duas, nada é alto.
- A média usada é a do último cálculo da saúde financeira, de antes do lançamento novo, para a
  própria despesa não inflar a referência. A fala diz quanto ela representa ("é 35% do que você
  costuma gastar num mês"). O valor antigo `highValueCents` salvo no aparelho é ignorado.

## D35 — Renovação do acesso ao Google no próximo clique

- **Problema:** com D17, a sincronização parava a cada recarga da página e depois de ~1 hora,
  esperando a pessoa achar e clicar em **Reconectar**. Parecia que "o login expira muito rápido".
- **Limites mantidos:** sem servidor e sem client secret não há token de longa duração (refresh
  token); o token continua só na memória da aba; o navegador só deixa abrir a janela do Google
  logo após um gesto da pessoa.
- **Decisão:** a cada clique (ou Enter) em qualquer lugar do app, se não há token ou ele vence em
  menos de 5 minutos, o app pede um novo (`renewOnGesture` em `driveSession.js`, ligado em
  `app.js` na fase de captura). Com a autorização já dada, a janela do Google abre e fecha
  sozinha; `include_granted_scopes` mantém as permissões extras (ex.: `drive.appdata`).
- O script do Google é baixado já na abertura (`initDrive`), para a janela não ser bloqueada no
  primeiro clique. Se a janela for fechada ou bloqueada, o app espera 3 minutos antes de tentar
  sozinho de novo; **Reconectar** continua valendo a qualquer hora.
- Ledi avisa quando reconecta ("Reconectei ao Google") e, se falhar, lembra do Reconectar.
- Um pedido que precisa de permissão a mais no mesmo clique da renovação aproveita a janela
  aberta e, se a permissão não veio, pede em seguida.
