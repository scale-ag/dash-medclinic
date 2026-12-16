import test from 'node:test';
import assert from 'node:assert/strict';
import {aggregate,funnels,pages} from '../src/node/clint.js';
import {bindClint,validClint,crmMetrics} from '../src/shared/clint.js';

const origin={id:funnels.ailton,stages:['Em Contato','Qualificado','Negociação','Próximos Meses',
  'Consulta Agendada','Agendamento Confirmado','Consulta Realizada','No-Show','Acompanhamento'].map(label=>({label,id:label}))};
const day='2026-12-09';
const row={date:day,category:'whatsapp',doctor:'ailton',campaign_id:'12',adset_id:'13',ad_id:'14',spend_cents:10000};
const model=()=>({rows:[{...row},{...row,ad_id:'15',spend_cents:5000},{...row,date:'2026-12-06'}],coveredDates:new Set([day])});
const deal=(id,stage_id)=>({created_at:'2026-12-10T01:30:00Z',origin_id:origin.id,
  contact:{id,name:'Privado'},stage_id,fields:{id_do_anuncio:'14',id_do_conjunto_de_anuncios:'13',id_da_campanha:'12'}});
const pack=rows=>({generated_at:'2026-12-10T12:00:00.000Z',since:'2026-12-07',until:day,rows});
test('Clint por data de entrada em Brasília, contato único e etapas cumulativas',()=>{
 const ds=origin.stages.map(s=>deal(s.id,s.id));
 ds.push(deal('Consulta Agendada','Qualificado'));
 const {rows}=aggregate(model(),'ailton',origin,ds);
 assert.deepEqual(rows,[{date:day,ad_id:'14',qualified:8,scheduled:5}]);
 assert.ok(!JSON.stringify(rows).includes('Privado'));
});
test('Sem origem Meta, médico divergente, seguidores ou conjunto diferente ficam fora',()=>{
 const m=model();
 m.rows.push({...row,ad_id:'16',doctor:'taisa'},{...row,ad_id:'17',category:'seguidores'});
 const ds=['14','16','17','18',''].map(id=>{const d=deal(id,'Qualificado');d.fields.id_do_anuncio=id;return d;});
 const wrong=deal('outro','Consulta Agendada');wrong.fields.id_do_conjunto_de_anuncios='22';
 const {rows,audit}=aggregate(m,'ailton',origin,ds.concat(wrong));
 assert.equal(rows[0].qualified,1);assert.equal(audit.unmatched,4);assert.equal(audit.withoutIds,1);
 assert.throws(()=>aggregate(m,'taisa',origin,ds));
});
test('Clint não publica contatos, IDs desconhecidos, duplicatas ou contagens inválidas',()=>{
 const m=model(), a={date:day,ad_id:'14',qualified:2,scheduled:1};
 for(const rows of [[{...a,email:'x'}],[{...a,ad_id:'999'}],[a,a],[{...a,scheduled:3}],[{...a,qualified:-1}]])
   assert.equal(validClint(pack(rows),m),false);
});
test('Gasto apenas dos dias cobertos e custos ponderados com imposto opcional',()=>{
 const m=model();bindClint(m,pack([{date:day,ad_id:'14',qualified:2,scheduled:1}]));
 assert.deepEqual(crmMetrics(m.rows,{}),{crmSpend:150,qualified:2,scheduled:1,cpql:75,cpa:150});
 assert.equal(crmMetrics(m.rows,{taxEnabled:true,taxFactor:1.1385}).cpql,75*1.1385);
 assert.equal(crmMetrics([m.rows[1]],{}).scheduled,0);
 assert.equal(crmMetrics([m.rows[1]],{}).cpa,null);
 assert.equal(crmMetrics([m.rows[2]],{}).scheduled,null);
});
test('A paginação falha de modo seguro se faltar ou repetir um negócio',async()=>{
 const get=async path=>({page:path.endsWith('1')?1:2,totalCount:2,hasNext:path.endsWith('1'),data:[{id:path}]});
 assert.equal((await pages(get,'deals?origin_id=1')).length,2);
 await assert.rejects(pages(async p=>({...await get(p),data:[{id:1}]}),'deals'));
 await assert.rejects(pages(async p=>({...await get(p),hasNext:false}),'deals'));
});
