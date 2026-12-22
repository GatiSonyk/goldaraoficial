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
        legalAlias0: 'politica-de-privacidade/index.html',
        legalAlias1: 'privacidade/index.html',
        legalAlias2: 'privacidade.html',
        legalAlias3: 'politica-privacidade/index.html',
        legalAlias4: 'termos-de-servico/index.html',
        legalAlias5: 'termos-de-uso/index.html',
        legalAlias6: 'termos-de-uso.html',
        legalAlias7: 'termos/index.html',
        legalAlias8: 'termos.html',
        shop0: 'loja/index.html',
        shop1: 'loja/produto/index.html',
        shop2: 'loja/carrinho/index.html',
        shop3: 'loja/checkout/index.html',
        shop4: 'loja/pedido/index.html',
        shop5: 'loja/privacidade/index.html',
        shop6: 'loja/termos/index.html',
        shop7: 'loja/trocas-devolucoes/index.html',
        shopAdmin: 'loja/admin/index.html',
        adminPreview: 'painel-loja-preview/index.html'
      }
    }
  }
});
