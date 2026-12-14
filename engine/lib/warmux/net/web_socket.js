// Emscripten --js-library: TCP-like stream sockets for web_sdlnet.cpp, between
// browsers, through the Warmux relay (server/, protocol in server/protocol.js).
// Browsers cannot listen, so a host keeps one WebSocket to the relay ("hosting
// a room") and every peer that joins shows up here as an accepted connection.
// Game bytes go peer-to-peer over a WebRTC DataChannel (reliable, ordered);
// if that fails and the relay allows it, they are relayed over the WebSockets.
//
// Addresses are `wss://relay.host[/prefix]/<room>`; a bare `<room>` uses
// Module.relayUrl, else the page's own origin. A host's room comes from
// Module.netHost = { address, locked } (set before hosting); Module.netTakeover,
// the room's name if we take it over (abandoned: server/protocol.js, "Activity").
// The page calls Module.netActive() on its player's input (once a minute at
// most): the relay counts it as the room's activity, and tells when the room
// went idle, or closed (Module.onEngineEvent 'net': room-idle, room-closed).
// Writes made while the engine runs are sent as one message when it yields
// (once per frame). Tests can simulate distance: Module.netSimDelayMs and
// Module.netSimJitterMs delay what is received (order kept, like TCP/SCTP).
//
// A peer that leaves (tab closed, quit) is noticed at once, not when SCTP or
// ICE consent give up (30 s to minutes): its channel closes, its ICE
// transport fails, or the relay reports its socket closed on purpose and no
// heartbeat came since (RELAY_GRACE_MS). One that only drops (network lost,
// app in the background) may come back: each WebRTC link also carries a
// heartbeat channel (negotiated, so no signaling), any data counts as a sign
// of life, and a link silent for HEARTBEAT_TIMEOUT_MS is only `away` (the
// page tells of its host's) until it has been silent for `returnMs`: then it
// reads as closed, as a broken TCP connection would.
//
// When a host leaves a room with clients, the relay hands it to the earliest
// joined one (server/protocol.js, migrate): each client is told
// (`host-left`, with a token for the heir) before its socket closes. A host
// leaving on purpose (wx_net_leave, the page hidden for good) closes its room
// first, so that its clients are not dropped one by one before. A host whose
// relay socket drops hosts its room again with the room's token: the relay
// keeps it and its clients meanwhile (`host-lost`, then `host-back`).
//
// At each turn's start a host's engine gives its match as a newcomer would
// get it (wx_net_keep): its parts that changed go to the relay, sealed with
// the room's password (AES-GCM, the key: SHA-256 of room and password), but
// for the first (the version: a wrong password reads as the engine's own
// refusal). When everyone left, the relay plays them to the first one back
// (`welcome` with `paused`), then makes it the heir (server/protocol.js).
//
// A join that fails says why (wx_net_failure, see `why` below).
//
// Handles are small positive ints (0 = none). wx_net_status(h) is the number of
// bytes (or pending peers, for a listener) ready, -1 once closed, -2 while
// still connecting.
addToLibrary({
  // A page closed or left for another hosts no more (its socket would say
  // 1001 anyway, but not always before the page is gone). One only put away
  // (the back-forward cache) may come back: its socket's close tells.
  $WxNet__postset: "WxNet.makeCertificate(); Module.netActive = () => WxNet.active(); globalThis.addEventListener?.('pagehide', (e) => e.persisted || WxNet.leave());",
  $WxNet: {
    OPEN: 1, DATA: 2, CLOSE: 3, SIGNAL: 4, KEEP: 5, HEADER_SIZE: 5,
    KEEP_PART: 96 * 1024, // bytes of the match a part holds (the relay's limit: protocol.js)
    OPENED: 0, CLOSED: -1, CONNECTING: -2,
    RTC_TIMEOUT_MS: 10000,
    HEARTBEAT_MS: 1000, HEARTBEAT_TIMEOUT_MS: 5000, RELAY_GRACE_MS: 2000,
    HOST_RETURN_MS: 120000, // as the relay waits for a dropped host (protocol.js)
    PEER_RETURN_MS: 30000, // a host waits that long for a silent client (its turn may stall meanwhile)
    SEND_MAX: 65536, // bytes a message carries at most (a game sent to a player joining it is more)
    RECONNECT_MS: 2000,
    sockets: [null],
    room: null, // while hosting: { ws, listening, pending: [handle], peers: Map<id, peer>, state, welcome, token, version, droppedAt }
    heirToken: '', // to host again the room whose host left us as its heir
    replaced: false, // our room went to another host while our page was frozen (hostClosed)
    status: null, // our match for the room list: { running, seats } (wx_net_room_status)
    kept: [], // the parts of our match the relay has (wx_net_keep)
    keeping: null, // a promise of the parts on their way (keep)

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

    // [relay origin (ws:// or wss://), room] of an address
    parse(address) {
      const [, base, room] = /^(.*?)\/?([^/]*)$/.exec(address.trim());
      const origin = base || Module.relayUrl || globalThis.location?.origin || '';
      return [origin.replace(/^http/, 'ws').replace(/\/$/, ''), room];
    },
    endpoint(address, role) {
      const [origin, room] = WxNet.parse(address);
      return `${origin}/${role}/${encodeURIComponent(room)}`;
    },

    // Why a join failed, for the player (wx_net_failure): '' when the engine
    // knows better (a wrong password), else one of
    //   no-room: the relay has no such room (its host left or closed it);
    //   busy: the relay refused the join though the room exists (full,
    //     changing hosts, too many joins from this address);
    //   relay: the relay itself can't be reached;
    //   unreachable: WebRTC can't link the two, and the relay carries no data;
    //   no-answer: the host never answered (still loading, page frozen in
    //     the background): no WebRTC answer, or no handshake within its time;
    //   refused: the host closed the link (its game has started, or is full);
    //   host-left: the host left the room meanwhile;
    //   lost: the link failed.
    // A relay closes a join it refuses before the WebSocket opens, and the
    // browser does not say why: whether the room is listed tells.
    async refused(conn, address) {
      const [origin, room] = WxNet.parse(address);
      const rooms = await fetch(`${origin.replace(/^ws/, 'http')}/rooms`, { signal: AbortSignal.timeout(3000) })
        .then((r) => (r.ok ? r.json() : null)).catch(() => null);
      conn.why = !rooms ? 'relay' : rooms.some((r) => r.name === room) ? 'busy' : 'no-room';
      console.warn(`[warmux] join refused by the relay: ${conn.why}`);
      conn.state = WxNet.CLOSED;
    },

    // A byte stream over a transport { send(bytes), close() } set by connect().
    stream() {
      return {
        state: WxNet.CONNECTING, chunks: [], size: 0, out: [], transport: null, returnMs: WxNet.PEER_RETURN_MS,
        connect(transport) { this.transport = transport; this.state = WxNet.OPENED; this.seen = performance.now(); },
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
          // In pieces: a data channel's message, or the relay's frame, has a size limit
          for (let at = 0; at < all.length; at += WxNet.SEND_MAX) this.transport.send(all.subarray(at, at + WxNet.SEND_MAX));
        },
        close() {
          this.flush();
          if (this.state !== WxNet.CLOSED) this.why ??= 'no-answer'; // the engine gave up waiting
          this.state = WxNet.CLOSED;
          if (this.transport) return this.transport.close();
          try { this.pc?.close(); } catch (e) {} // a join given up while connecting: nothing may open later
          this.ws?.close();
        },
      };
    },

    // The link is gone: reads report it as closed once what arrived is read.
    // byPeer: the peer closed it (it left), else it failed (wx_net_host_left);
    // silent: it just stopped answering (no word from the relay to wait for).
    lost(conn, why, byPeer = false, silent = false) {
      if (conn.state === WxNet.CLOSED) return;
      console.warn(`[warmux] network peer ${byPeer ? 'left' : 'lost'}: ${why}`);
      conn.state = WxNet.CLOSED;
      conn.why ??= conn.hostLeft ? 'host-left' : byPeer ? 'refused' : 'lost';
      conn.byPeer = byPeer;
      conn.lost = true;
      conn.silent = silent;
      try { conn.pc?.close(); } catch (e) {}
    },

    // The relay saw the peer's socket close (`code`, or ours closed): a peer
    // still alive keeps beating over WebRTC (the relay may just have dropped
    // it), a vanished one doesn't. A socket that dropped rather than closed
    // (code not 1000 or 1001) says nothing of a WebRTC link: its heartbeat tells.
    relayClosed(conn, code = 1000) {
      if (conn.state === WxNet.CLOSED || !conn.transport?.rtc) return void (conn.why ??= 'lost', conn.state = WxNet.CLOSED);
      if (code !== 1000 && code !== 1001) return;
      const at = performance.now();
      setTimeout(() => { if (!(conn.seen > at)) WxNet.lost(conn, 'relay closed, no heartbeat since'); }, WxNet.RELAY_GRACE_MS);
    },

    // Game data over a WebRTC DataChannel, with liveness checks (see the top).
    channelTransport(pc, channel, conn) {
      conn.pc = pc;
      channel.binaryType = 'arraybuffer';
      const alive = () => { conn.seen = performance.now(); WxNet.away(conn, false); };
      channel.onmessage = (e) => { alive(); conn.push(new Uint8Array(e.data)); };
      channel.onclose = () => WxNet.lost(conn, 'data channel closed', true);
      // SCTP cause 12, User-Initiated Abort: the peer closed its connection
      channel.onerror = (e) => WxNet.lost(conn, 'data channel error', e.error?.sctpCauseCode === 12);
      const beat = pc.createDataChannel('heartbeat', { negotiated: true, id: 1000 });
      beat.onmessage = alive;
      let sent = 0;
      // From a timer and from the engine's polls (wx_net_status), which keep
      // running in a hidden tab whose timers the browser slows down.
      conn.beat = () => {
        const now = performance.now();
        if (conn.state !== WxNet.OPENED || !conn.transport?.rtc) return; // relayed: the relay reports closes
        if (now - conn.seen > conn.returnMs) return WxNet.lost(conn, 'no heartbeat', false, true);
        if (now - conn.seen > WxNet.HEARTBEAT_TIMEOUT_MS) WxNet.away(conn, true);
        if (now - sent < WxNet.HEARTBEAT_MS || beat.readyState !== 'open') return;
        sent = now;
        try { beat.send(WxNet.PING); } catch (e) {}
      };
      const timer = setInterval(() => (conn.state === WxNet.CLOSED ? clearInterval(timer) : conn.beat()), WxNet.HEARTBEAT_MS / 2);
      pc.addEventListener('iceconnectionstatechange', () => {
        if (['failed', 'closed'].includes(pc.iceConnectionState) && conn.state === WxNet.OPENED) WxNet.lost(conn, `ICE ${pc.iceConnectionState}`);
      });
      return { send: (bytes) => channel.send(bytes), close: () => pc.close(), rtc: true };
    },
    PING: new Uint8Array([0]),

    // A link went silent, or spoke again; the page hears of its host's (`net` host-away, host-back).
    away(conn, away) {
      if (!!conn.away === away) return;
      // Our host gone silent: the relay asks it to answer (a frozen page
      // does not: the room is handed on, server/protocol.js, takeOver)
      if (away && conn === WxNet.host && conn.ws?.readyState === 1) conn.ws.send('{"type":"ping"}');
      conn.away = away;
      console.warn(`[warmux] network peer ${away ? 'silent' : 'back'}`);
      if (conn === WxNet.host) Module.onEngineEvent?.('net', JSON.stringify({ state: away ? 'host-away' : 'host-back' }));
    },

    // One DTLS certificate, made at startup, for every connection: a browser
    // making one per connection can fail under load ("Fingerprint provided but
    // no identity available"), and making it costs each connection time.
    certificate: undefined,
    makeCertificate() {
      if (typeof RTCPeerConnection === 'undefined') return;
      RTCPeerConnection.generateCertificate({ name: 'ECDSA', namedCurve: 'P-256' })
        .then((c) => (WxNet.certificate = c), (e) => console.warn(`[warmux] certificate: ${e}`));
    },
    peerConnection(iceServers, signal) {
      const certificates = WxNet.certificate && [WxNet.certificate];
      const pc = new RTCPeerConnection({ iceServers, certificates });
      pc.onicecandidate = (e) => e.candidate && signal({ candidate: e.candidate });
      return pc;
    },

    // Host side: a peer of the room, from OPEN to accepted connection
    accept(room, id, transport) {
      const peer = room.peers.get(id);
      if (!peer || peer.handle) return transport.close();
      if (!room.listening) return WxNet.dropPeer(room, id, 'not listening');
      peer.conn.connect(transport);
      peer.handle = WxNet.add(peer.conn);
      room.pending.push(peer.handle);
    },

    dropPeer(room, id, why) {
      if (why) console.warn(`[warmux] network peer dropped: ${why}`);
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
      if (msg.type === 'ping') { // a peer lost us: the relay hears that we are alive
        WxNet.hostSend(room, WxNet.SIGNAL, id, '{"type":"pong"}');
      } else if (msg.type === 'relay' && room.welcome.relayData) {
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
        // A candidate the browser cannot use is no reason to drop the peer (ICE tries the others)
        await peer.pc?.addIceCandidate(msg.candidate).catch((e) => console.warn(`[warmux] ICE candidate: ${e}`));
      }
    },

    // Our player did something: the relay keeps it as our room's activity.
    active() {
      for (const ws of [WxNet.room?.ws, WxNet.host?.ws]) if (ws?.readyState === 1) ws.send('{"type":"active"}');
    },

    // The relay's word on our room: idle (no one did anything for a while), or
    // closed (deleted, taken over, ended: we leave it, and do not host it again).
    roomNotice(msg) {
      if (msg.type !== 'idle' && msg.type !== 'closed') return false;
      if (msg.type === 'closed' && WxNet.room) WxNet.room.token = null;
      Module.onEngineEvent?.('net', JSON.stringify({ state: `room-${msg.type}`, message: JSON.stringify(msg) }));
      return true;
    },

    onHostMessage(room, data) {
      if (typeof data === 'string') {
        const msg = JSON.parse(data);
        if (WxNet.roomNotice(msg)) return;
        room.welcome = msg;
        Module.netTakeover = '';
        if (room.droppedAt) console.warn('[warmux] relay connection back');
        Object.assign(room, { token: room.welcome.token, state: WxNet.OPENED, droppedAt: 0 });
        return WxNet.sendStatus();
      }
      const type = new Uint8Array(data)[0];
      const id = new DataView(data).getUint32(1);
      const payload = new Uint8Array(data, WxNet.HEADER_SIZE);
      const peer = room.peers.get(id);
      if (type === WxNet.OPEN) {
        room.peers.set(id, { conn: WxNet.stream() });
      } else if (peer && type === WxNet.SIGNAL) {
        WxNet.onHostSignal(room, id, JSON.parse(new TextDecoder().decode(payload))).catch((e) => WxNet.dropPeer(room, id, `signaling: ${e}`));
      } else if (peer && type === WxNet.DATA) {
        peer.conn.push(payload);
      } else if (peer && type === WxNet.CLOSE) { // with the peer's close code (none from an older relay)
        WxNet.relayClosed(peer.conn, +new TextDecoder().decode(payload) || 1000); // a DataChannel may outlive the relay's view of its peer
        if (!peer.handle && !peer.conn.transport?.rtc) { // gone before its link opened
          peer.pc?.close();
          room.peers.delete(id);
        }
      }
    },

    closeRoomIfIdle() {
      const room = WxNet.room;
      if (room && !room.listening && ![...room.peers.values()].some((p) => p.handle && p.conn.state !== WxNet.CLOSED)) {
        WxNet.room = null;
        room.ws.close(1000);
      }
    },

    // Hosts the room (again, with its token: the relay kept it for us).
    hostRoom(room) {
      const { address = 'warmux', locked = false } = Module.netHost || {};
      const takeover = !room.token && !!Module.netTakeover && WxNet.parse(address)[1] === Module.netTakeover;
      const ws = room.ws = WxNet.open(`${WxNet.endpoint(address, 'host')}?version=${
        encodeURIComponent(room.version)}&locked=${locked ? 1 : 0}&token=${room.token}${takeover ? '&takeover=1' : ''}`);
      if (!ws) return false;
      ws.onmessage = (e) => WxNet.onHostMessage(room, e.data);
      ws.onclose = ws.onerror = (e) => WxNet.hostClosed(room, ws, e.code, e.reason);
      return true;
    },

    // Our relay socket closed: we left, or it dropped (network lost, app in
    // the background, relay restarted), and the relay keeps our room and its
    // clients for a while: host it again meanwhile. WebRTC links live on.
    // Or the relay handed our room on, our page frozen too long (4000
    // 'replaced', not for a socket of ours that another replaced): we rejoin
    // it as a player (wx_net_replaced).
    hostClosed(room, ws, code, reason) {
      if (room.ws !== ws || ws.gone) return;
      ws.gone = true;
      const now = performance.now();
      if (code === 4000 && reason === 'replaced' && WxNet.room === room) {
        console.warn('[warmux] relay: our room has another host now (our page was frozen): rejoining it');
        WxNet.replaced = true;
      }
      else if (WxNet.room === room && room.token && code !== 4001 && now - (room.droppedAt ||= now) < WxNet.HOST_RETURN_MS) {
        console.warn(`[warmux] relay connection lost (${code ?? 'error'}): hosting the room again`);
        for (const peer of room.peers.values()) if (!peer.conn.transport?.rtc) WxNet.relayClosed(peer.conn); // its data went through it
        return void setTimeout(() => WxNet.room === room && WxNet.hostRoom(room), WxNet.RECONNECT_MS);
      }
      if (room.state === WxNet.CLOSED) return;
      room.state = WxNet.CLOSED;
      for (const peer of room.peers.values()) WxNet.relayClosed(peer.conn);
      if (WxNet.room === room) WxNet.room = null;
    },

    // Our match's state, to the relay's room list (protocol.js): on change, and
    // each time we host the room (again).
    sendStatus() {
      // (`live`: we answer pings, so a frozen page of ours may be replaced)
      if (WxNet.status && WxNet.room?.ws.readyState === 1) WxNet.room.ws.send(JSON.stringify({ type: 'status', ...WxNet.status, live: true }));
    },

    // The key a room's match is sealed with, for the relay to keep (see the top).
    async key(address) {
      const [, room] = WxNet.parse(address);
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${room}\n${Module.netPassword ?? ''}`));
      return crypto.subtle.importKey('raw', digest, 'AES-GCM', false, ['encrypt', 'decrypt']);
    },
    async seal(key, bytes) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes));
      const all = new Uint8Array(iv.length + sealed.length);
      all.set(iv);
      all.set(sealed, iv.length);
      return all;
    },
    unseal: async (key, bytes) => new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12) }, key, bytes.subarray(12))),

    // Our match, for the relay to keep: the parts it does not have yet.
    keep(bytes) {
      const room = WxNet.room;
      const head = 4 + new DataView(bytes.buffer).getUint32(0); // the version (WNet::Server_HandShake)
      const parts = [bytes.subarray(0, head)];
      for (let at = head; at < bytes.length; at += WxNet.KEEP_PART) parts.push(bytes.subarray(at, at + WxNet.KEEP_PART));
      const same = (a, b) => a?.length === b.length && a.every((x, i) => x === b[i]);
      WxNet.keeping = Promise.resolve(WxNet.keeping).then(async () => {
        if (!room || room !== WxNet.room || room.ws.readyState !== 1) return;
        const key = await WxNet.key(Module.netHost?.address ?? '');
        for (const [i, part] of parts.entries())
          if (!same(WxNet.kept[i], part)) WxNet.hostSend(room, WxNet.KEEP, i, i ? await WxNet.seal(key, part) : part);
        room.ws.send(JSON.stringify({ type: 'kept', parts: parts.length }));
        WxNet.kept = parts;
      }).catch((e) => console.warn(`[warmux] keeping the match: ${e}`));
    },

    // A paused room's match, from the relay, in order: unsealed, or a refusal
    // (the version, then "wrong password") if the password is not the room's.
    resumed(conn, address, bytes) {
      if (!conn.paused.key) {
        conn.paused.key = WxNet.key(address);
        return conn.push(bytes); // the version
      }
      if (conn.paused.wrong) return;
      return conn.paused.key.then((key) => WxNet.unseal(key, bytes)).then((part) => conn.push(part), () => {
        conn.paused.wrong = true;
        conn.push(new Uint8Array([0, 0, 0, 1]));
      });
    },

    // A host leaves on purpose: its room closes before its links (see the top).
    leave() {
      const room = WxNet.room;
      WxNet.room = null;
      room?.ws.close(1000, 'host left');
    },

    // A client's relay socket closes at once, unless its host is already
    // lost: the relay may still say whether the room goes on (host-left), so
    // the socket stays open until the relay closes it, VERDICT_MS at most.
    closeJoin(ws, conn) {
      if (!conn.lost || conn.silent) return ws.close();
      setTimeout(() => ws.close(), WxNet.VERDICT_MS);
    },
    VERDICT_MS: 5000,

    // Joining side: WebRTC first, relayed WebSocket data as the fallback. With
    // no fallback, a host WebRTC cannot reach in RTC_TIMEOUT_MS is unreachable
    // (wx_net_failure): both sides' networks block direct connections and
    // the relay offers no TURN server that could carry them.
    async join(ws, conn, welcome) {
      const signal = (m) => ws.send(JSON.stringify(m));
      const relay = () => {
        signal({ type: 'relay' });
        conn.connect({ send: (bytes) => ws.send(bytes), close: () => WxNet.closeJoin(ws, conn) });
      };
      if (typeof RTCPeerConnection === 'undefined') return welcome.relayData ? relay() : ws.close();
      const pc = conn.pc = WxNet.peerConnection(welcome.iceServers, signal);
      const channel = pc.createDataChannel('warmux');
      const transport = WxNet.channelTransport(pc, channel, conn);
      channel.onopen = () => conn.connect({ ...transport, close: () => { pc.close(); WxNet.closeJoin(ws, conn); } });
      setTimeout(() => {
        if (conn.state !== WxNet.CONNECTING) return;
        pc.close();
        if (welcome.relayData) return relay();
        conn.why = conn.answered ? 'unreachable' : 'no-answer';
        conn.close();
      }, WxNet.RTC_TIMEOUT_MS);
      await pc.setLocalDescription(await pc.createOffer());
      signal({ sdp: pc.localDescription });
    },
  },

  wx_net_listen__deps: ['$WxNet', '$UTF8ToString'],
  wx_net_listen: (version) => {
    if (!WxNet.room) {
      const room = { listening: true, pending: [], peers: new Map(), state: WxNet.CONNECTING,
        version: UTF8ToString(version), token: WxNet.heirToken };
      WxNet.heirToken = '';
      WxNet.kept = []; // (an heir's relay has the old host's parts, sealed alike: they may as well go again)
      if (!WxNet.hostRoom(room)) return 0;
      WxNet.room = room;
    }
    WxNet.room.listening = true;
    return WxNet.add({ room: WxNet.room, close() { this.room.listening = false; WxNet.closeRoomIfIdle(); } });
  },

  wx_net_connect__deps: ['$WxNet', '$UTF8ToString'],
  wx_net_connect: (address) => {
    address = UTF8ToString(address);
    WxNet.host = null;
    WxNet.replaced = false;
    const ws = WxNet.open(WxNet.endpoint(address, 'join'));
    if (!ws) return 0;
    const conn = WxNet.stream();
    conn.returnMs = WxNet.HOST_RETURN_MS;
    // A paused room's match is unsealed in order: what comes after it waits
    const inTurn = (f) => (e) => (conn.paused ? (conn.paused.done = conn.paused.done.then(() => f(e))) : f(e));
    ws.onmessage = inTurn((e) => {
      if (typeof e.data !== 'string') return conn.paused ? WxNet.resumed(conn, address, new Uint8Array(e.data)) : conn.push(new Uint8Array(e.data));
      const msg = JSON.parse(e.data);
      if (WxNet.roomNotice(msg)) return;
      if (msg.type === 'welcome' && msg.paused) {
        // (also once we joined a host frozen meanwhile: its room is ours now, our offer goes unanswered)
        conn.welcome = msg;
        conn.paused = { done: Promise.resolve() };
        conn.paused.playing = new Promise((run) => (conn.paused.run = run));
        conn.connect({ send() {}, close: () => ws.close() });
      }
      else if (msg.type === 'welcome') WxNet.join(ws, conn, conn.welcome = msg).catch(() => ws.close());
      else if (msg.type === 'host-left') {
        WxNet.heirToken = (conn.hostLeft = msg).token ?? '';
        if (msg.frozen) console.warn(`[warmux] relay: the host stopped answering (its page frozen): ${msg.token ? 'we host the room now' : 'rejoining its new host'}`);
      }
      else if (msg.type === 'host-lost' || msg.type === 'host-back') { // its relay socket dropped: it may be back
        console.warn(`[warmux] relay: ${msg.type}`);
        Object.assign(conn, { hostLost: msg.type === 'host-lost', hostBack: msg.type === 'host-back' && conn.state === WxNet.CLOSED });
      }
      else if (msg.sdp) {
        conn.answered = true;
        conn.pc?.setRemoteDescription(msg.sdp).catch(() => ws.close());
      }
      else if (msg.candidate) conn.pc?.addIceCandidate(msg.candidate).catch(() => {});
    });
    // The host leaving closes the room ('host left'), or our link ('closed by
    // host'): no need to wait for its silence.
    const closed = (e) => (!conn.welcome && conn.state === WxNet.CONNECTING ? conn.refusal ??= WxNet.refused(conn, address)
      : ['host left', 'closed by host', 'room closed'].includes(e.reason) ? WxNet.lost(conn, e.reason, true) : WxNet.relayClosed(conn, e.code));
    // A paused room's link closes for the engine once its game runs (wx_net_playing): we host it on
    ws.onclose = ws.onerror = inTurn((e) => (conn.paused ? conn.paused.playing.then(() => closed(e)) : closed(e)));
    conn.ws = ws;
    WxNet.host = conn;
    WxNet.heirToken = '';
    return WxNet.add(conn);
  },

  // Once a client lost its host: whether the room goes on without it, 1
  // under an heir to rejoin, 2 with us as its heir, 3 under its host, back
  // (to rejoin), else 0; -1 while the relay may still tell (our socket to it
  // is open), however the link closed (a channel error can come before the
  // relay's word), unless it went silent; -2 while the relay waits for the
  // host to come back (HOST_RETURN_MS at most).
  wx_net_migration__deps: ['$WxNet'],
  wx_net_migration: () => {
    const conn = WxNet.host;
    if (conn?.hostLeft) return conn.hostLeft.token ? 2 : 1;
    if (conn?.hostBack) return 3;
    return conn?.ws.readyState < 2 && !conn.silent ? (conn.hostLost ? -2 : -1) : 0;
  },

  // A host's match runs (or not), with that many seats: the room list says so.
  wx_net_room_status__deps: ['$WxNet'],
  wx_net_room_status: (running, seats) => {
    WxNet.status = { running: !!running, seats };
    WxNet.sendStatus();
  },

  // Our match, for the relay to keep (see the top).
  wx_net_keep__deps: ['$WxNet'],
  wx_net_keep: (ptr, len) => WxNet.keep(HEAPU8.slice(ptr, ptr + len)),

  // Our game runs: a paused room our link resumed is ours to host now.
  wx_net_playing__deps: ['$WxNet'],
  wx_net_playing: () => WxNet.host?.paused?.run(),

  // Whether our room went to another host (see hostClosed), until we join it.
  wx_net_replaced__deps: ['$WxNet'],
  wx_net_replaced: () => +WxNet.replaced,

  wx_net_leave__deps: ['$WxNet'],
  wx_net_leave: () => WxNet.leave(),

  // Why this client's last join failed ('' if unknown, see WxNet.refused), to free.
  wx_net_failure__deps: ['$WxNet', '$stringToNewUTF8'],
  wx_net_failure: () => stringToNewUTF8(WxNet.host?.why ?? ''),

  // Whether the host closed this client's last connection (it left), rather
  // than the connection failing.
  // Whether the relay replaced this client's host, its page frozen
  // (server/protocol.js, takeOver): its players come back.
  wx_net_host_frozen__deps: ['$WxNet'],
  wx_net_host_frozen: () => +!!WxNet.host?.hostLeft?.frozen,

  wx_net_host_left__deps: ['$WxNet'],
  wx_net_host_left: () => +!!WxNet.host?.byPeer,

  wx_net_accept__deps: ['$WxNet'],
  wx_net_accept: (listener) => WxNet.sockets[listener].room.pending.shift() || 0,

  wx_net_status__deps: ['$WxNet'],
  wx_net_status: (handle) => {
    const sock = WxNet.sockets[handle];
    if (sock.room) return sock.room.pending.length || sock.room.state;
    sock.beat?.();
    return sock.size || sock.state;
  },

  // Whether a link is silent (away, see the top), not closed.
  wx_net_away__deps: ['$WxNet'],
  wx_net_away: (handle) => +!!WxNet.sockets[handle]?.away,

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
