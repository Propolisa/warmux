#!/usr/bin/env node
// Usage: warmux-relay [--static <dir>] [--port <n>] [--stats]   ($PORT works too; default 8080)
// GET /info describes the relay from WARMUX_NAME, WARMUX_MAINTAINER, WARMUX_CONTACT,
// WARMUX_LOCATION, WARMUX_COUNTRY and WARMUX_KEY (protocol.js, infoFrom).
import os from 'node:os';
import { parseArgs } from 'node:util';
import { infoFrom } from './protocol.js';
import { createRelay } from './relay.js';

const { values } = parseArgs({
  options: { static: { type: 'string' }, stats: { type: 'boolean' }, port: { type: 'string', default: process.env.PORT ?? '8080' } },
});

const server = createRelay({ staticDir: values.static, stats: values.stats, info: infoFrom(process.env) });
server.listen(Number(values.port), () => {
  const { port } = server.address();
  const lan = Object.values(os.networkInterfaces()).flat()
    .filter((i) => i.family === 'IPv4' && !i.internal).map((i) => i.address);
  console.log(`warmux relay on port ${port}${values.static ? `, serving ${values.static}` : ''}`);
  for (const ip of ['localhost', ...lan]) console.log(`  join address: ws://${ip}:${port}/<room-name>`);
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
