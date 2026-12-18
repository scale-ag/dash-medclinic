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
      Object.keys(data).sort().join() !== 'generated_at,rows,since,until') return false;
  const ads = new Set(model.rows.filter(r=>r.category==='whatsapp').map(r=>r.date+'|'+r.ad_id));
  return data.rows.every(r=>r && Object.keys(r).sort().join()==='ad_id,date,qualified,scheduled'
    && isIsoDate(r.date) && r.date>=data.since && r.date<=data.until && typeof r.ad_id==='string'
    && /^\d+$/.test(r.ad_id) && ads.delete(r.date+'|'+r.ad_id)
    && Number.isSafeInteger(r.qualified) && Number.isSafeInteger(r.scheduled)
    && r.qualified>=r.scheduled && r.scheduled>=0);
}

export function bindClint(model, data) {
  if (!validClint(data,model)) return null;
  const byAd = new Map(data.rows.map(r=>[r.date+'|'+r.ad_id,r]));
  for (const r of model.rows) {
    if (r.category!=='whatsapp' || r.date<data.since || r.date>data.until || !model.coveredDates.has(r.date)) continue;
    const record = byAd.get(r.date+'|'+r.ad_id);
    r.crm = { qualified:record?.qualified ?? 0, scheduled:record?.scheduled ?? 0 };
  }
  return data;
}

export function crmMetrics(rows, tax, covered=false) {
  let cents=0, qualified=0, scheduled=0;
  for (const r of rows) {
    if (!r.crm) continue;
    covered=true;
    cents+=r.spend_cents;
    qualified+=r.crm.qualified;
    scheduled+=r.crm.scheduled;
  }
  if (!covered) return { crmSpend:null, qualified:null, cpql:null, scheduled:null, cpa:null };
  const crmSpend=spendBRL(cents,tax);
  return { crmSpend,qualified,cpql:ratio(crmSpend,qualified),scheduled,cpa:ratio(crmSpend,scheduled) };
}

// As datas do seletor não limitam o histórico. Mantém o médico e os filtros de mídia.
export function crmHistory(doctorRows, selection, coverage, tax) {
  const range={since:coverage.since,until:coverage.until};
  return crmMetrics(filterRows(doctorRows,{...selection,range}),tax,true);
}
