var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// protocol.js
var OPEN = 1;
var CLOSE = 3;
var SIGNAL = 4;
var HEADER_SIZE = 5;
var MAX_CLIENTS_PER_ROOM = 15;
var MAX_FRAME = 1 << 20;
var STUN = [{ urls: "stun:stun.cloudflare.com:3478" }];
var ROOM_NAME = /^[\w .-]{1,32}$/;
function frame(type, id, payload = new Uint8Array(0)) {
  if (typeof payload === "string") payload = new TextEncoder().encode(payload);
  const buf = new Uint8Array(HEADER_SIZE + payload.length);
  buf[0] = type;
  new DataView(buf.buffer).setUint32(1, id);
  buf.set(payload, HEADER_SIZE);
  return buf;
}
__name(frame, "frame");
function parseFrame(data) {
  const bytes = new Uint8Array(data);
  if (bytes.length < HEADER_SIZE) return null;
  const id = new DataView(bytes.buffer, bytes.byteOffset).getUint32(1);
  return { type: bytes[0], id, payload: bytes.subarray(HEADER_SIZE) };
}
__name(parseFrame, "parseFrame");
function parseRoute(url) {
  const { pathname, searchParams } = new URL(url, "http://relay");
  const [, role, raw = "", extra] = pathname.split("/");
  let name = "";
  try {
    name = decodeURIComponent(raw);
  } catch {
  }
  if (role !== "host" && role !== "join" || extra !== void 0 || !ROOM_NAME.test(name)) return null;
  return { role, name, version: searchParams.get("version") ?? "", locked: searchParams.get("locked") === "1" };
}
__name(parseRoute, "parseRoute");
var welcome = /* @__PURE__ */ __name((iceServers2, relayData) => JSON.stringify({ type: "welcome", iceServers: iceServers2, relayData }), "welcome");
var roomInfo = /* @__PURE__ */ __name((name, room) => ({ name, version: room.version, locked: room.locked, players: 1 + room.peers }), "roomInfo");

// worker.js
var CORS = { "Access-Control-Allow-Origin": "*" };
var text = /* @__PURE__ */ __name((body, status = 200, type = "text/plain") => new Response(body, { status, headers: { ...CORS, "Content-Type": type } }), "text");
var worker_default = {
  async fetch(request, env) {
    const url = new URL(request.url);
    const upgrade = request.headers.get("Upgrade") === "websocket";
    const ip = request.headers.get("CF-Connecting-IP") ?? "";
    const lobby = env.LOBBY.get(env.LOBBY.idFromName("lobby"));
    if (url.pathname === "/healthz") return text("ok");
    if (url.pathname === "/rooms") {
      if (upgrade && !(await env.PEER_LIMITER.limit({ key: ip })).success) return text("too many requests", 429);
      return lobby.fetch(request);
    }
    const route = upgrade && parseRoute(request.url);
    if (!route) return text("not found", 404);
    const limiter = route.role === "host" ? env.HOST_LIMITER : env.PEER_LIMITER;
    if (!(await limiter.limit({ key: ip })).success) return text("too many requests", 429);
    const headers = new Headers(request.headers);
    headers.set("X-Ice-Servers", JSON.stringify(await iceServers(env)));
    return env.ROOMS.get(env.ROOMS.idFromName(route.name)).fetch(new Request(request, { headers }));
  }
};
async function iceServers(env) {
  if (!env.TURN_KEY_ID || !env.TURN_KEY_API_TOKEN) return STUN;
  const res = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ ttl: 86400 })
  }).catch(() => null);
  return res?.ok ? (await res.json()).iceServers : STUN;
}
__name(iceServers, "iceServers");
function accept(ctx, tag, attachment, welcomeText) {
  const [client, server] = Object.values(new WebSocketPair());
  ctx.acceptWebSocket(server, [tag]);
  server.serializeAttachment(attachment);
  if (welcomeText) server.send(welcomeText);
  return new Response(null, { status: 101, webSocket: client });
}
__name(accept, "accept");
var Room = class {
  static {
    __name(this, "Room");
  }
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }
  host() {
    return this.ctx.getWebSockets("host")[0];
  }
  peer(id) {
    return this.ctx.getWebSockets(`peer${id}`)[0];
  }
  async fetch(request) {
    const route = parseRoute(request.url);
    const hello = welcome(JSON.parse(request.headers.get("X-Ice-Servers")), false);
    const host = this.host();
    if (route.role === "host") {
      if (host) return text("room exists", 409);
      await this.ctx.storage.put("room", { name: route.name, version: route.version, locked: route.locked, nextId: 1 });
      const res2 = accept(this.ctx, "host", { host: true }, hello);
      await this.publish();
      return res2;
    }
    if (!host) return text("no such room", 404);
    if (this.ctx.getWebSockets().length > MAX_CLIENTS_PER_ROOM) return text("room full", 503);
    const room = await this.ctx.storage.get("room");
    const id = room.nextId++;
    await this.ctx.storage.put("room", room);
    const res = accept(this.ctx, `peer${id}`, { id }, hello);
    host.send(frame(OPEN, id));
    await this.publish();
    return res;
  }
  async webSocketMessage(ws, msg) {
    const { host, id } = ws.deserializeAttachment();
    if (!host) {
      if (typeof msg === "string") this.host()?.send(frame(SIGNAL, id, msg));
      return;
    }
    const f = parseFrame(typeof msg === "string" ? new TextEncoder().encode(msg) : msg);
    const peer = f && this.peer(f.id);
    if (peer && f.type === SIGNAL) peer.send(new TextDecoder().decode(f.payload));
    else if (peer && f.type === CLOSE) peer.close(1e3, "closed by host");
  }
  async webSocketClose(ws) {
    const { host, id } = ws.deserializeAttachment();
    try {
      ws.close(1e3);
    } catch {
    }
    if (host) {
      for (const peer of this.ctx.getWebSockets()) if (peer !== ws) peer.close(1001, "host left");
    } else {
      this.host()?.send(frame(CLOSE, id));
    }
    await this.publish(host);
  }
  async webSocketError(ws) {
    await this.webSocketClose(ws);
  }
  // Tells the lobby about this room (or that it is gone).
  async publish(gone = false) {
    const room = await this.ctx.storage.get("room");
    const peers = this.ctx.getWebSockets().filter((ws) => ws.readyState === WebSocket.OPEN).length - 1;
    const info = !gone && this.host() && roomInfo(room.name, { ...room, peers: Math.max(peers, 0) });
    await this.env.LOBBY.get(this.env.LOBBY.idFromName("lobby")).fetch("https://lobby/update", { method: "POST", body: JSON.stringify({ name: room.name, info }) });
  }
};
var Lobby = class {
  static {
    __name(this, "Lobby");
  }
  constructor(ctx) {
    this.ctx = ctx;
  }
  async list() {
    return JSON.stringify([...(await this.ctx.storage.list({ prefix: "room:" })).values()]);
  }
  async fetch(request) {
    if (new URL(request.url).pathname === "/update") {
      const { name, info } = await request.json();
      if (info) await this.ctx.storage.put(`room:${name}`, info);
      else await this.ctx.storage.delete(`room:${name}`);
      const list = await this.list();
      for (const ws of this.ctx.getWebSockets()) ws.send(list);
      return text("ok");
    }
    if (request.headers.get("Upgrade") === "websocket") return accept(this.ctx, "listener", {}, await this.list());
    return text(await this.list(), 200, "application/json");
  }
  async webSocketMessage() {
  }
  async webSocketClose(ws) {
    try {
      ws.close(1e3);
    } catch {
    }
  }
};

// ../node_modules/wrangler/templates/middleware/middleware-ensure-req-body-drained.ts
var drainBody = /* @__PURE__ */ __name(async (request, env, _ctx, middlewareCtx) => {
  try {
    return await middlewareCtx.next(request, env);
  } finally {
    try {
      if (request.body !== null && !request.bodyUsed) {
        const reader = request.body.getReader();
        while (!(await reader.read()).done) {
        }
      }
    } catch (e) {
      console.error("Failed to drain the unused request body.", e);
    }
  }
}, "drainBody");
var middleware_ensure_req_body_drained_default = drainBody;

// ../node_modules/wrangler/templates/middleware/middleware-miniflare3-json-error.ts
function reduceError(e) {
  return {
    name: e?.name,
    message: e?.message ?? String(e),
    stack: e?.stack,
    cause: e?.cause === void 0 ? void 0 : reduceError(e.cause)
  };
}
__name(reduceError, "reduceError");
var jsonError = /* @__PURE__ */ __name(async (request, env, _ctx, middlewareCtx) => {
  try {
    return await middlewareCtx.next(request, env);
  } catch (e) {
    const error = reduceError(e);
    const body = JSON.stringify(error);
    const headers = {
      "Content-Type": "application/json",
      "MF-Experimental-Error-Stack": "true"
    };
    const encoded = encodeURIComponent(body);
    if (encoded.length <= 8192) {
      headers["MF-Experimental-Error-Stack-Payload"] = encoded;
    }
    return new Response(body, { status: 500, headers });
  }
}, "jsonError");
var middleware_miniflare3_json_error_default = jsonError;

// .wrangler/tmp/bundle-uLPPwZ/middleware-insertion-facade.js
var __INTERNAL_WRANGLER_MIDDLEWARE__ = [
  middleware_ensure_req_body_drained_default,
  middleware_miniflare3_json_error_default
];
var middleware_insertion_facade_default = worker_default;

// ../node_modules/wrangler/templates/middleware/common.ts
var __facade_middleware__ = [];
function __facade_register__(...args) {
  __facade_middleware__.push(...args.flat());
}
__name(__facade_register__, "__facade_register__");
function __facade_invokeChain__(request, env, ctx, dispatch, middlewareChain) {
  const [head, ...tail] = middlewareChain;
  const middlewareCtx = {
    dispatch,
    next(newRequest, newEnv) {
      return __facade_invokeChain__(newRequest, newEnv, ctx, dispatch, tail);
    }
  };
  return head(request, env, ctx, middlewareCtx);
}
__name(__facade_invokeChain__, "__facade_invokeChain__");
function __facade_invoke__(request, env, ctx, dispatch, finalMiddleware) {
  return __facade_invokeChain__(request, env, ctx, dispatch, [
    ...__facade_middleware__,
    finalMiddleware
  ]);
}
__name(__facade_invoke__, "__facade_invoke__");

// .wrangler/tmp/bundle-uLPPwZ/middleware-loader.entry.ts
var __Facade_ScheduledController__ = class ___Facade_ScheduledController__ {
  constructor(scheduledTime, cron, noRetry) {
    this.scheduledTime = scheduledTime;
    this.cron = cron;
    this.#noRetry = noRetry;
  }
  scheduledTime;
  cron;
  static {
    __name(this, "__Facade_ScheduledController__");
  }
  #noRetry;
  noRetry() {
    if (!(this instanceof ___Facade_ScheduledController__)) {
      throw new TypeError("Illegal invocation");
    }
    this.#noRetry();
  }
};
function wrapExportedHandler(worker) {
  if (__INTERNAL_WRANGLER_MIDDLEWARE__ === void 0 || __INTERNAL_WRANGLER_MIDDLEWARE__.length === 0) {
    return worker;
  }
  for (const middleware of __INTERNAL_WRANGLER_MIDDLEWARE__) {
    __facade_register__(middleware);
  }
  const fetchDispatcher = /* @__PURE__ */ __name(function(request, env, ctx) {
    if (worker.fetch === void 0) {
      throw new Error("Handler does not export a fetch() function.");
    }
    return worker.fetch(request, env, ctx);
  }, "fetchDispatcher");
  return {
    ...worker,
    fetch(request, env, ctx) {
      const dispatcher = /* @__PURE__ */ __name(function(type, init) {
        if (type === "scheduled" && worker.scheduled !== void 0) {
          const controller = new __Facade_ScheduledController__(
            Date.now(),
            init.cron ?? "",
            () => {
            }
          );
          return worker.scheduled(controller, env, ctx);
        }
      }, "dispatcher");
      return __facade_invoke__(request, env, ctx, dispatcher, fetchDispatcher);
    }
  };
}
__name(wrapExportedHandler, "wrapExportedHandler");
function wrapWorkerEntrypoint(klass) {
  if (__INTERNAL_WRANGLER_MIDDLEWARE__ === void 0 || __INTERNAL_WRANGLER_MIDDLEWARE__.length === 0) {
    return klass;
  }
  for (const middleware of __INTERNAL_WRANGLER_MIDDLEWARE__) {
    __facade_register__(middleware);
  }
  return class extends klass {
    #fetchDispatcher = /* @__PURE__ */ __name((request, env, ctx) => {
      this.env = env;
      this.ctx = ctx;
      if (super.fetch === void 0) {
        throw new Error("Entrypoint class does not define a fetch() function.");
      }
      return super.fetch(request);
    }, "#fetchDispatcher");
    #dispatcher = /* @__PURE__ */ __name((type, init) => {
      if (type === "scheduled" && super.scheduled !== void 0) {
        const controller = new __Facade_ScheduledController__(
          Date.now(),
          init.cron ?? "",
          () => {
          }
        );
        return super.scheduled(controller);
      }
    }, "#dispatcher");
    fetch(request) {
      return __facade_invoke__(
        request,
        this.env,
        this.ctx,
        this.#dispatcher,
        this.#fetchDispatcher
      );
    }
  };
}
__name(wrapWorkerEntrypoint, "wrapWorkerEntrypoint");
var WRAPPED_ENTRY;
if (typeof middleware_insertion_facade_default === "object") {
  WRAPPED_ENTRY = wrapExportedHandler(middleware_insertion_facade_default);
} else if (typeof middleware_insertion_facade_default === "function") {
  WRAPPED_ENTRY = wrapWorkerEntrypoint(middleware_insertion_facade_default);
}
var middleware_loader_entry_default = WRAPPED_ENTRY;
export {
  Lobby,
  Room,
  __INTERNAL_WRANGLER_MIDDLEWARE__,
  middleware_loader_entry_default as default
};
//# sourceMappingURL=worker.js.map
