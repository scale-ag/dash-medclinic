import { readFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { writeJsonAtomic } from '../src/node/snapshot.js';
import { withHistory } from '../src/node/history-store.js';
import { collectClint } from '../src/node/clint.js';
import { validClint } from '../src/shared/clint.js';
import { buildModel } from '../src/shared/model.js';

const file = 'dist/data/clint.json';
const read = async name => JSON.parse(await readFile('dist/data/'+name+'.json','utf8'));
const token = process.env.CLINT_API_TOKEN?.trim();
async function get(path) {
  const res = await fetch('https://api.clint.digital/'+path, {
    headers:{ 'api-token':token }, signal:AbortSignal.timeout(20000), redirect:'error',
  });
  if (!res.ok) throw Error('HTTP '+res.status);
  return res.json();
}

let model;
try {
  if (!token) throw Error('credencial');
  model = buildModel(await read('snapshot'),(await read('config')).campaign_map);
  const data=await withHistory(async memory=>{
    for (let i=0; i<3; i++) {
      try {
        const next=await collectClint(get,model,memory);
        if (!validClint(next,model)) throw Error('estrutura');
        return next;
      } catch (err) {
        if (i===2) throw err;
        await wait(err.message==='HTTP 429'?61000:3000*(i+1));
      }
    }
  });
  await writeJsonAtomic(file,data);
  console.log('Clint agregada com sucesso.');
} catch (err) {
  // Não imprimir corpos, identificadores do CRM ou detalhes de rede.
  const safe = /^(HTTP [0-9]{3}|credencial|chave|arquivo|atribuicao|origem|etapa|sem_correspondencia|pagina|contagem|incompleta|limite|repeticao)$/.test(err.message);
  console.error('Falha na coleta Clint:',safe ? err.message : 'verifique a conexão e o formato da resposta');
  // Não inventar resultados se houver indisponibilidade. Reusar só agregados validados.
  try {
    const res=await fetch('https://scale-ag.github.io/dash-medclinic/data/clint.json',{
      redirect:'error', signal:AbortSignal.timeout(15000), cache:'no-store',
    });
    if (!res.ok) throw Error();
    const old=await res.json();
    if (!model || !validClint(old,model) || old.until>model.snapshot.today) throw Error();
    await writeJsonAtomic(file,old);
    console.warn('::warning::Mantida coleta anterior da Clint com data original.');
  } catch {
    console.warn('::warning::Clint indisponível. Publicação apenas dos demais indicadores.');
  }
}
