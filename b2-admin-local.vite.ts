// Local-only focused preview: real route/guards, editor, providers and styles.
// Omit unrelated Kepler cloud auth and Redux map bootstrap from this constrained build.
import {defineConfig, mergeConfig} from 'vite';
import base from './vite.config';
export default defineConfig(mergeConfig(base, {
  plugins:[{name:'local-admin-build',enforce:'pre',
    resolveId(id,from){
      if(from?.endsWith('/src/route-modules.ts') && id.startsWith('./pages/') && id!=='./pages/Admin') return '\0unused-route';
      if(from?.endsWith('/src/Routes.tsx') && id.endsWith('Kepler/cloud-providers')) return '\0unused-cloud';
      if(from?.endsWith('/src/main.tsx') && id==='./store') return '\0unused-store';
    },
    load(id){
      if(id==='\0unused-route')return 'export default function UnusedRoute(){return null}';
      if(id==='\0unused-cloud')return "export const DEFAULT_CLOUD_PROVIDER=''; export function getCloudProvider(){throw new Error('outside local admin scope')}";
      if(id==='\0unused-store')return "import {createStore} from 'redux';export default createStore((s={})=>s)";
    }
  }],
  build:{outDir:process.env.B2_BUILD_DIR}
}));
