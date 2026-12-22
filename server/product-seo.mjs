// Deterministic, editable SEO suggestions from verified product fields only.
const clean=value=>String(value??'').replace(/[\x00-\x1f\x7f]/g,' ').replace(/\s+/g,' ').trim();
const normalized=v=>clean(v).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
const includes=(text,part)=>!!clean(part)&&normalized(text).includes(normalized(part));
const fit=(value,max)=>{const s=clean(value);if(s.length<=max)return s;const cut=s.slice(0,max+1),i=cut.lastIndexOf(' ');return (i>=Math.floor(max*.55)?cut.slice(0,i):s.slice(0,max)).replace(/[\s,;:·|–—-]+$/,'').trim()};
const sentence=value=>{const s=clean(value);return s?s.replace(/[.!,;:]+$/,'')+'.':''};
const categories={capas:'Capas',peliculas:'Películas',cabos:'Cabos',carregadores:'Carregadores',airpods:'AirPods'};
export function generateProductSeo(product={}){
 const name=clean(product.name),brand=clean(product.brand),compatibility=clean(product.compatibility),description=clean(product.description),color=clean(product.color),category=categories[product.category]||'Acessórios';
 if(!name)return {seoTitle:'',seoDescription:''};
 const suffix=' | Goldara',base=name+(brand&&!includes(name,brand)?' '+brand:'');
 const details=[base];if(color&&!includes(base,color))details.push(color);if(compatibility&&!includes(details.join(' '),compatibility))details.push(compatibility);
 let title=fit(base,60-suffix.length);for(const extra of details.slice(1)){if((title+' '+extra+suffix).length<=60)title+=' '+extra}
 title+=suffix;
 const opening=sentence('Conheça '+base+' na Goldara');
 const candidates=[];
 if(compatibility&&!includes(base,compatibility))candidates.push(sentence('Compatibilidade: '+compatibility));
 if(description&&!includes(base,description))candidates.push(sentence(description));
 if(color&&!includes([base,...candidates].join(' '),color))candidates.push(sentence('Cor: '+color));
 if(!candidates.length)candidates.push(sentence('Confira os detalhes e a disponibilidade em '+category));
 let body=opening;for(const item of candidates){const remaining=155-body.length-1;if(remaining<22)break;if(item.length<=remaining)body+=' '+item;else{const shortened=fit(item,remaining-1).replace(/[.!?]+$/,'');if(shortened.length>=16)body+=' '+shortened+'.';break}}
 if(body.length>155){body=fit(body,154).replace(/[.!?]+$/,'')+'.'}
 return {seoTitle:title,seoDescription:body};
}
