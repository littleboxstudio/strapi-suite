# Módulo CTT Expresso — Documento de Desenho

Estado: para aprovação (2026-12-17). Substitui o esqueleto `NOT_IMPLEMENTED` do CTT Expresso
(design principal 7, `2026-11-11-ecommerce-design.md`). Complementa 4.16 (mercados e escalões de
peso), `2026-11-29-shipping-zones-design.md` (zonas) e `2026-11-14-dpd-portugal-design.md` (mercado
`PT-ISL`, pontos de recolha no checkout).

Marcas: **[Decisão]** foi pedido pelo utilizador; **[CTT]** foi confirmado pelo suporte técnico da
CTT por e-mail (dez. 2026); **[Escolha técnica]** é decisão minha, que o utilizador pode rever;
**[Construtor]** fica ao critério de quem implementa.

Fontes: documentação entregue pela CTT (SGEE v1.8, EventosWS v2.0, RecolhasWS v1.4, ReferenciasWS
v1.0, Track & Trace, `Eventos_CTT.xlsx`, Horas de Corte), os XML de exemplo da CTT, os WSDL/XSD do
sandbox e uma consulta real (só leitura) ao `ReferenciasWS` do sandbox.

## 1. Intenção

A loja envia pela CTT Expresso, em Portugal e para o estrangeiro. O módulo cria os envios e as
guias a partir do admin, faz o fecho diário de expedição (entrega em loja CTT ou pedido de
recolha), segue os envios com os eventos da CTT e oferece ao site a entrega em Pontos CTT.

### Objetivos
- Módulo **CTT Expresso** em Settings → Shipping, isolado, ativado e desativado como os outros
  transportadores **[Decisão]**. Tudo o que é configurável (credenciais, endpoints, remetente,
  serviços, códigos de produto) está no backoffice; nada sensível no código **[Decisão]**.
- Seis serviços, cada um com ativo/inativo, nome por idioma, IVA e **tabela manual de preços por
  mercado e zona** **[Decisão]**:

  | Serviço (id) | Produto CTT (por omissão) | Entrega |
  |---|---|---|
  | `EM_2_DIAS` | `EMSF057.01` | morada |
  | `PARA_AMANHA` | `EMSF056.01` | morada |
  | `EM_2_DIAS_PONTO` | `EMSF057.01` | Ponto CTT |
  | `PARA_AMANHA_PONTO` | `EMSF056.01` | Ponto CTT |
  | `EMS_ECONOMY` | `ENCF008.02` | morada, estrangeiro |
  | `EMS_INTERNACIONAL` | `EMSF001.02` | morada, estrangeiro |

  Os serviços Ponto CTT são métodos separados no checkout, com tabela própria **[Decisão]**.
- Documento de envio: **Guia de Transporte A4 em PDF** **[Decisão]**. A CTT devolve-a em todos os
  produtos; a etiqueta ZPL não se usa (fica possível no futuro, ver 6.3).
- **Fecho de expedição sempre manual** **[Decisão]**, por entrega em loja CTT ou por pedido de
  recolha, a partir de uma página do módulo (secção 7).
- Seguimento automático de hora a hora, com estados de entrega normalizados e um **e-mail genérico
  de mudança de estado**, igual para todos os estados e transportadores **[Decisão]**.
- Pontos CTT no checkout, a partir de uma cópia diária da lista de pontos **[CTT]**.
- Envios extracomunitários com dados aduaneiros **obrigatórios por produto** **[Decisão]**.

### Não-objetivos
- Cotação pela CTT: não existe API de preços; os preços são as tabelas manuais.
- Pagamento à cobrança, seguro, sábado, janela horária e outros serviços especiais.
- Anular envios ou reimprimir guias na CTT: só pelo Portal CTT Expresso **[CTT]**.
- Etiqueta ZPL e impressora térmica.

### Anti-objetivos
- Acoplar a encomenda ou o envio ao CTT: **nenhum estado, campo ou ecrã da encomenda fala de
  fecho, recolha ou certificado** **[Decisão]**. Tudo isso vive em tabelas e páginas do módulo.
- Mudar o comportamento do DPD Portugal, do Manual shipping ou do Store pickup.
- Mostrar ou registar credenciais ou dados de clientes em logs.

## 2. A API da CTT (resumo)

- SOAP 1.1 (WCF, `BasicHttpBinding`), `text/xml; charset=utf-8`, cabeçalho `SOAPAction`
  `http://tempuri.org/<Interface>/<Operação>`. Sandbox:
  `https://cttexpressows.qa.ctt.pt/CTTEWSPoolHTTPS/` + `CTTShipmentProviderWS.svc`,
  `EventosWS.svc`, `RecolhasWS.svc`, `Referenciasws.svc`. Produção: a CTT envia URLs e credenciais
  **depois de validar os exemplos** (secção 12) **[CTT]**. O WSDL anuncia `http://`; usa-se sempre
  o URL configurado.
- Autenticação no corpo: `AuthenticationID` e `UserID` (GUID), `ClientId`, `ContractId`,
  `DistributionChannelId` = `99`; `RequestID` é um GUID novo por pedido. O Eventos e o Referencias
  usam só o `AuthenticationID` (campo `ID`).
- Erros no corpo (`Status=Failure` + `ErrorsList[{Code, Message}]`), não SOAP Fault.
- **Os elementos de cada tipo vão por ordem alfabética** (DataContractSerializer); fora de ordem
  são ignorados sem erro. Enums vão pelo nome (`Receiver`, `DeliveryPoint`, `Goods`…). Nunca se
  envia `?` nem campos de exemplo.
- Respostas grandes (guia em Base64 ~150 KB; o fecho devolve o certificado duas vezes; a lista de
  pontos tem ~4,5 MB e demora ~12 s).
  **Correção (sandbox CTT, 2026-12-18):** o fecho e a recolha devolvem **um certificado por produto**, cada um
  duas vezes (ex.: 8 `File`, todos `CA1`, 4 distintos).
- **[Escolha técnica]** XML à mão (montagem e leitura com um parser leve), sem a biblioteca `soap`:
  a ordem dos elementos tem de ser controlada e o plugin fica leve. **[Construtor]** escolhe o
  parser (`fast-xml-parser` ou equivalente) e confirma o limite de tamanho.

## 3. Configuração (Settings → Shipping → CTT Expresso)

### 3.1 Campos
| Campo | Tipo | Notas |
|---|---|---|
| URL base dos serviços | URL | obrigatório; por omissão o do sandbox |
| AuthenticationID | segredo | obrigatório, cifrado e mascarado (2.9/2.10) |
| UserID | segredo | obrigatório, cifrado e mascarado |
| Client ID | texto | obrigatório |
| Contract ID | texto | obrigatório |
| Canal de distribuição | número | por omissão `99` |
| Remetente: nome, contacto, morada, código postal, localidade, telefone, telemóvel, e-mail | texto | obrigatórios; vão em `SenderData` (`HasSenderInformation=true`) |
| Código AT | texto | opcional (`ATCode`, impresso na guia) |
| Tipos de Ponto CTT oferecidos | lista | Loja CTT (8), Posto CTT (9), Agente Payshop (3), Cacifo CTT24H (4); por omissão todos. A Phone House (2) está inativa **[CTT]** e não se oferece |
| Extracomunitário: tipo de exportação, natureza (UPU), em caso de não entrega | seleção | por omissão `Permanent`, `Goods`, `GiveBack` |

O campo `countries` do esqueleto desaparece: os mercados servidos são os das tabelas (3.2).

### 3.2 Serviços **[Decisão]**
- Cada serviço da tabela da secção 1: ativo, nome por idioma (por omissão "Em 2 Dias", "Para
  Amanhã", "Em 2 Dias – Ponto CTT", "Para Amanhã – Ponto CTT", "EMS Economy", "EMS Internacional"),
  IVA, **código de produto CTT** (editável, com o valor por omissão da tabela; a produção pode
  usar outros) e tabela de preços.
- Tabela igual à dos métodos manuais: por mercado e zona, escalões de peso, cêntimos, IVA
  incluído. Reutiliza o editor de escalões e de zonas. O utilizador escolhe os países e zonas de
  cada serviço **[Decisão]**.
- Os serviços Ponto CTT só aceitam o mercado Portugal (e `PT-ISL`): os pontos são só em Portugal.
- Desativar todos os serviços desativa o módulo; ativá-lo exige um serviço ativo e a configuração
  completa. A regra vive no servidor **[Escolha técnica, como no DPD]**.
- **[Escolha técnica]** Serviços e tabelas ficam na configuração do módulo (`config.services`).
  `shipping.ts` e `settings.ts` ganham um ramo próprio do CTT, paralelo ao do DPD (mercados
  servidos, tabelas, `MARKET_IN_USE`, envio de encomendas antigas). O DPD e o Store pickup ficam
  como estão.

### 3.3 Testar ligação
`ObterDadosPontosEntrega` com `CODIGOPOSTAL:1000` (só leitura, < 1 s). Valida o URL e o
`AuthenticationID`; o `UserID`, o cliente e o contrato só se validam no primeiro envio (a CTT não
tem operação de teste). O admin di-lo junto do botão.

## 4. Preços e disponibilidade
- `quote` a partir das tabelas, **sem chamar a CTT**: uma opção por serviço ativo com tabela para o
  mercado/zona da morada e escalão para o peso. Os serviços Ponto CTT levam
  `requiresPickupPoint: true`.
- Entra em `POST /cart/quote`, encomendas manuais, edição e recálculo de portes (todos usam
  `EcommerceShippingService.quote`).
- Desligar um serviço só o deixa de oferecer. Encomendas com esse serviço continuam a poder ser
  expedidas com as credenciais preenchidas (como no DPD, secção 7 desse desenho).

## 5. Pontos CTT

### 5.1 Cópia diária **[CTT]**
- A CTT recomenda obter a lista completa uma vez por dia, às 8:00, e filtrar do nosso lado
  (`ObterTodosPontosEntrega`). Um job do módulo faz isso às 8:00 (Europe/Lisbon), com registo no
  log de cron; o admin tem um botão "Atualizar pontos"; a primeira cópia é feita ao ativar um
  serviço Ponto CTT.
- Guarda-se numa tabela do módulo (`ctt-pickup-point`): PuP ID, tipo (1.º dígito do PuP ID),
  nome, rua e número, código postal, localidade, latitude, longitude, horário (2 turnos × 7 dias),
  férias. Uma cópia que falhe mantém a anterior; uma cópia com 0 pontos é tratada como falha.
- Os pontos do sandbox diferem dos de produção **[CTT]**: muda-se o URL base, a cópia seguinte
  substitui tudo.

### 5.2 Pesquisa
- `findNear(postalCode)`: pontos do mesmo CP4; se houver menos de 10, completa com os mais próximos
  por distância (haversine) ao centro dos pontos desse CP4 ou, sem nenhum, do CP4 mais próximo
  numericamente. Devolve até 10, só dos tipos configurados (3.1) e fora de férias.
  **[Escolha técnica]**; o filtro `CODIGOPOSTAL` da CTT só devolve o CP4 exato e deixa clientes
  sem resultados.

### 5.3 Endpoints e checkout (próprios do módulo) **[Decisão]**
- Cada módulo tem os seus pontos: o CTT **não reutiliza nem altera** o serviço `pickupPoints.ts` nem
  os endpoints do DPD. Tem serviço próprio (`EcommerceCttPickupPointService`) e endpoints próprios:
  `GET /storefront/shipping/ctt/pickup-points?postalCode=` (mesmo API token, sessão e limite dos
  outros endpoints do storefront) e `GET /admin/.../ctt/pickup-points?postalCode=`. Com o módulo ou
  os serviços Ponto CTT inativos respondem `PICKUP_NOT_AVAILABLE`.
- Resposta no mesmo formato normalizado do DPD (`{ id, name, address, postalCode, city, country,
  openingHours }`) mais `type`, para o frontend reutilizar a sua apresentação.
- Checkout e encomendas manuais: um caminho paralelo ao do DPD Pickup, escolhido pelo `providerId`
  da opção de portes. A morada de entrega passa a ser a do ponto e a de faturação continua a do
  cliente, como no DPD (spec DPD 5.2/5.3). A validação do ponto faz-se contra a cópia local, sem
  chamar a CTT. O caminho do DPD não muda.

## 6. Envios

### 6.1 Criação (`CreateShipment`)
- O botão Ship cria o envio com o produto do serviço guardado nos portes, número de volumes
  (`Quantity`, por omissão 1), peso real em **gramas** (inteiro, mínimo 1) e `ClientReference` =
  `LB-SHP-<id>` (≤ 21).
- Destinatário (morada): nome, contacto, morada (`line1` + `line2`, ≤ 100), localidade, país ISO-2,
  telefone/telemóvel em E.164 e e-mail. Em PT, o código postal é partido em `PTZipCode4`/`PTZipCode3`
  (inteiros) e `PTZipCodeLocation`. Fora de PT, vai em `NonPTZipCode` e `NonPTZipCodeLocation`.
  Os textos mais longos que os limites são cortados, nunca recusados.
  **Correção (sandbox CTT, 2026-12-18):** telefones do destinatário — em PT, um número nacional começado por 2 ou 3
  vai só em `Phone` e qualquer outro (9…, desconhecido, estrangeiro) só em `MobilePhone`; fora de PT,
  só `MobilePhone`. O elemento vazio não é enviado. O remetente não muda.
- `Para Amanhã` e `Em 2 Dias` em morada levam sempre `MultipleHomeDelivery` (1 tentativa,
  `PostOfficeNotiffied`) **[CTT, sandbox]**.
- Ponto CTT **[CTT]**: `ReceiverData` com a morada, código postal, localidade e `ContactName` do
  ponto; `Name`, telefone, telemóvel e e-mail do cliente. Serviço especial `DeliveryPoint` com
  `Code` = PuP ID, `Name` = nome do ponto, `Type` = `ParcelLocker` nos cacifos (prefixo 4) e
  `PostOffice` nos restantes. Sem `MultipleHomeDelivery`.
- Estrangeiro: `ExportType`, `UPUCode` e `DeclaredValue` (valor dos artigos enviados). Intra/extra
  comunitário decide-se pelo país de destino com uma lista dos países da UE no domínio.
- Extracomunitário: `CustomsData` com um item por linha enviada (descrição ≤ 50, HS, país de
  origem, quantidade, valor, peso em **kg**), totais, `NonDeliveryCase`. **[Decisão]** O envio é
  recusado com `CUSTOMS_DATA_MISSING` (lista dos produtos em falta) se algum artigo não tiver HS ou
  origem. **[Construtor]** confirma no sandbox os campos obrigatórios que o XSD marca
  (`VATExportDeclaration`, `SachetDocumentation`, `VATRate`) e os seus valores.
  **Correção (sandbox CTT, 2026-12-18):** a CTT exige também `ComercialInvoice` (grafia da CTT; o número da
  encomenda, ≤ 30) e `InvoiceDate` (a data de criação da encomenda, hora de Lisboa,
  `yyyy-MM-ddTHH:mm:ss`). Pesos alfandegários em kg com 3 casas (`0.100`), confirmado.
- **Ponto em aberto:** Canárias, Ceuta e Melilla (ES, CP 35/38/51/52) estão fora do território
  aduaneiro da UE; hoje tratados como intra-UE — a confirmar com a CTT.
- **EUA (resposta da CTT, 2026-12-21):** os envios para os EUA exigem um contrato específico (EDI)
  com o gestor comercial da CTT; sem ele a API recusa mercadoria (`UPUCode` só `Documents`,
  EW0224). **[Decisão do utilizador]** O módulo trata os EUA como destino possível, sem bloqueio:
  o cliente altera o contrato e a CTT dá as permissões na API. Até lá, esses envios são recusados
  com a mensagem da CTT. O `UPUCode` continua o configurado (por omissão `Goods`).
- **Dados alfandegários (resposta da CTT, 2026-12-21):** aceites tal como no exemplo validado
  (número e data da encomenda, pesos em kg com 3 casas). A CTT não indicou limite para
  `ComercialInvoice`; mantém-se o corte a 30.
- **Correção (resposta da CTT, 2026-12-21):** em produção cada objeto é um volume (vários volumes
  num envio é um serviço pago que o contrato não tem). Um envio CTT tem sempre **1 volume**
  (`Quantity` = 1) e o admin não pede o número de volumes; uma encomenda com vários volumes faz
  um envio por volume.
- Guarda-se o 1.º número de objeto (ex.: `DA016349385PT`) como código de seguimento,
  `externalId` = 1.º objeto e, em `metadata`, o último objeto e o produto (para o fecho). Link
  de seguimento: `https://appserver.ctt.pt/CustomerArea/PublicArea_Detail?ObjectCodeInput=<código>`
  **[Construtor]** confirma o URL público atual.

### 6.2 Repetições e incerteza **[CTT]**
A CTT **não deduplica** pelo `ClientReference`: um pedido repetido cria outro objeto. O adapter
declara `deduplicatesByReference: false`; um envio com resultado incerto (timeout) nunca é repetido
automaticamente e fica para resolver à mão, como no DPD.

### 6.3 Guia **[CTT]**
- Não há reimpressão nem nova obtenção da guia: o PDF da resposta (`DocumentsList`, `OIB.pdf` /
  `GIC.pdf` / `GEC.pdf`) é **guardado na criação**. Nos extracomunitários, o PDF tem também a
  declaração CN23.
- **[Escolha técnica]** Os documentos guardam-se numa tabela privada do módulo
  (`ctt-document`, Base64 ou binário), nunca na Media Library (os ficheiros desta são públicos e a
  guia tem dados pessoais). `labelRef` do envio aponta para o documento; o admin usa a ação de
  etiqueta que já existe.
- A etiqueta ZPL que a CTT também devolve não se guarda.

### 6.4 Cancelar **[CTT]**
- Não há anulação por API: anula-se no Portal CTT Expresso, e só **antes do fecho**.
- Cancelar um envio CTT ainda não fechado anula-o do nosso lado e o admin avisa que é preciso
  anulá-lo também no Portal. Um envio já fechado não pode ser cancelado (`CTT_SHIPMENT_CLOSED`).
  O "já fechado" lê-se das tabelas do módulo, não do envio.

## 7. Fecho de expedição, entrega em loja e recolhas

### 7.1 Regras **[CTT]**
- O `CloseShipment` é **obrigatório** e é feito **antes** de entregar os volumes na loja CTT ou da
  recolha pelo estafeta; o Certificado de Aceitação acompanha a carga. Qualquer loja CTT aceita
  envios nacionais e internacionais.
- **Correção (sandbox CTT, 2026-12-18):** na recolha contextualizada não se faz `CloseShipment`: o
  `NewOfferPickUp` fecha ele próprio os objetos pedidos e recusa um objeto já fechado (EW0086).
  Confirmado pela CTT (2026-12-21) como o procedimento correto em produção.
- Recomendado: criar ao longo do dia e fechar uma vez. Não usar `CompleteShipment` (um certificado
  por envio).

### 7.2 Modelo **[Decisão]**
- Tabela do módulo `ctt-handover` (uma "entrega à CTT"): tipo (`STORE` = entrega em loja,
  `PICKUP` = recolha), data, ator, envios incluídos (relação), certificados (`ctt-document`) e, na
  recolha, nº da recolha, data e período pedidos, data proposta pela CTT.
- **Pendente** não é um estado guardado: são os envios CTT ativos com `externalId` que não estão em
  nenhuma entrega. Nada é escrito no envio nem na encomenda.

### 7.3 Página do módulo "Expedição CTT"
Visível só com o módulo ativo. Lista os envios pendentes (encomenda, cliente, serviço, objeto,
data) com seleção e duas ações:
- **Entregar na loja CTT:** `CloseShipment` com os envios selecionados (agrupados por produto, um
  `Shipment2Close` por envio com 1.º e último objeto). Guarda o certificado (o original, não o
  duplicado) e mostra-o para imprimir.
  **Correção (sandbox CTT, 2026-12-18):** guardam-se **todos os certificados distintos** (um por produto),
  descartando os duplicados; cada um descarrega-se à parte e o primeiro abre logo. Um certificado
  que não se consiga guardar é indicado ao admin (descarrega-o no portal da CTT).
  **Alteração (2026-12-24, pedido do utilizador):** o fecho já não abre nenhum certificado: o botão
  mostra o carregamento e, no fim, "Entregas anteriores" atualiza. Cada entrega tem "Imprimir
  certificados", que abre uma modal com um certificado por linha — à esquerda os serviços do seu
  produto, à direita o botão que o abre numa aba para imprimir. Os serviços gravam-se com o
  certificado (`ctt-document.services`) pela ordem dos produtos no pedido: o fecho envia os objetos
  agrupados por produto e a CTT devolve um certificado por produto nessa ordem (confirmado no sandbox
  a 2026-12-24 com Para Amanhã + Em 2 Dias). Nenhum PDF é lido. Se o número de certificados não
  coincidir com o de produtos, ou numa recolha com vários produtos (pedido ordenado por envio), os
  serviços ficam desconhecidos e a modal numera-os ("Certificado 1", "Certificado 2"…).
  **Resposta da CTT (2026-12-21):** o duplicado existe para haver duas cópias assinadas — uma fica
  com o remetente, assinada pelo estafeta, a outra segue com o estafeta, assinada por quem entrega
  a carga. As cópias são idênticas: guarda-se uma e o admin indica que se imprime em duplicado.
- **Agendar recolha:** pede data, período (08–10, 10–13, 13–16, 16–19, 19–22 ou todo o dia),
  contacto e telefone (pré-preenchidos com o remetente), e as medidas do maior volume e o peso do
  mais pesado (pré-preenchidos a partir das variantes; o utilizador corrige). Chama
  `NewOfferPickUp` com a lista de objetos (recolha contextualizada), que **fecha os envios e devolve
  o certificado**. Se a CTT propuser outra data (`NewPickUpDate`, por exemplo depois da hora de
  corte), o admin mostra-a.
  **Correção (sandbox CTT, 2026-12-18):** o peso do volume mais pesado **não é enviado nem pedido** (a CTT
  responde "HeavierObjectWeight must be null or 0"; o exemplo da CTT não o tem). Os telefones vão em
  9 dígitos nacionais (fixo em `Phone`, telemóvel em `MobilePhone`).
  **Correção (resposta da CTT, 2026-12-21):** a janela horária é um serviço pago; a recolha normal
  é das 09h às 19h. O admin **não pede o período** e o `PickUpPeriod` **não é enviado**; a recolha
  guarda-se com o período `ALL_DAY` ("Todo o dia (09:00–19:00)"). Vários volumes por envio não
  existem em produção, pelo que a recusa `CTT_MULTI_PARCEL_PICKUP` só se aplica a envios antigos
  ou do sandbox.
- Lista das entregas anteriores com certificados para descarregar.
- **[Escolha técnica]** Uma recolha só inclui envios por fechar. Recolhas sem envios
  (descontextualizadas), a anulação de recolhas e a consulta do seu estado ficam fora; anula-se no
  Portal.

## 8. Seguimento

### 8.1 Consulta **[CTT]**
- `GetEventosObjectos_V3`, até **99 objetos por pedido**, no máximo **de hora a hora**; as datas
  vêm em hora de Portugal continental (`dd-MM-yyyy HH:mm:ss`).
- Job do módulo de hora a hora (log de cron): envios CTT ativos, com objeto, não entregues, não
  devolvidos e criados há menos de 60 dias **[Escolha técnica]**. O botão "Atualizar seguimento" que
  já existe usa o mesmo caminho para um envio.

### 8.2 Estados normalizados **[Escolha técnica]**
O contrato `CarrierTrackingEvent` ganha campos opcionais e genéricos: `status` (normalizado),
`reasonCode`, `situationCode`, `location`. O envio ganha `deliveryState` genérico (último estado
normalizado), que serve qualquer transportador.

| Estado | Eventos CTT |
|---|---|
| `PRE_ADVISED` | EMO |
| `IN_TRANSIT` | EMA, EMB, EMF, EMG |
| `ON_HOLD` | EDF |
| `OUT_FOR_DELIVERY` | EMZ |
| `AVAILABLE_FOR_PICKUP` | EDH, EMW |
| `FAILED_ATTEMPT` | EMH |
| `DELIVERED` | EMI (confirma a entrega pelo `markDelivered` que já existe) |
| `RETURNED` | EMM (nunca conta como entregue; aviso no admin) |

Os outros eventos da CTT ficam no histórico do envio, com a descrição da CTT, sem mudar o estado.

### 8.3 Razões e situações (EDF, EMH)
- A API devolve o código da razão e o **código e a descrição da situação**, mas não a descrição da
  razão.
- O `Eventos_CTT.xlsx` repete as mesmas 169 combinações razão/situação para os 41 eventos, e há
  códigos de razão com vários significados (o 10 é "endereço incorreto", "vizinho" e "destinatário
  encerrado temporariamente"). A CTT não deu outra lista.
- **[Escolha técnica]** EMH usa a tabela de motivos de não entrega do PDF Track & Trace (um
  significado por código: 10 morada incorreta, 11 ausente, 13 recusado, 14 pediu 2.ª entrega…).
  EDF mostra a descrição da situação da CTT e, para a razão, um texto só quando o código é inequívoco
  no Excel; senão "razão <código>". As tabelas ficam num ficheiro de domínio do módulo, fácil de
  corrigir.
- Na validação com a CTT (secção 12) pede-se que atribuam EDF e EMH com várias razões a objetos
  de teste, para confirmar o mapeamento.

## 9. E-mail de mudança de estado **[Decisão]**
- Um único modelo de e-mail genérico, **"Atualização da entrega"**, para todos os transportadores
  com seguimento. Só mudam o **título** e a **descrição** do estado (variáveis do modelo, por
  idioma); o resto é igual (encomenda, envio, código e link de seguimento).
- Enviado quando o `deliveryState` de um envio passa a `IN_TRANSIT` (só a primeira vez),
  `OUT_FOR_DELIVERY`, `AVAILABLE_FOR_PICKUP`, `FAILED_ATTEMPT`, `ON_HOLD` ou `RETURNED`
  **[Decisão]**. Em `FAILED_ATTEMPT` e `ON_HOLD`, a descrição inclui a razão (8.3). `DELIVERED`
  mantém o e-mail que já existe.
- Novo evento de domínio `SHIPMENT_STATUS_CHANGED { shipmentId, status, reason? }`, tratado pelas
  notificações como os outros; o modelo é editável em Settings → Emails como os restantes.
- Só um e-mail por estado e por envio (chave de deduplicação), e nunca para encomendas arquivadas
  ou canceladas.

## 10. Dados aduaneiros nos produtos **[Decisão]**
- O produto ganha dois campos genéricos e opcionais: **código pautal (HS)** (6 a 10 dígitos) e
  **país de origem** (ISO-2). Não são da CTT: qualquer transportador os pode usar.
- Só são exigidos no envio extracomunitário (6.1). O admin mostra-os na ficha do produto, numa
  secção "Alfândega".

## 11. Erros e registos
- Códigos estáveis: `CTT_REQUEST_FAILED` (com as mensagens da `ErrorsList` para o admin),
  `CTT_SHIPMENT_CLOSED`, `CUSTOMS_DATA_MISSING`, `PICKUP_POINT_REQUIRED`, `PICKUP_POINT_INVALID`,
  `PICKUP_POINTS_UNAVAILABLE` (sem cópia de pontos), `CTT_POINTS_SYNC_FAILED`.
- Logs: só o código, o ID da encomenda ou do envio e o nº de objetos. Nunca credenciais, nomes,
  moradas, telefones, e-mails nem XML.

## 12. Validação com a CTT
A CTT só envia os dados de produção depois de validar **um exemplo de cada fluxo de cada produto
implementado** **[CTT]**: expedição em morada e em ponto, nacional e internacional (intra e extra),
fecho, recolha e T&T.
- **[Decisão]** Tudo pelo backoffice: na configuração do CTT, um botão **"Gerar exemplos para
  validação"** corre os fluxos com as credenciais e o URL configurados, com dados fictícios, e
  devolve um `.zip` com o pedido e a resposta de cada fluxo (`AuthenticationID` e `UserID`
  mascarados). Só funciona com o URL do sandbox (`*.qa.ctt.pt`), porque cria envios reais. Nada vem
  de variáveis de ambiente nem de ficheiros.
  **Correção (utilizador, 2026-12-23):** a validação é só de desenvolvimento e saiu da interface:
  sem botão no backoffice nem rota na API. Fica o gerador (`providers/carriers/ctt/validationExamples.ts`,
  com os seus testes), para correr por script no desenvolvimento contra o sandbox, se a CTT
  voltar a pedir provas (por exemplo para um produto novo).
- **[Decisão]** As provas enviadas à CTT ficam **fora do plugin e do repositório**, em
  `~/Downloads/comprovantes-ctt/`, uma pasta por fluxo (o conteúdo do `.zip` gerado).
- Fluxos: Em 2 Dias e Para Amanhã (morada e ponto), EMS Economy e EMS Internacional (intra e
  extra), fecho, recolha, eventos e lista de pontos.

## 13. Testes
- Unitários com duplos para o HTTP; nenhum teste chama a CTT: montagem do XML (ordem dos
  elementos, CP, cortes, ponto, estrangeiro, alfândega), leitura das respostas (sucesso, erros,
  guia), preço por serviço e mercado, regra de ativação, pesquisa de pontos por proximidade,
  mapeamento de eventos, e-mail por estado (uma vez), fecho e recolha (pendentes, agrupamento por
  produto, certificados), cancelamento antes e depois do fecho, envio de encomenda antiga com o
  serviço desligado.
- Os testes do DPD e do Store pickup passam sem alteração.
- Verificação manual no Strapi local com o sandbox (secção 12).

## 14. Ao critério do construtor
- Parser XML, limites de tamanho e estrutura de pastas em `providers/carriers/ctt/`.
- Disposição da página de configuração e da página "Expedição CTT", seguindo as existentes.
- Forma de guardar o PDF (Base64 em texto longo ou binário).
