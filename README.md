# Património Líquido

Aplicação web progressiva (PWA) para acompanhar o património líquido:
contas, poupanças, investimentos, imóvel e dívidas num só sítio.

## Características

- Entrada manual de saldos, em várias moedas, com taxas de câmbio de
  referência do Banco Central Europeu e totais em euros.
- Itens conjuntos contam metade.
- Retratos mensais com gráfico de evolução e distribuição por tipo.
- Botão para esconder valores.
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
GitHub Pages). Para a sincronização com o Drive, é preciso um Client ID
OAuth do tipo "Web application" em `config.js`, com a origem do site
autorizada na Google Cloud Console e a API do Google Drive ativa.
