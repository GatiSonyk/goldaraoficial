# Goldara — Meta Commerce / LVMKT
## Homologação
- Menu Meta Commerce do painel MASTER: diagnóstico atual, pendências por SKU, preços normal/promocional, saldo disponível (físico menos reservas), grupos, estado do feed e download privado de CSV.
- GET /loja/admin/api/meta e POST /loja/admin/api/meta/export exigem sessão MASTER; exportação exige origem/CSRF válidos. Sem produto elegível, responde 409.
- PostgreSQL usa o mesmo snapshot de catálogo/estoque do checkout, registra hash SHA-256, revisão, contagens e data de geração (migração 008 aditiva). Exibe 20 registros, mantém até 100 por ambiente. Prévia gerada não é uma importação pela Meta. No servidor legado não há histórico persistente.
- Dados comerciais por SKU, promoção separada em BRL, disponibilidade explícita, imagens HTTPS, grupo e atributos de variante, GTIN opcional e URLs de produto rastreadas. Inativos não são exportados. Sem dados privados de pedidos/credenciais.
- Validação local de presença dos campos; foto principal local deve existir e ter entre 1 byte e 8 MB. Não verifica resolução, conteúdo binário completo nem acessibilidade externa. Fotos extras inválidas são omitidas. Sem requisições para URLs de terceiros.
- O módulo de homologação continua bloqueando /loja/feed-meta.csv (409). CSV de teste utiliza URLs de homologação, não deve ser carregado no Meta. Nenhum token Meta necessário ou cadastrado.
- Servidor legado preserva a proteção de produção: modo live + checkout habilitado + ENABLE_META_FEED explicitamente verdadeiro. Mesmo quando habilitado, o feed responde 503 ao detectar ativos com pendências ou ausência de SKUs aptos; evita oferecer arquivo incompleto/vazio como sincronização bem-sucedida. HEAD e GET somente. Não ativa o feed no PostgreSQL de produção.
## Antes de publicar
1. Concluir serviço HTTP PostgreSQL de produção e migração validada, backup e rollback; aprovar checklist de privacidade, checkout e operação. Nunca usar schema, mídia ou chaves de teste.
2. Cadastrar somente produtos reais, conferir preço, garantia, estoque, imagens, condições e variantes. Confirmar capacidade de expedição e retirada.
3. Verificar origem https://goldaraoficial.com.br, DNS/TLS, roteamento /loja/ e volumes de mídia; links de compra e imagens devem estar acessíveis anonimamente. Validar dimensões/imagens e conteúdo comercial conforme exigências do catálogo.
4. Publicar e testar https://goldaraoficial.com.br/loja/feed-meta.csv com GET e HEAD externos, MIME CSV, sem autenticação, dados reais e URLs HTTPS funcionais. Conferir que página do produto e feed concordam após mudança de estoque/preço.
5. Só então informar a URL ao catálogo LVMKT no Gerenciador de Comércio; escolher sincronização programada (frequência desejada 1h, conforme disponibilidade da conta). Conferir importação, erros, domínio e aprovação na Meta. Não inferir sucesso pelo download local. Não usar o CSV de homologação.
6. Conferir as regras sobre substituição de itens da fonte e produtos removidos na Meta antes da primeira importação. Não alterar outros catálogos.
