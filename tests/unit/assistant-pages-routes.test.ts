// @vitest-environment node
import { readFileSync, readdirSync } from 'node:fs';
import { expect, it } from 'vitest';

it('routes every embedded assistant Pages Function through the deployment manifest', () => {
  const routes = JSON.parse(readFileSync(new URL('../../public/_routes.json', import.meta.url), 'utf8'));
  const functions = readdirSync(new URL('../../functions/api/assistant/', import.meta.url))
    .filter(name => name.endsWith('.ts'))
    .map(name => '/api/assistant/' + name.slice(0, -3));
  expect(functions.sort()).toEqual(['/api/assistant/chat', '/api/assistant/provider-check', '/api/assistant/providers']);
  expect(routes.version).toBe(1);
  expect(routes.include).toEqual(expect.arrayContaining(functions));
  expect(routes.include).toEqual(expect.arrayContaining(['/api/desktop-print/*', '/api/health', '/api/mcp']));
  expect(routes.exclude).toEqual([]);
});
