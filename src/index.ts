#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import puppeteer, { type Browser } from 'puppeteer';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const SCREENSHOT_DIR =
  process.env.MCP_FILE_PREVIEW_SCREENSHOT_DIR ?? path.join(os.tmpdir(), 'mcp-file-preview');

let browser: Browser | null = null;

async function getBrowser(): Promise<Browser> {
  if (!browser) {
    // Chrome refuses to start its sandbox as root (containers, CI), so drop it only there.
    browser = await puppeteer.launch({ args: process.getuid?.() === 0 ? ['--no-sandbox'] : [] });
  }
  return browser;
}

function resolveHtmlPath(filePath: string): string {
  const absolute = path.resolve(filePath);
  if (!/\.html?$/i.test(absolute)) {
    throw new Error(`Not an HTML file: ${absolute}`);
  }
  if (!fs.existsSync(absolute)) {
    throw new Error(`File not found: ${absolute}`);
  }
  return absolute;
}

function errorResult(error: unknown) {
  return {
    content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }],
    isError: true,
  };
}

const server = new McpServer({ name: 'mcp-file-preview', version: '2.0.0' });

server.registerTool(
  'preview_file',
  {
    title: 'Preview HTML file',
    description:
      'Render a local HTML file in headless Chrome. Returns a PNG screenshot, the path it was saved to, and the rendered HTML.',
    inputSchema: {
      filePath: z.string().describe('Path to a local .html file. Relative paths resolve against the server process working directory.'),
      width: z.number().int().positive().default(1280).describe('Viewport width in pixels'),
      height: z.number().int().positive().default(800).describe('Viewport height in pixels'),
      fullPage: z.boolean().default(true).describe('Capture the full scrollable page instead of the viewport only'),
      stylesheets: z.array(z.string()).optional().describe('Optional CSS files to inject after the page loads'),
    },
  },
  async ({ filePath, width, height, fullPage, stylesheets }) => {
    try {
      const htmlPath = resolveHtmlPath(filePath);
      const page = await (await getBrowser()).newPage();
      try {
        await page.setViewport({ width, height });
        await page.goto(pathToFileURL(htmlPath).href, { waitUntil: 'networkidle0', timeout: 30000 });
        for (const sheet of stylesheets ?? []) {
          const sheetPath = path.resolve(sheet);
          if (!fs.existsSync(sheetPath)) {
            throw new Error(`Stylesheet not found: ${sheetPath}`);
          }
          await page.addStyleTag({ path: sheetPath });
        }
        await page.evaluate(() =>
          Promise.all(
            Array.from(document.images)
              .filter((img) => !img.complete)
              .map((img) => new Promise<void>((resolve) => { img.onload = img.onerror = () => resolve(); })),
          ),
        );
        fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
        const screenshotPath = path.join(
          SCREENSHOT_DIR,
          `${path.basename(htmlPath).replace(/\.html?$/i, '')}_${Date.now()}.png`,
        );
        const png = await page.screenshot({ fullPage, path: screenshotPath });
        const html = await page.content();
        return {
          content: [
            { type: 'image' as const, data: Buffer.from(png).toString('base64'), mimeType: 'image/png' },
            { type: 'text' as const, text: `Screenshot saved to: ${screenshotPath}` },
            { type: 'text' as const, text: html },
          ],
        };
      } finally {
        await page.close();
      }
    } catch (error) {
      return errorResult(error);
    }
  },
);

server.registerTool(
  'analyze_content',
  {
    title: 'Analyze HTML structure',
    description: 'Count the headings, paragraphs, images, and links in a local HTML file.',
    inputSchema: {
      filePath: z.string().describe('Path to a local .html file'),
    },
  },
  async ({ filePath }) => {
    try {
      const html = fs.readFileSync(resolveHtmlPath(filePath), 'utf-8');
      const count = (pattern: RegExp) => (html.match(pattern) ?? []).length;
      const analysis = {
        headings: count(/<h[1-6][^>]*>[\s\S]*?<\/h[1-6]>/gi),
        paragraphs: count(/<p[^>]*>[\s\S]*?<\/p>/gi),
        images: count(/<img[^>]*>/gi),
        links: count(/<a[^>]*>[\s\S]*?<\/a>/gi),
      };
      return { content: [{ type: 'text' as const, text: JSON.stringify(analysis, null, 2) }] };
    } catch (error) {
      return errorResult(error);
    }
  },
);

async function shutdown() {
  if (browser) {
    await browser.close();
    browser = null;
  }
  await server.close();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.stdin.on('close', shutdown);

await server.connect(new StdioServerTransport());
