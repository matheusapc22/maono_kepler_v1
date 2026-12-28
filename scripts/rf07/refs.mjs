import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { TARGET, checkEnvironment, requireCondition as check } from '../project-save-worker/operator-lib.mjs';

export const product = '6acd06e23979733651df97b72bfd72fb57d5d1a5';
export const ttl = 4 * 60 * 60 * 1000;
const env = process.env;

export async function verifyRefs() {
  const workflow = TARGET.repository + '/.github/workflows/project-trash-release.yml@refs/heads/main';
  check(env.GITHUB_EVENT_NAME === 'workflow_dispatch' && env.GITHUB_WORKFLOW_REF === workflow &&
    env.GITHUB_REF === 'refs/heads/main' && env.GITHUB_REPOSITORY === TARGET.repository &&
    env.GITHUB_ACTOR === TARGET.owner && env.GITHUB_TRIGGERING_ACTOR === TARGET.owner &&
    env.GITHUB_RUN_ATTEMPT === '1', 'RF07_DISPATCH');
  check(['inspect', 'protect', 'move', 'pause'].includes(env.MODE), 'RF07_MODE');
  if (env.MODE === 'move') {
    const at = Date.parse(env.ISOLATED_AT);
    check(Number.isFinite(at) && new Date(at).toISOString().replace('.000Z','Z') === env.ISOLATED_AT &&
      Date.now() >= at + ttl, 'RF07_TEMPORARY_LINK_WINDOW');
  } else check(!env.ISOLATED_AT, 'RF07_UNEXPECTED_TIMESTAMP');
  await checkEnvironment(env.GH_READ);
  for (const [branch, sha, cwd] of [['main',env.GITHUB_SHA,'.'], ['mano_kepler_v1',product,'.tmp/product']]) {
    check(/^[a-f0-9]{40}$/.test(sha) &&
      execFileSync('git',['rev-parse','HEAD'],{cwd, encoding:'utf8'}).trim() === sha, 'RF07_LOCAL_REF');
    const res = await fetch('https://api.github.com/repos/' + TARGET.repository + '/git/ref/heads/' + branch, {
      headers: { Authorization: 'Bearer ' + env.GH_READ, Accept:'application/vnd.github+json' },
      redirect: 'error', signal: AbortSignal.timeout(15000)
    });
    check(res.ok && (await res.json()).object?.sha === sha, 'RF07_HEAD_DRIFT');
  }
}

if (pathToFileURL(process.argv[1]).href === import.meta.url) await verifyRefs();
