import {preview} from 'vite';

export default async function startB2Preview() {
  const server = await preview({
    configFile:'b2-admin-local.vite.ts',
    preview:{host:'127.0.0.1',port:0,strictPort:true},
  });
  process.env.B2_DISPOSABLE_ORIGIN = 'http://127.0.0.1:' + server.httpServer.address().port;
  return async () => {
    server.httpServer.closeAllConnections();
    await server.close();
  };
}
