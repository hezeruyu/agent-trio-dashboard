import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

export function mockHome(entry) {
  const mock = pathToFileURL(join(import.meta.dirname,'route-mocks.mjs')).href;
  const home = mkdtempSync(join(tmpdir(), 'Trio 联调 '));

  for (const name of ['codex','agy']) writeFileSync(join(home,name+(process.platform==='win32'?'.exe':'')), '');
  for (const d of ['resources/glm','resources/config/provider','.zcode/v2']) mkdirSync(join(home,d),{recursive:true});
  const fake = join(home,'resources/glm/zcode.cjs');
  copyFileSync(join(import.meta.dirname,'route-fixture.cjs'),fake);
  writeFileSync(join(home,'resources/config/provider/zcode-builtin.json'),'{}');
  writeFileSync(join(home,'.zcode/v2/provider_config.json'),JSON.stringify({config:{
    providerConfigRules:{providerRules:[{providerId:'mock', config:{modelOrder:['offline']}}]},
  }}));
  const dir = join(home,'live');
  const env = {PATH:home,HOME:home,USERPROFILE:home,TEMP:home,TMP:home,LOCALAPPDATA:home,APPDATA:home,
    ...(process.env.SystemRoot && {SystemRoot:process.env.SystemRoot}), CODEX_HOME:home,
    ZCODE_INSTALL_DIR:home, AGENT_TRIO_DASHBOARD_DIR:dir, AGENT_TRIO_MONITOR:'1',
    FAKE_CLI:fake, MOCK_IMPORT:mock, AGENT_TRIO_ENTRY:entry,
    NODE_OPTIONS:'--import='+mock};
  return {home,dir,env,dispose:()=>rmSync(home,{recursive:true,force:true,maxRetries:3})};
}
