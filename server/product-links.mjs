export function normalizeInstagramPost(value){
 const raw=String(value??'').trim();if(!raw)return '';
 let url;try{url=new URL(raw)}catch{throw Error('Informe o link completo da publicação do Instagram.')}
 if(url.protocol!=='https:'||!['instagram.com','www.instagram.com'].includes(url.hostname.toLowerCase())||url.username||url.password||url.port)throw Error('Use um link HTTPS de publicação ou Reel do Instagram.');
 const share=url.pathname.match(/^\/share\/(p|reel)\/([A-Za-z0-9_-]{3,100})\/?$/);
 if(share)return 'https://www.instagram.com/share/'+share[1]+'/'+share[2]+'/';
 const direct=url.pathname.match(/^\/(?:[A-Za-z0-9._]+\/)?(p|reel|tv)\/([A-Za-z0-9_-]{3,100})\/?$/);
 if(direct)return 'https://www.instagram.com/'+direct[1]+'/'+direct[2]+'/';
 throw Error('Use o link de uma publicação ou Reel, não o perfil do Instagram.');
}
export function productShareUrl(id){return /^[a-z0-9-]{1,80}$/.test(String(id||''))?'https://goldaraoficial.com.br/loja/produto/'+id+'/':''}
