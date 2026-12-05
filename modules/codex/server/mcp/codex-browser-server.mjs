#!/usr/bin/env node
// Minimal stdio MCP process loaded by Codex App Server. It proxies actions through
// an opaque loopback capability so the browser stays inside the bridge process and
// remains shared with the visible workspace panel.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { BROWSER_DESCRIPTION, browserParams } from '@bridge/core/runtime/browser-actions.mjs';

const server = new McpServer({ name: 'bridge_browser', version: '1.0.0' });
server.tool('browser', BROWSER_DESCRIPTION, browserParams(z), async (args) => {
  try {
    const response = await fetch(process.env.BRIDGE_BROWSER_URL, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cap: process.env.BRIDGE_BROWSER_CAP, args }),
    });
    if (!response.ok) return { content: [{ type: 'text', text: `browser bridge HTTP ${response.status}` }], isError: true };
    return await response.json();
  } catch (e) {
    return { content: [{ type: 'text', text: `browser bridge unavailable: ${String(e?.message || e)}` }], isError: true };
  }
});

await server.connect(new StdioServerTransport());

