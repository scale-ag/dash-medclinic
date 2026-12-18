import { createHmac } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { dateInTimeZone } from '../shared/dates.js';

export const funnels = {
  ailton: '296a4242-c4c3-4e24-ae69-3ee04ff8acf6',
  taisa: 'fc66bc9b-3896-4ade-bdf7-89ce46c48269',
};
const start = '2026-12-07';
const stageLabels = ['novos contatos','abordagem','em contato','qualificado','negociacao',
  'proximos meses','consulta agendada','agendamento confirmado','consulta realizada','no-show','acompanhamento'];
const normal = s => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toLowerCase();

export async function pages(get, path) {
  const records = new Map();
  let total;
  for (let page = 1; page <= 1000; page++) {
    const res = await get(path + (path.includes('?') ? '&' : '?') + 'limit=100&page=' + page);
    const x = path.startsWith('v2/') ? {...res,totalCount:res.total_count,hasNext:res.has_next} : res;
    if (!Array.isArray(x.data) || Number(x.page) !== page || !Number.isInteger(x.totalCount)) throw Error('pagina');
    total ??= x.totalCount;
    if (total !== x.totalCount) throw Error('contagem');
    for (const d of x.data) {
      if (!d.id || records.has(d.id)) throw Error('repeticao');
      records.set(d.id, d);
    }
    if (!x.hasNext) {
      if (records.size !== total) throw Error('incompleta');
      return [...records.values()];
    }
  }
  throw Error('limite');
}

// Os identificadores da Clint nunca saem da memória do coletor.
function mergeDates(a,b) {
  const result={};
  for (const field of ['qualifiedAt','scheduledAt']) {
    const first=[a?.[field],b?.[field]].filter(Boolean).sort()[0];
    if (first) result[field]=first;
  }
  return result;
}

export function aggregate(model, doctor, origin, deals, memory) {
  if (origin?.id !== funnels[doctor] || !Array.isArray(deals)) throw Error('origem');
  const stages = new Map(origin.stages.map(s => [s.id,stageLabels.indexOf(normal(s.label))]));
  const ads = new Map(model.rows.filter(r => r.doctor === doctor && r.category === 'whatsapp')
    .map(r => [r.date+'|'+r.ad_id, r]));
  const leads = new Map();
  if (memory) {
    for (const [hash,entry] of Object.entries(memory.state.leads)) {
      if (entry.doctor===doctor) leads.set(hash,entry);
    }
  }
  const audit = { total: deals.length, withoutIds: 0, unmatched: 0, matched: 0 };
  for (const d of deals) {
    if (d.origin_id !== origin.id) throw Error('origem');
    const f = d.fields || {};
    if (!f.id_do_anuncio || !f.id_da_campanha || !f.id_do_conjunto_de_anuncios) { audit.withoutIds++; continue; }
    const date = dateInTimeZone(new Date(d.created_at),'America/Sao_Paulo');
    const key = date+'|'+f.id_do_anuncio;
    const row = ads.get(key);
    if (date < start || !row || row.campaign_id !== f.id_da_campanha ||
      row.adset_id !== f.id_do_conjunto_de_anuncios || !model.coveredDates.has(date)) {
      audit.unmatched++; continue;
    }
    const stage = stages.get(d.stage_id);
    if (!d.contact?.id || !(stage >= 0)) throw Error('etapa');
    audit.matched++;
    const hash = memory ? memory.hash(doctor, d.contact.id) : d.contact.id;
    const previous = leads.get(hash);
    const time = Date.parse(d.created_at);
    // Um contato por médico, atribuído à primeira entrada paga conciliada.
    const first = !previous || (!previous.saved && previous.time > time) ? { key, time } : previous;
    const peak = Math.max(previous?.stage ?? -1,stage,d.historyStage ?? -1);
    leads.set(hash,{...first,stage:peak,...mergeDates(previous,d.historyDates)});
  }
  if (!leads.size) throw Error('sem_correspondencia');
  const grouped = new Map();
  const events = new Map();
  for (const [hash, lead] of leads) {
    const {key,stage}=lead;
    if (stage < 3) continue;
    if (!ads.has(key)) throw Error('atribuicao');
    if (memory) memory.state.leads[hash] = {doctor,key,stage:stage>=6?6:3,saved:true,...mergeDates(lead)};
    const { date, ad_id } = ads.get(key);
    const item = grouped.get(key) || { date, ad_id, qualified: 0, scheduled: 0 };
    item.qualified++;
    if (stage >= 6) item.scheduled++;
    grouped.set(key,item);
    for (const metric of ['qualified','scheduled']) {
      const when=lead[metric+'At'];
      if (!when || when<date || when>model.snapshot?.today) continue;
      const eventKey=when+'|'+ad_id;
      const event=events.get(eventKey) ?? {date:when,ad_id,qualified:0,scheduled:0};
      event[metric]++;
      events.set(eventKey,event);
    }
  }
  return { rows: [...grouped.values()], events:[...events.values()], audit };
}


export function openHistory(state, secret) {
  if (state?.v!==1 || !state.leads || !state.checked || !secret || secret.length<32) throw Error('arquivo');
  const hash=(...parts)=>createHmac('sha256',secret).update(JSON.stringify(parts)).digest('hex');
  const marker=hash('medclinic-history-v1');
  if ((state.marker || Object.keys(state.leads).length) && state.marker!==marker) throw Error('chave');
  state.marker=marker;
  return {state,hash};
}

// A linha do tempo pode conter também atividades do contato, inclusive em outro funil.
export function milestones(deal, events) {
  let dates={};
  let peak=-1;
  for (const {category,body,date} of events) {
    if (!body || (body.origin?.id ?? body.origin_id)!==deal.origin_id ||
        !Number.isFinite(Date.parse(date)) || Date.parse(date)<Date.parse(deal.created_at)) continue;
    if (category!=='DEAL_UPDATE_STAGE' && category!=='LEAD_CREATE') continue;
    const change=category==='DEAL_UPDATE_STAGE';
    const stage=stageLabels.indexOf(normal(change?body.new_stage_label:body.stage_label));
    // A saída de uma etapa prova a passagem, mas não a data de chegada.
    peak=Math.max(peak,stage,change?stageLabels.indexOf(normal(body.old_stage_label)):-1);
    if (stage>=3) {
      const day=dateInTimeZone(new Date(date),'America/Sao_Paulo');
      dates=mergeDates(dates,{qualifiedAt:day,scheduledAt:stage>=6?day:null});
    }
  }
  return {peak,dates};
}

export function highestStage(deal,events) { return milestones(deal,events).peak; }

async function recover(get,doctor,deals,memory) {
  let scanned=0,recovered=0;
  for (const d of deals) {
    const f=d.fields;
    if (!f?.id_do_anuncio || !f.id_da_campanha || !f.id_do_conjunto_de_anuncios || !d.contact?.id) continue;

    const key=memory.hash('deal',doctor,d.id);
    const stamp=memory.hash(d.updated_stage_at,d.updated_at,d.stage_id,d.contact.id,d.created_at);
    const prev=memory.state.checked[key];
    if (prev?.dates && prev.stamp===stamp) { d.historyStage=prev.peak; d.historyDates=prev.dates; continue; }
    if (!/^[a-f0-9-]{36}$/i.test(d.id)) throw Error('negocio');
    if (scanned++) await pause(145);
    const events=await pages(get,'v2/deals/'+d.id+'/history');
    const {peak,dates}=milestones(d,events);
    d.historyDates=mergeDates(prev?.dates,dates);
    d.historyStage=Math.max(prev?.peak??-1,peak);
    if (d.historyStage>=3 && stageLabels.indexOf(normal(d.stage))<3) recovered++;
    memory.state.checked[key]={stamp,dates:d.historyDates,peak:d.historyStage>=6?6:d.historyStage>=3?3:-1};
  }
  console.log(doctor,{scanned,recovered});
}

export async function collectClint(get, model, memory) {
  const origins = await pages(get, 'v1/origins');
  const rows = [], events = [];
  for (const [doctor, id] of Object.entries(funnels)) {
    const origin = origins.find(o => o.id === id);
    const deals = await pages(get,'v1/deals?origin_id=' + id);
    await recover(get,doctor,deals,memory);
    const data = aggregate(model,doctor,origin,deals,memory);
    rows.push(...data.rows);
    events.push(...data.events);
    console.log(doctor, data.audit);
  }
  return { since:start, until:model.snapshot.today, generated_at:new Date().toISOString(), rows, events };
}
