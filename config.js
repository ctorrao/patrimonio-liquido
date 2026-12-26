// Configuração pública da aplicação.
// O Client ID OAuth é um identificador público (não é um segredo), mas
// cada instalação deve usar o seu: quem fizer fork deve criar a sua
// própria aplicação OAuth na Google Cloud Console (tipo "Web
// application", com a origem do site autorizada e a API do Google
// Drive ativa) e preencher aqui, ou colá-lo em Configurações na app
// (fica guardado apenas no aparelho).
window.APP_CONFIG = {
  googleClientId: "",
  driveFileName: "patrimonio-liquido.json"
};
