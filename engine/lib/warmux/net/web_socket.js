// Emscripten --js-library: TCP-like stream sockets over the Warmux relay
// (server/relay.js), used by web_sdlnet.cpp. Browsers cannot listen, so a host
// opens one WebSocket to the relay and every client that joins its room shows
// up here as an accepted connection multiplexed over that socket.
//
// Addresses are `wss://relay.host[/prefix]/<room>`; a bare `<room>` uses
// Module.relayUrl, else the page's own origin. A host's room comes from
// Module.netHost = { address, locked } (set by the UI before hosting).
//
// Handles are small positive ints (0 = none). wx_net_status(h) is the number of
// bytes (or pending clients, for a listener) ready, -1 once closed, -2 while
// still connecting.
addToLibrary({
  $WxNet: {
    OPEN: 1, DATA: 2, CLOSE: 3, HEADER_SIZE: 5,
    OPENED: 0, CONNECTING: -2, CLOSED: -1,
    sockets: [null],
    room: null, // { ws, listening, pending: [handle], conns: Map<id, handle> } while hosting

    // A binary WebSocket, or null if the address is not a valid URL
    open(url) {
      try {
        const ws = new WebSocket(url);
        ws.binaryType = 'arraybuffer';
        return ws;
      } catch (e) {
        return null;
      }
    },

    add(sock) {
      WxNet.sockets.push(sock);
      return WxNet.sockets.length - 1;
    },

    endpoint(address, role) {
      const [, base, room] = /^(.*?)\/?([^/]*)$/.exec(address.trim());
      const origin = base || Module.relayUrl || globalThis.location?.origin || '';
      return `${origin.replace(/^http/, 'ws').replace(/\/$/, '')}/${role}/${encodeURIComponent(room)}`;
    },

    // A byte stream: received chunks are queued until read.
    stream(send, close, state = WxNet.CONNECTING) {
      return { state, chunks: [], size: 0, send, close,
        push(bytes) { this.chunks.push(bytes); this.size += bytes.length; } };
    },

    hostConnection(room, id) {
      const frame = (type, bytes = new Uint8Array(0)) => {
        const buf = new Uint8Array(WxNet.HEADER_SIZE + bytes.length);
        new DataView(buf.buffer).setUint32(1, id);
        buf[0] = type;
        buf.set(bytes, WxNet.HEADER_SIZE);
        room.ws.send(buf);
      };
      const conn = WxNet.stream((bytes) => frame(WxNet.DATA, bytes), () => {
        room.conns.delete(id);
        if (conn.state !== WxNet.CLOSED) frame(WxNet.CLOSE);
        WxNet.closeRoomIfIdle();
      }, WxNet.OPENED);
      return conn;
    },

    onHostMessage(room, data) {
      const msg = new Uint8Array(data);
      const id = new DataView(data).getUint32(1);
      const handle = room.conns.get(id);
      if (msg[0] === WxNet.OPEN && room.listening) {
        room.conns.set(id, WxNet.add(WxNet.hostConnection(room, id)));
        room.pending.push(room.conns.get(id));
      } else if (msg[0] === WxNet.OPEN) {
        WxNet.hostConnection(room, id).close();
      } else if (handle && msg[0] === WxNet.DATA) {
        WxNet.sockets[handle].push(msg.subarray(WxNet.HEADER_SIZE));
      } else if (handle && msg[0] === WxNet.CLOSE) {
        WxNet.sockets[handle].state = WxNet.CLOSED;
      }
    },

    closeRoomIfIdle() {
      const room = WxNet.room;
      if (room && !room.listening && !room.conns.size) {
        WxNet.room = null;
        room.ws.close();
      }
    },
  },

  wx_net_listen__deps: ['$WxNet', '$UTF8ToString'],
  wx_net_listen: (version) => {
    const { address = 'warmux', locked = false } = Module.netHost || {};
    if (!WxNet.room) {
      const ws = WxNet.open(`${WxNet.endpoint(address, 'host')}?version=${
        encodeURIComponent(UTF8ToString(version))}&locked=${locked ? 1 : 0}`);
      if (!ws) return 0;
      const room = WxNet.room = { ws, listening: true, pending: [], conns: new Map(), state: WxNet.CONNECTING };
      ws.onopen = () => { room.state = WxNet.OPENED; };
      ws.onmessage = (e) => WxNet.onHostMessage(room, e.data);
      ws.onclose = ws.onerror = () => {
        room.state = WxNet.CLOSED;
        for (const handle of room.conns.values()) WxNet.sockets[handle].state = WxNet.CLOSED;
        if (WxNet.room === room) WxNet.room = null;
      };
    }
    WxNet.room.listening = true;
    return WxNet.add({ room: WxNet.room, close() { this.room.listening = false; WxNet.closeRoomIfIdle(); } });
  },

  wx_net_connect__deps: ['$WxNet', '$UTF8ToString'],
  wx_net_connect: (address) => {
    const ws = WxNet.open(WxNet.endpoint(UTF8ToString(address), 'join'));
    if (!ws) return 0;
    const conn = WxNet.stream((bytes) => ws.send(bytes), () => ws.close());
    ws.onopen = () => { conn.state = WxNet.OPENED; };
    ws.onmessage = (e) => conn.push(new Uint8Array(e.data));
    ws.onclose = ws.onerror = () => { conn.state = WxNet.CLOSED; };
    return WxNet.add(conn);
  },

  wx_net_accept__deps: ['$WxNet'],
  wx_net_accept: (listener) => WxNet.sockets[listener].room.pending.shift() || 0,

  wx_net_status__deps: ['$WxNet'],
  wx_net_status: (handle) => {
    const sock = WxNet.sockets[handle];
    if (sock.room) {
      return sock.room.pending.length || sock.room.state;
    }
    return sock.size || sock.state;
  },

  wx_net_send__deps: ['$WxNet'],
  wx_net_send: (handle, ptr, len) => {
    const sock = WxNet.sockets[handle];
    if (sock.state !== WxNet.OPENED) return WxNet.CLOSED;
    sock.send(HEAPU8.slice(ptr, ptr + len));
    return len;
  },

  wx_net_recv__deps: ['$WxNet'],
  wx_net_recv: (handle, ptr, maxlen) => {
    const sock = WxNet.sockets[handle];
    if (!sock.size) return sock.state === WxNet.CLOSED ? WxNet.CLOSED : 0;
    let n = 0;
    while (n < maxlen && sock.chunks.length) {
      const chunk = sock.chunks[0];
      const take = Math.min(chunk.length, maxlen - n);
      HEAPU8.set(chunk.subarray(0, take), ptr + n);
      n += take;
      if (take === chunk.length) sock.chunks.shift();
      else sock.chunks[0] = chunk.subarray(take);
    }
    sock.size -= n;
    return n;
  },

  wx_net_close__deps: ['$WxNet'],
  wx_net_close: (handle) => {
    WxNet.sockets[handle].close();
    WxNet.sockets[handle] = null;
  },
});
