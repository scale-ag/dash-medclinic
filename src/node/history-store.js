import {execFileSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openHistory} from './clint.js';

const remote='git@github.com:scale-ag/medclinic-clint-history.git';
const host='github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl';

export async function withHistory(run) {
  const root=await mkdtemp(join(tmpdir(),'medclinic-'));
  try {
    const key=process.env.MEDCLINIC_HISTORY_SSH?.trim();
    if (!key) throw Error('chave');
    await writeFile(join(root,'key'),key+'\n',{mode:0o600});
    await writeFile(join(root,'hosts'),host+'\n');
    const git=(...args)=>execFileSync('git',args,{
      cwd:root,stdio:'pipe',timeout:60000,env:{
        PATH:process.env.PATH,HOME:root,GIT_TERMINAL_PROMPT:'0',
        GIT_SSH_COMMAND:`ssh -F /dev/null -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile="${root}/hosts" -i "${root}/key"`,
      },
    });
    git('clone','-q','--depth=1','--branch','main',remote,'history');
    const file=join(root,'history','history.json');
    const original=await readFile(file,'utf8');
    const memory=openHistory(JSON.parse(original), process.env.MEDCLINIC_HISTORY_HMAC?.trim());
    const data=await run(memory);
    const updated=JSON.stringify(memory.state)+'\n';
    if (updated!==original) {
      await writeFile(file,updated);
      git('-C','history','add','history.json');
      git('-C','history','-c','user.name=scale-ag','-c','user.email=scale-ag@users.noreply.github.com',
        'commit','-q','-m','Consolida etapas observadas');
      git('-C','history','push','origin','HEAD:main');
    }
    console.log('Histórico privado conferido.');
    return data;
  } finally {
    await rm(root,{recursive:true,force:true});
  }
}
