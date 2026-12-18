import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { publicManifest } from '../scripts/acceptance/registry.mjs';

const source = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const workflow = source('.github/workflows/production-acceptance-operator.yml');
const job = name => workflow.split('\n  ' + name + ':\n')[1].split(/^  [\w-]+:$/m)[0];
const validate = job('validate');
const inspect = job('central-337-inspect');
const [setup, read] = inspect.split('      - name: Inspect only the approved Central 337 organization\n');
const contains = (text, expected) => assert.ok(text.includes(expected), expected);

test('#337 registers only a read-only preflight and excludes the generic executor', () => {
  const m = publicManifest('central-337-diagnostic');
  assert.equal(m.version, 1);
  assert.equal(m.mutationMode, 'read_only');
  assert.equal(m.preflightOnly, true);
  assert.equal(m.requiresBrowser, false);
  assert.deepEqual(m.requiredProfiles, []);
  assert.deepEqual(m.managedFlags, {});
  contains(validate, "publicManifest('central-337-diagnostic')");
  contains(setup, "if: github.event_name == 'workflow_dispatch' && inputs.suite == 'central-337-diagnostic' && inputs.mode == 'preflight'\n");
  contains(setup, 'needs: validate');
  contains(setup, 'environment: production-acceptance');
  assert.match(job('protected'), /^    if: .* && inputs\.suite != 'central-337-diagnostic'$/m);
  const operator = source('scripts/acceptance/operator.mjs');
  contains(operator.split('env.MAONO_ACCEPTANCE_CLOUDFLARE_API_TOKEN')[0], 'if (manifest.preflightOnly) return 1;');
});

test('#337 binds the reviewer to a first dispatch, one organization and two checked revisions', () => {
  contains(validate, 'test "$ACTOR" = "$OWNER"');
  contains(validate, 'preflight) test "$CONFIRMATION" = "PREPARE_PRODUCTION_ACCEPTANCE"');
  const gate = validate.split('if [[ "$SUITE" = "central-337-diagnostic" ]]; then')[1].split('\n          fi')[0];
  for (const rule of [
    'test "$MODE" = "preflight"', 'test "$GITHUB_REF" = "refs/heads/main"',
    'test "$GITHUB_REPOSITORY" = "matheusapc22/maono_kepler_v1"', 'test "$GITHUB_RUN_ATTEMPT" = 1',
    'test "${RUNNER_DEBUG:-0}" != 1', '[[ "$EXPECTED_PRODUCT_SHA" =~ ^[0-9a-f]{40}$ ]]',
    'test -z "$QA_USER_IDS$CC03_WINDOW$CC07_PLAN$PROJECT_SLUG"', '! "$ORG_ID" =~ ^(6|9|10|19|20)$',
  ]) contains(gate, rule);
  contains(setup, 'ref: ${{ github.sha }}');
  contains(setup, 'persist-credentials: false');
  contains(setup, 'test "$GITHUB_WORKFLOW_SHA" = "$GITHUB_SHA"');
  contains(setup, 'test "$VALIDATED_RELEASE_SHA" = "$EXPECTED_PRODUCT_SHA"');
  contains(setup, '/branches/main" --jq .commit.sha)" = "$GITHUB_SHA"');
  contains(setup, '/branches/$PRODUCT_BRANCH" --jq .commit.sha)" = "$VALIDATED_RELEASE_SHA"');
  contains(read, 'ORG_ID: ${{ inputs.organization_id }}');
});

test('#337 exposes exactly three fixed readers only in the final protected step', () => {
  assert.doesNotMatch(validate + setup, /\bsecrets\s*[.\[:]|\$\{\{[^}]*\bsecrets\b/);
  assert.deepEqual(read.split('\n').filter(line => /\bsecrets\b/.test(line)).map(line => line.trim()).sort(), [
    'MAONO_337_D1_READ_TOKEN: ${{ secrets.MAONO_ACCEPTANCE_CC07_D1_READ_TOKEN }}',
    'MAONO_337_PAGES_READ_TOKEN: ${{ secrets.MAONO_ACCEPTANCE_CLOUDFLARE_PAGES_READ_TOKEN }}',
    'MAONO_337_WORKER_READ_TOKEN: ${{ secrets.MAONO_337_WORKER_READ_TOKEN }}',
  ]);
  assert.doesNotMatch(workflow.replace(read, ''), /MAONO_337_WORKER_READ_TOKEN/);
  assert.doesNotMatch(read, /github\.token|GH_TOKEN|CLOUDFLARE_API_TOKEN|CC07_WORKER_TOKEN|BINDING_TOKEN|QA_CREDENTIALS|operator\.mjs|wrangler|^      - /m);
  contains(read, "getSuite('central-337-diagnostic').run(process.env, fetch)");
  contains(read, "if (report.collection.status !== 'COMPLETE') process.exitCode = 1;");
  contains(read, "if (report.shutdown.status === 'INCONCLUSIVE')");
  contains(read, "report.queueStatus ?? 'UNKNOWN'");
  contains(read, '::warning::Desligamento sem comprovação');
  assert.ok(read.indexOf('appendFileSync(process.env.GITHUB_STEP_SUMMARY') < read.indexOf('process.exitCode'));
  assert.equal(read.match(/process\.exitCode/g)?.length, 1);
});
