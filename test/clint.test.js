import test from 'node:test';
import assert from 'node:assert/strict';
import {aggregate,funnels,pages,openHistory,highestStage} from '../src/node/clint.js';
import {bindClint,validClint,crmMetrics,crmHistory} from '../src/shared/clint.js';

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

const newMemory=()=>openHistory({v:1,leads:{},checked:{}},'T'.repeat(32));
test('Clint mantém o contato qualificado após recuo, mudança, exclusão e reentrada',()=>{
  const memory=newMemory();
  const run=(...ds)=>aggregate(model(),'ailton',origin,ds,memory).rows[0];
  const first=run(deal('x','Qualificado'));
  assert.equal(first.qualified,1);
  assert.deepEqual(run(deal('x','Em Contato')),first);
  assert.deepEqual(run(),first);
  const other=deal('x','No-Show');
  other.fields.id_do_anuncio='15';
  const advanced=run(other);
  assert.deepEqual(advanced,{...first,scheduled:1});
  assert.deepEqual(run(),advanced);
  assert.deepEqual(run(deal('x','Qualificado')),advanced);
  assert.doesNotMatch(JSON.stringify(memory.state), /Privado|contact|email|phone/);
  assert.throws(()=>openHistory(memory.state,'U'.repeat(32)),/chave/);
});
test('Dois contatos no mesmo anúncio não se substituem e médicos não se misturam',()=>{
  const memory=newMemory();
  aggregate(model(),'ailton',origin,[deal('x','Negociação')],memory);
  const {rows}=aggregate(model(),'ailton',origin,[deal('y','Qualificado')],memory);
  assert.equal(rows[0].qualified,2);
  assert.notEqual(memory.hash('taisa','x'),memory.hash('ailton','x'));
});
test('Recupera mudança de etapa entre coletas e rejeita histórico anterior ou de outro médico',()=>{
  const d=deal('x','Em Contato');
  const event={category:'DEAL_UPDATE_STAGE',date:'2026-12-11T15:00:00Z',
    body:{origin:{id:origin.id},old_stage_label:'Qualificado',new_stage_label:'Em Contato'}};
  d.historyStage=highestStage(d,[event,{...event,body:{...event.body,origin:{id:funnels.taisa},new_stage_label:'No-Show'}},
    {...event,date:'2026-11-01T00:00:00Z',body:{...event.body,new_stage_label:'Consulta Realizada'}}]);
  assert.equal(d.historyStage,3);
  const memory=newMemory();
  const data=aggregate(model(),'ailton',origin,[d],memory);
  assert.equal(data.rows[0].qualified,1);
  assert.equal(data.rows[0].scheduled,0);
  assert.equal(highestStage(d,[{...event,body:{...event.body,new_stage_label:'Consulta Agendada'}}]),6);
});
test('Timeline V2 lê todas as páginas',async()=>{
 const rows=await pages(async path=>{const page=Number(path.at(-1));return {page,total_count:2,has_next:page===1,data:[{id:page}]};},'v2/deals/id/history');
 assert.equal(rows.length,2);
});

test('O histórico permanece quando a janela avança e o custo segue o gasto correspondente',()=>{
  const coverage={since:'2026-12-07',until:'2026-12-18'};
  const rows=[8,9,9,10,15,16].map((n,i)=>({date:'2026-12-'+String(n).padStart(2,'0'),ad_id:String(i),campaign_id:i<4?'1':'2',spend_cents:1000,crm:{qualified:1,scheduled:1}}));
  const tax={taxEnabled:false,taxFactor:1.1385};
  const range={since:'2026-12-12',until:'2026-12-18'};
  const history=crmHistory(rows,{range},coverage,tax);
  assert.equal(history.scheduled,6);
  assert.equal(history.qualified,6);
  assert.equal(history.cpa,10);
  assert.equal(crmMetrics(rows.slice(4),tax).scheduled,2);
  assert.equal(crmHistory(rows,{range,campaignId:'1'},coverage,tax).scheduled,4);
  assert.equal(crmHistory(rows,{range:{empty:true}},coverage,tax).scheduled,6);
});

import {milestones} from '../src/node/clint.js';
import {viewRows} from '../src/shared/model.js';
test('Conversão posterior sem entrega, recuo, exclusão, repetição e datas independentes',()=>{
 const m=model(),memory=newMemory(),d=deal('x','Em Contato');
 const transition=(date,label,id=origin.id)=>({date,category:'DEAL_UPDATE_STAGE',body:{origin_id:id,new_stage_label:label}});
 const {peak,dates}=milestones(d,[transition('2026-12-15T01:00Z','Consulta Agendada'),
   transition('2026-12-11T12:00Z','Negociação'),transition('2026-12-16T15:00Z','No-Show'),
   transition('2026-12-10T14:00Z','Consulta Realizada',funnels.taisa)]);
 assert.deepEqual(dates,{qualifiedAt:'2026-12-11',scheduledAt:'2026-12-14'});
 Object.assign(d,{historyStage:peak,historyDates:dates});
 const data=aggregate(m,'ailton',origin,[d,d],memory);
 const again=aggregate(m,'ailton',origin,[],memory);
 assert.deepEqual(data.events,again.events);
 assert.equal(data.events.length,2);
 const until=dates.scheduledAt;
 m.coveredDates.add(until).add(dates.qualifiedAt);
 const payload={...pack(data.rows),until,events:data.events};
 assert.ok(bindClint(m,payload));
 assert.equal(viewRows(m,{kind:'overview'}).length,3);
 const rows=viewRows(m,row);
 assert.equal(crmMetrics(rows,{}).crmSpend,150);
 assert.equal(crmMetrics(rows.filter(r=>r.date===until),{}).scheduled,1);
 assert.equal(crmMetrics(rows.filter(r=>r.date===until),{}).qualified,0);
 assert.equal(crmMetrics(rows.filter(r=>r.date===day),{}).scheduled,0);
 assert.equal(crmMetrics(rows.filter(r=>r.date===day),{},true,'crmEntry').scheduled,1);
 assert.equal(validClint({...payload,events:data.events.concat(data.events)},m),false);
 assert.equal(validClint({...payload,events:[{...data.events[0],contact:'x'}]},m),false);
});
