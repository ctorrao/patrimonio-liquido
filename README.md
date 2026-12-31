# Património Líquido

Aplicação web progressiva (PWA) para acompanhar o património líquido:
contas, poupanças, investimentos, imóvel e dívidas num só sítio.

**▶ [Abrir a app](https://ctorrao.github.io/patrimonio-liquido/)**

## Como instalar

É uma PWA: não está na Play Store nem na App Store. Abre o
[link da app](https://ctorrao.github.io/patrimonio-liquido/) no
navegador do telemóvel e segue os passos — fica com ícone no ecrã
principal e abre como uma app normal.

| Android (Chrome) | iPhone (Safari) |
| --- | --- |
| ![Como instalar no Android: abrir no Chrome, menu ⋮, Instalar app, confirmar](screenshots/instalar-android.svg) | ![Como instalar no iPhone: abrir no Safari, Partilhar, Adicionar ao Ecrã Principal, Adicionar](screenshots/instalar-ios.svg) |

## Screenshots

Valores e nomes de exemplo, apenas para ilustração.

| Home | Gráficos | FIRE |
| --- | --- | --- |
| ![Ecrã principal](screenshots/home.svg) | ![Gráficos de evolução e distribuição](screenshots/graficos.svg) | ![Projeção FIRE](screenshots/fire.svg) |

## Características

- Entrada manual de saldos, em várias moedas, com taxas de câmbio de
  referência do Banco Central Europeu e totais em euros.
- Itens conjuntos contam metade.
- Retratos mensais com gráfico de evolução e distribuição por tipo.
- Botão para esconder valores (incluindo os valores nos gráficos).
- Secção FIRE: projeção de independência financeira com cenários
  otimista, médio e pessimista.
- Desbloqueio opcional por impressão digital (WebAuthn), com tempo
  de desbloqueio configurável.
- Importar/exportar CSV e exportar/importar JSON (backup).
- Dados guardados localmente no aparelho (IndexedDB), funciona offline.
- Sincronização manual opcional para a pasta oculta da aplicação
  (`appDataFolder`) no Google Drive do utilizador.

## Privacidade

Nenhum dado pessoal ou financeiro está no código. Os dados vivem no
aparelho e, se o utilizador sincronizar, na sua própria conta Google
Drive, numa pasta oculta acessível apenas a esta aplicação
(âmbito OAuth `drive.appdata`).

## Publicação

Site estático: basta servir estes ficheiros por HTTPS (por exemplo,
GitHub Pages). Para a sincronização com o Drive, cada instalação deve
usar a sua própria aplicação OAuth: criar um Client ID do tipo "Web
application" na Google Cloud Console, com a origem do site autorizada
e a API do Google Drive ativa, e colá-lo em Configurações → Google
Drive na app (fica guardado apenas no aparelho), ou preenchê-lo em
`config.js`.
