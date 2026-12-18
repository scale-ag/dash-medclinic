import { filterRows } from './model.js';
import { ratio, spendBRL } from './metrics.js';
import { isIsoDate } from './dates.js';

export const crmColumns = [
  ['qualified', 'Leads qualificados', 'leads_qualificados_clint'],
  ['cpql', 'Custo por lead qualificado', 'custo_por_lead_qualificado_brl'],
  ['scheduled', 'Agendamentos', 'agendamentos_clint'],
  ['cpa', 'Custo por agendamento', 'custo_por_agendamento_brl'],
];

// Chaves do CRM, nomes, telefones e dados de contato são proibidos na saída.
export function validClint(data, model) {
  if (!data || !isIsoDate(data.since) || !isIsoDate(data.until) || data.until < data.since ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(data.generated_at) || !Number.isFinite(Date.parse(data.generated_at)) || !Array.isArray(data.rows) ||
      Object.keys(data).sort().join() !== (Array.isArray(data.events)?'events,generated_at,rows,since,until':'generated_at,rows,since,until')) return false;
  const ads = new Set(model.rows.filter(r=>r.category==='whatsapp').map(r=>r.date+'|'+r.ad_id));
  const valid=r=>r && Object.keys(r).sort().join()==='ad_id,date,qualified,scheduled'
    && isIsoDate(r.date) && r.date>=data.since && r.date<=data.until && typeof r.ad_id==='string'
    && /^\d+$/.test(r.ad_id) && Number.isSafeInteger(r.qualified) && Number.isSafeInteger(r.scheduled)
    && r.qualified>=0 && r.scheduled>=0;
  const totals=new Map(), seen=new Set();
  for (const r of data.rows) {
    if (!valid(r) || r.qualified<r.scheduled || !ads.delete(r.date+'|'+r.ad_id)) return false;
    const t=totals.get(r.ad_id) || {qualified:0,scheduled:0};
    t.qualified+=r.qualified; t.scheduled+=r.scheduled;
    totals.set(r.ad_id,t);
  }
  for (const r of data.events || []) {
    if (!valid(r)) return false;
    const t=totals.get(r.ad_id),key=r.date+'|'+r.ad_id;
    if (!t || seen.has(key) || r.qualified>t.qualified || r.scheduled>t.scheduled) return false;
    t.qualified-=r.qualified; t.scheduled-=r.scheduled;
    seen.add(key);
  }
  return true;
}

export function bindClint(model, data) {
  if (!validClint(data,model)) return null;
  const byAd = new Map(data.rows.map(r=>[r.date+'|'+r.ad_id,r]));
  const events=new Map((data.events || []).map(r=>[r.date+'|'+r.ad_id,r]));
  const ads=new Map();
  const counts=r=>({qualified:r?.qualified??0,scheduled:r?.scheduled??0});
  model.crmOnly=[];
  for (const r of model.rows) {
    if (r.category!=='whatsapp') continue;
    delete r.crm; delete r.crmEntry; delete r.crmEvent;
    const key=r.date+'|'+r.ad_id;
    if (byAd.has(key)) ads.set(r.ad_id,r);
    if (r.date<data.since || r.date>data.until || !model.coveredDates.has(r.date)) continue;
    r.crmEntry=counts(byAd.get(key));
    if (data.events) r.crmEvent=counts(events.get(key));
    r.crm=r.crmEvent || r.crmEntry;
    events.delete(key);
  }
  // Uma conversão tardia continua vinculada ao anúncio mesmo sem entrega naquele dia.
  for (const event of events.values()) {
    if (!model.coveredDates.has(event.date)) continue;
    model.crmOnly.push({...ads.get(event.ad_id),date:event.date,spend_cents:0,impressions:0,
      link_clicks:0,conversations:0,follows:0,crmEntry:counts(),crmEvent:counts(event),crm:counts(event)});
  }
  return data;
}

export function crmMetrics(rows, tax, covered=false, basis='crm') {
  let cents=0, qualified=0, scheduled=0;
  for (const r of rows) {
    const record=r[basis] ?? (basis==='crmEntry'?r.crm:null);
    if (!record) continue;
    covered=true;
    cents+=r.spend_cents;
    qualified+=record.qualified;
    scheduled+=record.scheduled;
  }
  if (!covered) return { crmSpend:null, qualified:null, cpql:null, scheduled:null, cpa:null };
  const crmSpend=spendBRL(cents,tax);
  return { crmSpend,qualified,cpql:ratio(crmSpend,qualified),scheduled,cpa:ratio(crmSpend,scheduled) };
}

// As datas do seletor não limitam o histórico. Mantém o médico e os filtros de mídia.
export function crmHistory(doctorRows, selection, coverage, tax) {
  const range={since:coverage.since,until:coverage.until};
  return crmMetrics(filterRows(doctorRows,{...selection,range}),tax,true,'crmEntry');
}
