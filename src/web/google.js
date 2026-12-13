import {h, clear} from './dom.js';
import {fmtBRL, fmtInt, fmtDec} from './shared/format.js';
import {formatDateTimeBR} from './shared/dates.js';

const doctors = new Map([
  ['20706809674','Dr. Ailton'],
  ['22653305722','Dr. Ailton'], ['24453230280','Dra. Taísa'],
  ['24202481670','Dra. Taísa'], ['24465669551','Dra. Taísa'],
]);
function totals(rows) {
  return rows.reduce((t,{metrics:m}) => ({
    spend:t.spend+Number(m.costMicros || 0)/1e6, clicks:t.clicks+Number(m.clicks || 0),
    conversions:t.conversions+Number(m.conversions || 0)
  }),{spend:0,clicks:0,conversions:0});
}
function table(labels, rows, foot) {
  const cell = (tag, v, i) => h(tag, {class: i ? 'num' : null, scope: tag === 'th' && !i ? 'row' : null}, v);
  return h('div',{class:'tbl-wrap tbl-plain'},h('table',{class:'dt'},
    h('thead',null,h('tr',null,labels.map((v,i)=>h('th',{class:i?'num':null, scope:'col'},v)))),
    h('tbody',null,rows.map(values=>h('tr',null,values.map((v,i)=>cell(i?'td':'th',v,i))))),
    foot ? h('tfoot',null,h('tr',null,foot.map((v,i)=>cell(i?'td':'th',v,i)))) : null));
}
export function renderGoogle(main, data, range, step) {
  clear(main);
  if (!data || !Array.isArray(data.sheetLeads)) {
    main.append(h('p', {class:'notice'}, 'Aguardando coleta do Google Ads e da planilha de contatos.'));
    return;
  }
  if (range.empty || range.since < data.since || range.until > data.until) {
    main.append(h('div', {class:'notice notice-warn'}, 'Selecione um período dentro da cobertura do Google Ads: '+data.since.split('-').reverse().join('/')+' a '+data.until.split('-').reverse().join('/')+'.'));
    return;
  }
  const rows = data.accounts.flatMap(account => account.daily)
    .filter(row => row.segments.date >= range.since && row.segments.date <= range.until);
  const grid = h('div', {class:'grid google-doctors'});
  for (const name of ['Dr. Ailton', 'Dra. Taísa']) {
    const metrics = totals(rows.filter(row => doctors.get(row.campaign.id) === name));
    const {spend, clicks} = metrics;
    const conversions = data.sheetLeads.filter(r => r.doctor === name && r.date >= range.since && r.date <= range.until).reduce((n,r) => n+r.count, 0);
    const costPerConversion = fmtBRL(conversions ? spend / conversions : null);
    const cpc = fmtBRL(clicks ? spend / clicks : null);
    grid.append(h('section', {class:'card', 'aria-label':name},
      h('h2', {class:'sec-title'}, name),
      h('div', {class:'funnel'},
        step({label:'Valor gasto', value:fmtBRL(spend), tone:'hl-gasto'}),
        step({label:'Conversões', value:Number.isInteger(conversions) ? fmtInt(conversions) : fmtDec(conversions),
          tone:'hl-conv', secs:[['Custo por conversão', costPerConversion]]}),
        step({label:'Cliques', value:fmtInt(clicks), secs:[['CPC', cpc]]}))));
  }
  main.append(grid, h('p', {class:'note'}, 'Conversões: contatos registrados na planilha com origem Google Ads. CPA: gasto do médico dividido por esses contatos. Última coleta em '+formatDateTimeBR(data.collectedAt)+'.'));
  if (rows.some(row => !doctors.has(row.campaign.id))) {
    main.append(h('p',{class:'note'},'Há campanhas sem médico identificado fora destes cartões.'));
  }
}

export function combinedSpend(data,range,metaRows,metaSpend) {
  if (!data || range.empty || range.since<data.since || range.until>data.until) return null;
  const googleRows=data.accounts.flatMap(a=>a.daily).filter(r=>r.segments.date>=range.since && r.segments.date<=range.until);
  const groups=[['ailton','Dr. Ailton'],['taisa','Dra. Taísa'],[null,'Sem classificação']];
  const body=groups.map(([key,label])=>{
    const meta=metaSpend(metaRows.filter(r=>key?r.doctor===key:!['ailton','taisa'].includes(r.doctor)).reduce((sum,r)=>sum+r.spend_cents,0));
    const google=totals(googleRows.filter(r=>(doctors.get(r.campaign.id)||'Sem classificação')===label)).spend;
    return [label,fmtBRL(meta),fmtBRL(google),fmtBRL(meta+google)];
  });
  const meta=metaSpend(metaRows.reduce((sum,r)=>sum+r.spend_cents,0));
  const google=totals(googleRows).spend;
  return [h('h2',{class:'sec-title'},'Investimento por médico e canal'),
    h('section',{class:'card card-flush'},
      table(['Médico','Meta Ads','Google Ads','Total'],body,['Total',fmtBRL(meta),fmtBRL(google),fmtBRL(meta+google)]),
      h('p',{class:'note'},'Meta Ads com o mesmo ajuste de imposto do restante do painel; Google Ads sempre pelo valor gasto.'))];
}

/** Gasto Google por médico no período (null se fora da cobertura da coleta Google). */
export function googleSpendByDoctor(data, range) {
  if (!data || range.empty || range.since < data.since || range.until > data.until) return null;
  const rows = data.accounts.flatMap(a => a.daily).filter(r => r.segments.date >= range.since && r.segments.date <= range.until);
  const out = { 'Dr. Ailton': 0, 'Dra. Taísa': 0, other: 0, total: totals(rows).spend };
  for (const r of rows) {
    const name = doctors.get(r.campaign.id);
    const v = Number(r.metrics.costMicros || 0) / 1e6;
    if (name) out[name] += v; else out.other += v;
  }
  return out;
}
