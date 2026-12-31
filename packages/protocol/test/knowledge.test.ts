import { describe, expect, test } from 'vitest';
import { evidenceOf, findSecret, observationSchema, repositoryName } from '../src/agent.js';

const valid = { eventId: '3f0c1c1e-6d0b-4a49-9a39-0c5f3c1f2a11', content: 'The refund API is frozen until Friday.', kind: 'constraint', confidence: 'reported' };
const accepts = (change: object) => observationSchema.safeParse({ ...valid, ...change }).success;

test('a short report needs little', () => {
  expect(observationSchema.parse(valid)).toMatchObject({ scope: { repositories: [], services: [], branches: [], environments: [] }, references: [], supersedes: [] });
});

test.each([
  ['too long', { content: 'x'.repeat(2_001) }],
  ['too many lines', { content: 'x\n'.repeat(31) + 'x' }],
  ['a diff', { content: 'I changed this:\ndiff --git a/x b/x\nindex 83db48f..bf26995 100644' }],
  ['part of a diff', { content: '@@ -1,4 +1,4 @@\n-old\n+new' }],
  ['a transcript', { content: 'User: hello\nAssistant: hi\nUser: fix it' }],
  ['a diff without line numbers', { content: '--- a/x.ts\n+++ b/x.ts\nold and new' }],
  ['lines in the old Mac way', { content: 'x\r'.repeat(31) + 'x' }],
  ['hidden text', { content: `Hello${String.fromCodePoint(0xe0041)}` }],
  ['text that changes direction', { content: 'a\u202Eb' }],
  ['a year no database knows', { observedAt: '0000-01-01T00:00:00Z' }],
  ['control characters', { content: 'x\u0000y' }],
  ['empty', { content: '  ' }],
  ['another kind', { kind: 'rumour' }],
  ['no UUID', { eventId: '1' }],
  ['several lines in a name', { scope: { branches: ['a\nb'] } }],
  ['a source without a time', { references: [{ type: 'external', system: 'linear', id: 'PAY-1', visibility: 'project' }] }],
  ['a source without visibility', { references: [{ type: 'external', system: 'linear', id: 'PAY-1', asOf: '2026-12-26T10:00:00Z' }] }],
  ['a link that is not HTTPS', { references: [{ type: 'external', system: 'x', id: '1', asOf: '2026-12-26T10:00:00Z', visibility: 'project', url: 'javascript:alert(1)' }] }],
  ['copied content of a source', { references: Array.from({ length: 11 }, () => ({ type: 'statement' })) }],
])('refuses %s', (_, change) => expect(accepts(change)).toBe(false));

test.each([{ content: 'Line one\nLine two' }, { content: 'User: the role that signs in. Assistant: the helper.' }, { content: 'Größe 📦 naïve' }, { content: '👩‍💻 می‌خواهم' }])(
  'accepts %j', (change) => expect(accepts(change)).toBe(true));

test('what the reporter calls verified is still only reported', () => {
  expect(evidenceOf({ kind: 'fact', confidence: 'verified' })).toBe('reported');
  expect(evidenceOf({ kind: 'fact', confidence: 'inferred' })).toBe('inferred');
  expect(evidenceOf({ kind: 'hypothesis', confidence: 'verified' })).toBe('inferred');
});

test.each([
  'github.com/Acme/Web', 'https://github.com/acme/web.git', 'https://user:pw@github.com/acme/web', 'git@github.com:acme/web.git',
  'ssh://git@github.com:22/acme/web.git', 'https://github.com:443/acme/web', 'git://github.com/acme/web/', 'https://github.com/acme/web?x=1#y', '  github.com//acme/web ',
])('%s is github.com/acme/web', (address) => expect(repositoryName(address)).toBe('github.com/acme/web'));

test('a numeric owner is not a port', () => expect(repositoryName('git@github.com:123/web.git')).toBe('github.com/123/web'));

describe('secrets', () => {
  // Put together here, so that no scanner mistakes this file for a leak.
  const join = (...parts: string[]) => parts.join('');
  test.each([
    join('-----BEGIN RSA ', 'PRIVATE KEY-----'), join('gh', 'p_', 'a1B2'.repeat(9)), join('sk-', 'ant-', 'a1B2'.repeat(9)), join('AK', 'IA', 'A1B2C3D4E5F6G7H8'),
    join('tb', 'a_', 'a1B2'.repeat(10)), join('tb', 's_', 'a1B2'.repeat(10)), join('ey', 'JhbGciOiJIUzI1NiJ9', '.eyJzdWIiOiIxMjM0In0', '.abcdef'), 'postgres://app:hunter2@db/x',
    join('Authorization: Bear', 'er a1b2c3d4e5f6a1b2c3d4'), 'DB_PASSWORD=hunter2hunter2', 'the password: "correct4horse"', 'api key: abcd1234efgh',
    join('-----BEGIN PGP ', 'PRIVATE KEY BLOCK-----'), join('https://hooks.slack.com/', 'services/T0001/B0001/abcdef'), join('xa', 'pp-1-A0001-1234567890'),
    join('SG', '.', 'aB3dE6gH9jK2mN5p', '.', 'aB3dE6gH9jK2mN5pQ8sT'), join('GOC', 'SPX-', 'aB3dE6gH9jK2mN5pQ8sT1'), join('ya', '29.', 'aB3dE6gH9jK2mN5pQ8sT1'), join('whs', 'ec_', 'aB3dE6gH9jK2mN5pQ8sT1'),
    join('dop', '_v1_', 'a1b2c3d4'.repeat(6)), join('ATA', 'TT', 'aB3dE6gH9jK2mN5pQ8sT1'), join('r', 'e_', 'aB3dE6gH_', 'aB3dE6gH9jK2mN5pQ8sT'), join('sk', '_live_', 'aB3dE6gH9jK2mN5p'),
    join('Account', 'Key=', 'aB3dE6gH'.repeat(6)), 'CLIENT_SECRET=abcdefghijklmnop', 'postgres://app:pa/ss9word@db', 'curl -u admin:hunter2 https://example.test',
  ])('finds %s', (text) => {
    expect(findSecret(`We use ${text} here`)).toBeDefined();
    expect(findSecret({ deep: [{ in: text }] })).toBeDefined();
  });

  test.each([
    'The password field is required.', 'password: required', 'Access tokens: valid for 90 days', 'Commit 91a1449c0f2e4b7d9a1c3e5f7a9b1c3d5e7f9a1b fixes it',
    'https://github.com/acme/web/pull/42', 'git@github.com:acme/web.git', 'The secret santa is on 2026-12-24', 'Event 3f0c1c1e-6d0b-4a49-9a39-0c5f3c1f2a11',
    'Set DB_PASSWORD=${DB_PASSWORD_2026}', 'sk-learn 1.5 breaks the token parser',
    'pk_customer_orders_2024 is dropped', 'Constraint pk_knowledge_observations was renamed', 'Set npm_config_registry_url in CI', 'npm-check-updates-interactive',
    'sk-learn-contrib-packages', 'hf_transfer_download_speed', 'rk_replication_key_lookup', 'Pagination token: cursor_v2_base64',
    'Basic authentication-with-oauth2 is gone', 'The API key: rotates-every-90-days', 'http://localhost:8080/users/@me', 'Set CLIENT_SECRET=${CLIENT_SECRET}',
  ])('leaves alone: %s', (text) => expect(findSecret(text)).toBeUndefined());

  test('stays fast with hostile text', () => {
    const started = performance.now();
    for (const text of ['token:'.repeat(300), `a://${'b'.repeat(2_000)}`, 'Bearer '.repeat(280), 'user:\n'.repeat(330)]) {
      findSecret(text);
      accepts({ content: text });
    }
    expect(performance.now() - started).toBeLessThan(200);
  });
});
