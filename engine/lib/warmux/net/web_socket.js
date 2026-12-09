// Emscripten --js-library: TCP-like stream sockets for web_sdlnet.cpp, between
// browsers, through the Warmux relay (server/, protocol in server/protocol.js).
// Browsers cannot listen, so a host keeps one WebSocket to the relay ("hosting
// a room") and every peer that joins shows up here as an accepted connection.
// Game bytes go peer-to-peer over a WebRTC DataChannel (reliable, ordered);
// if that fails and the relay allows it, they are relayed over the WebSockets.
//
// Addresses are `wss://relay.host[/prefix]/<room>`; a bare `<room>` uses
// Module.relayUrl, else the page's own origin. A host's room comes from
// Module.netHost = { address, locked } (set before hosting).
// Writes made while the engine runs are sent as one message when it yields
// (once per frame). Tests can simulate distance: Module.netSimDelayMs and
// Module.netSimJitterMs delay what is received (order kept, like TCP/SCTP).
//
// Handles are small positive ints (0 = none). wx_net_status(h) is the number of
// bytes (or pending peers, for a listener) ready, -1 once closed, -2 while
// still connecting.
addToLibrary({
  $WxNet: {
    OPEN: 1, DATA: 2, CLOSE: 3, SIGNAL: 4, HEADER_SIZE: 5,
    OPENED: 0, CLOSED: -1, CONNECTING: -2,
    RTC_TIMEOUT_MS: 10000,
    sockets: [null],
    room: null, // while hosting: { ws, listening, pending: [handle], peers: Map<id, peer>, state, welcome }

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

    // A byte stream over a transport { send(bytes), close() } set by connect().
    stream() {
      return {
        state: WxNet.CONNECTING, chunks: [], size: 0, out: [], transport: null,
        connect(transport) { this.transport = transport; this.state = WxNet.OPENED; },
        delayed: [], // [arrival time, bytes] of simulated in-flight messages, in order
        push(bytes) {
          const { netSimDelayMs: delay = 0, netSimJitterMs: jitter = 0 } = Module;
          if (!delay && !jitter) return this.deliver(bytes);
          const last = this.delayed.at(-1)?.[0] ?? 0;
          this.delayed.push([Math.max(last, performance.now() + delay + (Math.random() * 2 - 1) * jitter), bytes]);
          setTimeout(() => this.deliverDue(), Math.ceil(this.delayed.at(-1)[0] - performance.now()) + 1);
        },
        deliver(bytes) { this.chunks.push(bytes); this.size += bytes.length; },
        deliverDue() { // timers may fire out of order: deliver strictly in order
          while (this.delayed[0]?.[0] <= performance.now()) this.deliver(this.delayed.shift()[1]);
        },
        write(bytes) {
          if (!this.out.length) queueMicrotask(() => this.flush());
          this.out.push(bytes);
        },
        flush() {
          if (this.state !== WxNet.OPENED || !this.out.length) return;
          const all = new Uint8Array(this.out.reduce((n, b) => n + b.length, 0));
          this.out.reduce((at, b) => (all.set(b, at), at + b.length), 0);
          this.out = [];
          this.transport.send(all);
        },
        close() {
          this.flush();
          this.state = WxNet.CLOSED;
          this.transport?.close();
        },
      };
    },

    // Game data over a WebRTC DataChannel
    channelTransport(pc, channel, conn) {
      channel.binaryType = 'arraybuffer';
      channel.onmessage = (e) => conn.push(new Uint8Array(e.data));
      channel.onclose = () => { conn.state = WxNet.CLOSED; };
      return { send: (bytes) => channel.send(bytes), close: () => pc.close(), rtc: true };
    },

    peerConnection(iceServers, signal) {
      const pc = new RTCPeerConnection({ iceServers });
      pc.onicecandidate = (e) => e.candidate && signal({ candidate: e.candidate });
      return pc;
    },

    // Host side: a peer of the room, from OPEN to accepted connection
    accept(room, id, transport) {
      const peer = room.peers.get(id);
      if (!peer || peer.handle) return transport.close();
      if (!room.listening) return WxNet.dropPeer(room, id);
      peer.conn.connect(transport);
      peer.handle = WxNet.add(peer.conn);
      room.pending.push(peer.handle);
    },

    dropPeer(room, id) {
      room.peers.get(id)?.pc?.close();
      room.peers.delete(id);
      WxNet.hostSend(room, WxNet.CLOSE, id);
      WxNet.closeRoomIfIdle();
    },

    hostSend(room, type, id, bytes = new Uint8Array(0)) {
      if (typeof bytes === 'string') bytes = new TextEncoder().encode(bytes);
      const buf = new Uint8Array(WxNet.HEADER_SIZE + bytes.length);
      buf[0] = type;
      new DataView(buf.buffer).setUint32(1, id);
      buf.set(bytes, WxNet.HEADER_SIZE);
      if (room.ws.readyState === 1) room.ws.send(buf);
    },

    async onHostSignal(room, id, msg) {
      const peer = room.peers.get(id);
      if (!peer) return;
      if (msg.type === 'relay' && room.welcome.relayData) {
        WxNet.accept(room, id, {
          send: (bytes) => WxNet.hostSend(room, WxNet.DATA, id, bytes),
          close: () => WxNet.dropPeer(room, id),
        });
      } else if (msg.sdp) {
        const pc = peer.pc = WxNet.peerConnection(room.welcome.iceServers,
          (m) => WxNet.hostSend(room, WxNet.SIGNAL, id, JSON.stringify(m)));
        pc.ondatachannel = ({ channel }) => {
          const transport = WxNet.channelTransport(pc, channel, peer.conn);
          channel.onopen = () => WxNet.accept(room, id, { ...transport, close: () => WxNet.dropPeer(room, id) });
        };
        await pc.setRemoteDescription(msg.sdp);
        await pc.setLocalDescription(await pc.createAnswer());
        WxNet.hostSend(room, WxNet.SIGNAL, id, JSON.stringify({ sdp: pc.localDescription }));
      } else if (msg.candidate) {
        await peer.pc?.addIceCandidate(msg.candidate);
      }
    },

    onHostMessage(room, data) {
      if (typeof data === 'string') {
        room.welcome = JSON.parse(data);
        room.state = WxNet.OPENED;
        return;
      }
      const type = new Uint8Array(data)[0];
      const id = new DataView(data).getUint32(1);
      const payload = new Uint8Array(data, WxNet.HEADER_SIZE);
      const peer = room.peers.get(id);
      if (type === WxNet.OPEN) {
        room.peers.set(id, { conn: WxNet.stream() });
      } else if (peer && type === WxNet.SIGNAL) {
        WxNet.onHostSignal(room, id, JSON.parse(new TextDecoder().decode(payload))).catch(() => WxNet.dropPeer(room, id));
      } else if (peer && type === WxNet.DATA) {
        peer.conn.push(payload);
      } else if (peer && type === WxNet.CLOSE && !peer.conn.transport?.rtc) {
        peer.conn.state = WxNet.CLOSED; // a DataChannel outlives the relay's view of its peer
        if (!peer.handle) room.peers.delete(id);
      }
    },

    closeRoomIfIdle() {
      const room = WxNet.room;
      if (room && !room.listening && ![...room.peers.values()].some((p) => p.handle && p.conn.state !== WxNet.CLOSED)) {
        WxNet.room = null;
        room.ws.close();
      }
    },

    // Joining side: WebRTC first, relayed WebSocket data as the fallback
    async join(ws, conn, welcome) {
      const signal = (m) => ws.send(JSON.stringify(m));
      const relay = () => {
        signal({ type: 'relay' });
        conn.connect({ send: (bytes) => ws.send(bytes), close: () => ws.close() });
      };
      if (typeof RTCPeerConnection === 'undefined') return welcome.relayData ? relay() : ws.close();
      const pc = conn.pc = WxNet.peerConnection(welcome.iceServers, signal);
      const channel = pc.createDataChannel('warmux');
      const transport = WxNet.channelTransport(pc, channel, conn);
      channel.onopen = () => conn.connect({ ...transport, close: () => { pc.close(); ws.close(); } });
      setTimeout(() => {
        if (conn.state !== WxNet.CONNECTING) return;
        pc.close();
        welcome.relayData ? relay() : ws.close();
      }, WxNet.RTC_TIMEOUT_MS);
      await pc.setLocalDescription(await pc.createOffer());
      signal({ sdp: pc.localDescription });
    },
  },

  wx_net_listen__deps: ['$WxNet', '$UTF8ToString'],
  wx_net_listen: (version) => {
    const { address = 'warmux', locked = false } = Module.netHost || {};
    if (!WxNet.room) {
      const ws = WxNet.open(`${WxNet.endpoint(address, 'host')}?version=${
        encodeURIComponent(UTF8ToString(version))}&locked=${locked ? 1 : 0}`);
      if (!ws) return 0;
      const room = WxNet.room = { ws, listening: true, pending: [], peers: new Map(), state: WxNet.CONNECTING };
      ws.onmessage = (e) => WxNet.onHostMessage(room, e.data);
      ws.onclose = ws.onerror = () => {
        room.state = WxNet.CLOSED;
        for (const peer of room.peers.values()) if (!peer.conn.transport?.rtc) peer.conn.state = WxNet.CLOSED;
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
    const conn = WxNet.stream();
    ws.onmessage = (e) => {
      if (typeof e.data !== 'string') return conn.push(new Uint8Array(e.data));
      const msg = JSON.parse(e.data);
      if (msg.type === 'welcome') WxNet.join(ws, conn, msg).catch(() => ws.close());
      else if (msg.sdp) conn.pc?.setRemoteDescription(msg.sdp).catch(() => ws.close());
      else if (msg.candidate) conn.pc?.addIceCandidate(msg.candidate).catch(() => {});
    };
    ws.onclose = ws.onerror = () => { if (!conn.transport?.rtc) conn.state = WxNet.CLOSED; };
    return WxNet.add(conn);
  },

  wx_net_accept__deps: ['$WxNet'],
  wx_net_accept: (listener) => WxNet.sockets[listener].room.pending.shift() || 0,

  wx_net_status__deps: ['$WxNet'],
  wx_net_status: (handle) => {
    const sock = WxNet.sockets[handle];
    if (sock.room) return sock.room.pending.length || sock.room.state;
    return sock.size || sock.state;
  },

  wx_net_send__deps: ['$WxNet'],
  wx_net_send: (handle, ptr, len) => {
    const sock = WxNet.sockets[handle];
    if (sock.state !== WxNet.OPENED) return WxNet.CLOSED;
    sock.write(HEAPU8.slice(ptr, ptr + len));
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
