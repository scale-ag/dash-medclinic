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
    const x = await get(path + (path.includes('?') ? '&' : '?') + 'limit=100&page=' + page);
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
export function aggregate(model, doctor, origin, deals) {
  if (origin?.id !== funnels[doctor] || !deals.length) throw Error('origem');
  const stages = new Map(origin.stages.map(s => [s.id,stageLabels.indexOf(normal(s.label))]));
  const ads = new Map(model.rows.filter(r => r.doctor === doctor && r.category === 'whatsapp')
    .map(r => [r.date+'|'+r.ad_id, r]));
  const leads = new Map();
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
    const previous = leads.get(d.contact.id);
    const time = Date.parse(d.created_at);
    // Um contato por médico, atribuído à primeira entrada paga conciliada.
    const first = !previous || previous.time > time ? { key, time } : previous;
    leads.set(d.contact.id, { ...first, stage: Math.max(previous?.stage ?? -1,stage) });
  }
  if (!leads.size) throw Error('sem_correspondencia');
  const grouped = new Map();
  for (const { key, stage } of leads.values()) {
    if (stage < 3) continue;
    const { date, ad_id } = ads.get(key);
    const item = grouped.get(key) || { date, ad_id, qualified: 0, scheduled: 0 };
    item.qualified++;
    if (stage >= 6) item.scheduled++;
    grouped.set(key,item);
  }
  return { rows: [...grouped.values()], audit };
}

export async function collectClint(get, model) {
  const origins = await pages(get, 'origins');
  const rows = [];
  for (const [doctor, id] of Object.entries(funnels)) {
    const origin = origins.find(o => o.id === id);
    const deals = await pages(get,'deals?origin_id=' + id);
    const data = aggregate(model,doctor,origin,deals);
    rows.push(...data.rows);
    console.log(doctor, data.audit);
  }
  return { since:start, until:model.snapshot.today, generated_at:new Date().toISOString(), rows };
}
