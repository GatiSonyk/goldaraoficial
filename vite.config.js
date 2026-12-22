import { defineConfig } from 'vite';

export default defineConfig({
  appType: 'mpa',
  build: {
    target: 'es2020',
    cssMinify: 'lightningcss',
    rollupOptions: {
      input: {
        home: 'index.html',
        assistencia: 'assistencia-tecnica/index.html',
        conserto: 'conserto-de-iphone-em-gramado/index.html',
        bateria: 'troca-de-bateria-iphone-gramado/index.html',
        tela: 'troca-de-tela-iphone-gramado/index.html',
        loja: 'loja-de-iphone-em-gramado/index.html',
        iphone: 'iphone/index.html',
        iphone17: 'iphone17/index.html',
        contato: 'contato/index.html',
        sobre: 'sobre/index.html',
        privacy: 'politica-de-privacidade.html',
        terms: 'termos-de-servico.html',
        commerce0: 'loja/index.html',
        commerce1: 'loja/iphone-17-pro-max-256gb/index.html',
        commerce2: 'loja/iphone-17-pro-256gb/index.html',
        commerce3: 'carrinho/index.html',
        commerce4: 'checkout/index.html',
        commerce5: 'pedido/index.html',
        commerce6: 'politica-de-privacidade/index.html',
        commerce7: 'termos-de-servico/index.html',
        commerce8: 'termos-de-uso/index.html',
        commerce9: 'termos-de-uso.html',
        commerce10: 'trocas-devolucoes/index.html',
        commerce11: 'privacidade/index.html',
        commerce12: 'termos/index.html'
      }
    }
  }
});
