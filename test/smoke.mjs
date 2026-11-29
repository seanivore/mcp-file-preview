// Smoke test: starts the built server over stdio and calls both tools.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixture = path.join(root, 'test', 'fixtures', 'sample.html');
const screenshotDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mfp-smoke-'));

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [path.join(root, 'build', 'index.js')],
  env: { ...process.env, MCP_FILE_PREVIEW_SCREENSHOT_DIR: screenshotDir },
});
const client = new Client({ name: 'smoke-test', version: '1.0.0' });
await client.connect(transport);

const { tools } = await client.listTools();
assert.deepEqual(tools.map((t) => t.name).sort(), ['analyze_content', 'preview_file']);

const preview = await client.callTool({ name: 'preview_file', arguments: { filePath: fixture } });
assert.ok(!preview.isError, `preview_file failed: ${JSON.stringify(preview.content)}`);
const image = preview.content.find((c) => c.type === 'image');
assert.ok(image && image.mimeType === 'image/png' && image.data.length > 1000, 'no PNG image block');
assert.equal(fs.readdirSync(screenshotDir).filter((f) => f.endsWith('.png')).length, 1);

const analysis = await client.callTool({ name: 'analyze_content', arguments: { filePath: fixture } });
assert.ok(!analysis.isError);
assert.deepEqual(JSON.parse(analysis.content[0].text), { headings: 2, paragraphs: 2, images: 0, links: 1 });

const missing = await client.callTool({ name: 'preview_file', arguments: { filePath: path.join(root, 'nope.html') } });
assert.equal(missing.isError, true);

// File types are checked on the real path, so a link named .html that points elsewhere is rejected.
const decoy = path.join(screenshotDir, 'decoy.html');
fs.symlinkSync(path.join(root, 'package.json'), decoy);
const linked = await client.callTool({ name: 'preview_file', arguments: { filePath: decoy } });
assert.equal(linked.isError, true);

const badSheet = await client.callTool({
  name: 'preview_file',
  arguments: { filePath: fixture, stylesheets: [path.join(root, 'package.json')] },
});
assert.equal(badSheet.isError, true);

await client.close();
fs.rmSync(screenshotDir, { recursive: true, force: true });
console.log('smoke test passed');
