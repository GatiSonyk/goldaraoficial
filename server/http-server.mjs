// @ts-check
import Fastify,{LogController} from 'fastify';
import {checkoutSchema,quoteSchema} from './http-contracts.mjs';

/** @typedef {import('node:http').IncomingMessage & {shopPayload?: unknown,shopJson?: unknown}} ShopRequest */
/** @typedef {(req: ShopRequest,res: import('node:http').ServerResponse)=>Promise<void>|void} LegacyHandler */
/** @typedef {import('fastify').FastifyRequest} FastifyRequest */
/** @typedef {import('fastify').FastifyReply} FastifyReply */

/**
 * Typed boundary around the existing handlers. Only checkout and freight have
 * JSON schemas in v1; media and admin remain streaming with their existing
 * authentication, CSRF and per-file limits. No price or stock is trusted here.
 * @param {{handle:LegacyHandler, logLevel?:string}} options
 */
export function createHttpServer({handle,logLevel='info'}){
  const levels=['fatal','error','warn','info','debug','trace','silent'];
  const app=Fastify({
    logger:{level:levels.includes(logLevel)?logLevel:'info',
      redact:['req.headers.authorization','req.headers.cookie','res.headers.set-cookie','req.body']},
    logController:new LogController({disableRequestLogging:true}),exposeHeadRoutes:false,bodyLimit:32000,
    ajv:{customOptions:{coerceTypes:false,removeAdditional:false,useDefaults:false}},
    // Keep proxy trust disabled until the production reverse proxy is configured.
    trustProxy:false,requestTimeout:30000
  });
  app.removeAllContentTypeParsers();
  // Let existing authenticated upload handlers enforce streaming limits.
  app.addContentTypeParser('*',(_request,payload,done)=>done(null,payload));

  /**
   * @param {FastifyRequest} request
   * @param {FastifyReply} reply
   * @param {string} route
   * @param {boolean} json
   */
  async function bridge(request,reply,route,json){
    const started=Date.now();
    const raw=/** @type {ShopRequest} */(request.raw);
    if(json)raw.shopJson=request.body;
    else if(request.body!==undefined)raw.shopPayload=request.body;
    reply.raw.once('finish',()=>app.log.info({route,statusCode:reply.raw.statusCode,durationMs:Date.now()-started},'shop_http'));
    reply.hijack();
    try{await handle(raw,reply.raw)}
    catch{
      if(!reply.raw.headersSent)reply.raw.writeHead(500,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
      if(!reply.raw.writableEnded)reply.raw.end(JSON.stringify({error:'Não foi possível processar a solicitação.'}));
    }
  }

  app.register(async scoped=>{
    scoped.removeAllContentTypeParsers();
    scoped.addContentTypeParser('application/json',{parseAs:'string'},scoped.getDefaultJsonParser('error','error'));
    scoped.post('/loja/api/frete',{schema:quoteSchema},(req,reply)=>bridge(req,reply,'quote',true));
    scoped.post('/loja/api/checkout',{schema:checkoutSchema},(req,reply)=>bridge(req,reply,'checkout',true));
  });
  app.all('/*',(req,reply)=>bridge(req,reply,'legacy',false));
  app.all('/',(req,reply)=>bridge(req,reply,'legacy',false));
  app.setErrorHandler((error,_req,reply)=>{
    const code=error&&typeof error==='object'&&'statusCode' in error?error.statusCode:0;
    const status=typeof code==='number'&&[400,413,415,429].includes(code)?code:500;
    const messages = {400:'Dados inválidos. Confira os campos do formulário.',413:'Solicitação acima do limite permitido.',415:'Formato da solicitação inválido.',429:'Aguarde antes de tentar novamente.',500:'Não foi possível processar a solicitação.'};
    reply.code(status).header('Cache-Control','no-store').header('X-Content-Type-Options','nosniff').send({error:messages[/** @type {400|413|415|429|500} */(status)]});
  });
  return app;
}
