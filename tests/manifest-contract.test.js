// Manifest contract: manifest.yml, the code and the README agree with each other and
// with the product requirement. Forge only checks the manifest's syntax at deploy time;
// these checks catch the wiring mistakes that otherwise show up as a broken agent live:
// a handler that does not exist, a tool that the agent or the MCP server cannot call,
// an input the code never reads, or a scope that is declared but not explained.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
import * as handlers from '../src/index.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(path.join(root, file), 'utf8');
const manifest = yaml.load(read('manifest.yml'));
const modules = manifest.modules;

// The four tools named in the product requirement, in its order.
const REQUIRED_TOOLS = ['find-linked-work', 'check-blockers', 'recent-changes', 'generate-briefing'];
// Only generate-briefing writes (it creates or updates a Confluence page).
const WRITE_ACTIONS = new Set(['generate-briefing']);

const actions = modules.action;
const functions = modules.function;
const agent = modules['rovo:agent'][0];
const mcp = modules['rovo:mcp'][0];

test('there is exactly one agent and one MCP module', () => {
  assert.equal(modules['rovo:agent'].length, 1);
  assert.equal(modules['rovo:mcp'].length, 1);
});

test('the agent and the MCP server expose exactly the four required tools', () => {
  assert.deepEqual(agent.actions, REQUIRED_TOOLS);
  assert.deepEqual(mcp.tools, REQUIRED_TOOLS);
  assert.deepEqual(actions.map((action) => action.key).sort(), [...REQUIRED_TOOLS].sort());
});

test('module keys are unique within each module type', () => {
  for (const [type, list] of Object.entries(modules)) {
    const keys = list.map((item) => item.key);
    assert.equal(new Set(keys).size, keys.length, `${type} has duplicate keys`);
  }
});

test('every action points at a declared function, and every function handler is exported by src/index.js', () => {
  const functionKeys = new Set(functions.map((fn) => fn.key));
  for (const action of actions) {
    assert.ok(functionKeys.has(action.function), `${action.key} -> unknown function ${action.function}`);
  }
  for (const fn of functions) {
    const [file, exportName] = fn.handler.split('.');
    assert.equal(file, 'index', `${fn.key} handler must live in src/index.js`);
    assert.equal(typeof handlers[exportName], 'function', `${fn.handler} is not exported`);
  }
  // No function is declared without an action, or a UI module's resolver, using it.
  const resolvers = (manifest.modules['jira:issueContext'] || []).map((module) => module.resolver?.function);
  const used = new Set([...actions.map((action) => action.function), ...resolvers]);
  for (const fn of functions) assert.ok(used.has(fn.key), `function ${fn.key} is not used by any action or UI module`);
});

test('the epic card is a UI Kit issue context shown on epics only, with its resolver and resource declared', () => {
  const [card] = manifest.modules['jira:issueContext'];
  assert.equal(card.render, 'native');
  assert.deepEqual(card.displayConditions, { issueType: 'Epic' });
  assert.equal(functions.find((fn) => fn.key === card.resolver.function)?.handler, 'index.epicCard');
  const resource = manifest.resources.find((entry) => entry.key === card.resource);
  assert.equal(resource.path, 'src/frontend/epic-card.jsx');
});

test('read-only tools are GET and only generate-briefing writes', () => {
  for (const action of actions) {
    const expected = WRITE_ACTIONS.has(action.key) ? 'CREATE' : 'GET';
    assert.equal(action.actionVerb, expected, action.key);
  }
});

test('every declared input is read by the handler code, and required inputs are the documented ones', () => {
  const code = read('src/index.js');
  for (const action of actions) {
    for (const name of Object.keys(action.inputs || {})) {
      assert.match(code, new RegExp(`payload\\?\\.${name}\\b`), `${action.key} declares "${name}" but src/index.js never reads payload?.${name}`);
    }
    assert.equal(action.inputs.milestone?.required, true, `${action.key} must require milestone`);
  }
  // Publishing needs a space key (the explicit-intent gate).
  assert.equal(actions.find((action) => action.key === 'generate-briefing').inputs.spaceKey.required, true);
});

test('every action and input has a description the agent can use', () => {
  for (const action of actions) {
    assert.ok(String(action.description || '').trim().length > 20, `${action.key} needs a description`);
    for (const [name, input] of Object.entries(action.inputs || {})) {
      assert.ok(String(input.description || '').trim(), `${action.key}.${name} needs a description`);
    }
  }
});

test('the agent prompt resource resolves to a file, and the prompt names every tool', () => {
  // The prompt is written as resource:<resource key>;<path inside the resource>.
  const [, resourceKey, resourceRef] = /^resource:([^;]+);(.+)$/.exec(agent.prompt) || [];
  assert.ok(resourceKey && resourceRef, `unexpected prompt reference: ${agent.prompt}`);
  const resource = manifest.resources.find((item) => item.key === resourceKey);
  assert.ok(resource, `prompt resource ${resourceKey} is not declared`);
  const promptFile = path.join(resource.path, resourceRef);
  assert.ok(existsSync(path.join(root, promptFile)), `${promptFile} does not exist`);
  const prompt = read(promptFile);
  for (const action of actions) {
    assert.ok(prompt.includes(action.key) || prompt.includes(action.name), `the prompt does not mention ${action.key} (${action.name})`);
  }
});

test('every declared scope is explained in the README scopes table, and the table lists no extra scope', () => {
  const declared = [...manifest.permissions.scopes].sort();
  const readme = read('README.md');
  const table = readme.slice(readme.indexOf('| Scope | Why |'));
  const documented = [...table.matchAll(/^\| `([a-z][a-z:.-]*:[a-z:.-]+)` \|/gm)].map((match) => match[1]).sort();
  assert.deepEqual(documented, declared);
});

test('no scope that only an app-level call would need is declared (the app acts as the user)', () => {
  // Forge's read:app-system-token style scopes, or write scopes beyond the briefing page and the
  // one Jira link to it, would mean a call that does not run as the signed-in user.
  const writes = manifest.permissions.scopes.filter((scope) => scope.startsWith('write:')).sort();
  assert.deepEqual(writes, ['write:jira-work', 'write:page:confluence']);
});

test('the only Jira write in src/ is the remote link from the epic to the briefing page', () => {
  // write:jira-work allows much more than a link, so the code is held to that one call.
  const code = read('src/services/atlassian.js');
  const jiraCalls = [...code.matchAll(/requestJira\(([^;]+?)\);/gs)].map((match) => match[1]);
  const writing = jiraCalls.filter((call) => /method:\s*'(?:POST|PUT|DELETE|PATCH)'/.test(call));
  assert.equal(writing.length, 1);
  assert.ok(writing[0].includes('/rest/api/3/issue/${String(issueKey)}/remotelink'), writing[0]);
  assert.match(writing[0], /method: 'POST'/);
});
