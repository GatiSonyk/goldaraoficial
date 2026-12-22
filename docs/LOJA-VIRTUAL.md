# Loja virtual Goldara — revisão antes de produção

A implementação é uma branch de desenvolvimento. O site oficial e o CRM não devem ser alterados antes da validação.

## O que foi preparado
- /loja, dois detalhes de produto, carrinho, checkout e status de pedido.
- Páginas jurídicas e aliases (incluindo URLs antigas .html), links de rodapé, sitemap.
- Gateway hospedado Mercado Pago Checkout Pro **provisório, sujeito à escolha do cliente**, com valores e quantidade calculados no servidor, assinatura do webhook e reconciliação pela API. O site não recebe números de cartão.
- Eventos de ecommerce condicionados à escolha de cookies; IDs GA4 e Meta preservados. Compras só após confirmação verificada.
- Os produtos estão inativos, sem preço ou disponibilidade presumidos. O servidor só habilita compras após confirmação da identidade, catálogo, recebimento e configuração do gateway.

## Antes de vender
1. Confirmar razão social/CNPJ, produtos/SKUs/cores/condições, valores e unidades reais. Revisar textos jurídicos, garantia e direito de arrependimento com responsável da loja. Validar foto de cada variante.
2. Confirmar forma de recebimento. O adaptador atual aceita somente retirada em loja (ainda desabilitada). Envio exige cálculo de frete/prazo e dados do endereço no fluxo.
3. Configurar um ambiente de testes HTTPS separado. Não versionar credenciais nem estoque. Copiar server/catalog.example.json para volume privado /data/catalog.json, preencher e habilitar apenas produtos aprovados.
4. Configurar segredos MP_ACCESS_TOKEN e MP_WEBHOOK_SECRET no servidor, MP_MODE=test, PUBLIC_ORIGIN igual à origem de testes sem barra final. ENABLE_CHECKOUT=true somente após preencher catálogo e configurar webhook. Testar com comprador de teste; jamais emitir Purchase em teste.
5. Rodar npm install, npm run build e npm run test:shop. Backend Node 22: npm run shop:start. Docker: docker build -f server/Dockerfile -t goldara-shop . ; montar volume persistente em /data, usar HTTPS via proxy reverso; /api/shop deve chegar ao mesmo servidor. Não publicar o backend sem revisar segurança, limites de requisições e conciliação.
6. O estoque do JSON representa total de unidades disponibilizadas para o canal desde o início da base. O sistema reserva unidades em pedidos criando/pendente/aprovado/revisão/estornado; não libera automaticamente reservas (incluindo falhas e expirados), para evitar revender uma unidade com pagamento incerto. Antes de produção, ligar ao estoque real/CRM e construir rotina operacional de conciliação, cancelamento, devolução e reposição. Não editar o banco manualmente nem resetar volume.
7. Integração de atendimento administrativo, confirmação de retirada, notificação ao cliente e emissão fiscal ainda precisam ser definidas. Validar modo de produção e webhook com pedido real autorizado pelo responsável.
8. Checar links 200 em domínio oficial, redirecionamentos, catálogo e verificação de domínio no Commerce Manager, Test Events, políticas e validação Meta. Não há garantia de aprovação.

Nenhuma credencial, preço ou venda real foi criada. Não ativar checkout até finalizar a lista.