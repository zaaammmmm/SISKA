import test from 'node:test';
import assert from 'node:assert/strict';

const loadConfig = async () => {
  const cacheBuster = Date.now() + Math.random();
  return import(`../../../next.config.ts?cb=${cacheBuster}`);
};

test('basePath and assetPrefix can be overridden by env for deployment root or subpath', async () => {
  process.env.NEXT_PUBLIC_BASE_PATH = '';
  const { default: config } = await loadConfig();

  assert.strictEqual(config.basePath, '');
  assert.strictEqual(config.assetPrefix, '');
  assert.deepStrictEqual(await config.redirects(), []);

  delete process.env.NEXT_PUBLIC_BASE_PATH;
});

test('root path redirects to basePath when subpath is configured', async () => {
  process.env.NEXT_PUBLIC_BASE_PATH = '/siska';
  const { default: config } = await loadConfig();

  assert.deepStrictEqual(await config.redirects(), [
    {
      source: '/',
      destination: '/siska',
      basePath: false,
      permanent: false,
    },
  ]);

  delete process.env.NEXT_PUBLIC_BASE_PATH;
});
