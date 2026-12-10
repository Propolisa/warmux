/******************************************************************************
 *  Warmux is a convivial mass murder game.
 *  Copyright (C) 2001-2011 Warmux Team.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation; either version 2 of the License, or
 *  (at your option) any later version.
 *
 *  This program is distributed in the hope that it will be useful,
 *  but WITHOUT ANY WARRANTY; without even the implied warranty of
 *  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 *  GNU General Public License for more details.
 *
 *  You should have received a copy of the GNU General Public License
 *  along with this program; if not, write to the Free Software
 *  Foundation, Inc., 59 Temple Place - Suite 330, Boston, MA 02111-1307, USA
 ******************************************************************************
 * Web build only: the subset of SDL_net's TCP API that WSocket uses,
 * implemented over the Warmux relay by web_socket.js. Browsers can neither
 * listen nor open raw TCP, so "listening" hosts a relay room and accepted
 * sockets are the clients that joined it; the game protocol is unchanged.
 * Blocking calls wait with emscripten_sleep (Asyncify).
 *****************************************************************************/

#ifdef __EMSCRIPTEN__

#include <algorithm>
#include <vector>
#include <emscripten.h>
#include <SDL_net.h>
#include <SDL_timer.h>
#include "extSDL_net.h"

extern "C" {
  int  wx_net_listen(const char* version);
  int  wx_net_connect(const char* address);
  int  wx_net_accept(int listener);
  int  wx_net_status(int handle); // bytes (or clients) ready, CLOSED or CONNECTING
  int  wx_net_away(int handle);
  int  wx_net_send(int handle, const void* data, int len);
  int  wx_net_recv(int handle, void* data, int maxlen);
  void wx_net_close(int handle);
}
static const int CLOSED = -1;
static const int CONNECTING = -2;
// A safety net: web_socket.js decides first (WebRTC gets RTC_TIMEOUT_MS from
// the relay's welcome, then the relayed fallback or failure).
static const Uint32 CONNECT_TIMEOUT_MS = 20000;
static const Uint32 POLL_MS = 5;

// `ready` must come first: SDLNet_SocketReady() reads it through SDLNet_GenericSocket
struct _TCPsocket { int ready; int handle; };
struct _SDLNet_SocketSet { std::vector<TCPsocket> sockets; };

// Wraps a new relay connection once it is established (or failed).
static TCPsocket Opened(int handle)
{
  Uint32 start = SDL_GetTicks();
  while (handle && wx_net_status(handle) == CONNECTING && SDL_GetTicks() - start < CONNECT_TIMEOUT_MS)
    emscripten_sleep(POLL_MS);
  int status = handle ? wx_net_status(handle) : CLOSED;
  if (status == CLOSED || status == CONNECTING) {
    if (handle)
      wx_net_close(handle);
    return NULL;
  }
  TCPsocket sock = new _TCPsocket;
  sock->ready = 0;
  sock->handle = handle;
  return sock;
}

TCPsocket WebNet_Join(const char* address) { return Opened(wx_net_connect(address)); }
bool WebNet_Away(TCPsocket sock) { return wx_net_away(sock->handle); }

int SDLNet_Init(void) { return 0; }
void SDLNet_Quit(void) {}
void SDLNet_SetError(const char*, ...) {}
const char* SDLNet_GetError(void) { return "relay connection failed"; }
const char* SDLNet_TryToResolveIP(IPaddress*) { return ""; } // peers have no address to show

// Remote hosts are relay addresses (see WebNet_Join); only "any" resolves.
int SDLNet_ResolveHost(IPaddress* ip, const char* host, Uint16 port)
{
  ip->host = host ? INADDR_NONE : INADDR_ANY;
  ip->port = port;
  return host ? -1 : 0;
}

TCPsocket SDLNet_TCP_Open(IPaddress* ip)
{
  return ip->host == INADDR_ANY ? Opened(wx_net_listen(PACKAGE_VERSION)) : NULL;
}

TCPsocket SDLNet_TCP_Accept(TCPsocket server)
{
  return Opened(wx_net_accept(server->handle));
}

IPaddress* SDLNet_TCP_GetPeerAddress(TCPsocket)
{
  static IPaddress relay = { INADDR_NONE, 0 };
  return &relay;
}

void SDLNet_TCP_Close(TCPsocket sock)
{
  wx_net_close(sock->handle);
  delete sock;
}

int SDLNet_TCP_Send_noBlocking(TCPsocket sock, const void* data, int len)
{
  return wx_net_send(sock->handle, data, len);
}

int SDLNet_TCP_NbBytesAvailable(TCPsocket sock)
{
  return std::max(wx_net_status(sock->handle), 0);
}

// Like a blocking recv(): waits for at least one byte, <= 0 once closed.
int SDLNet_TCP_Recv(TCPsocket sock, void* data, int maxlen)
{
  int received;
  while ((received = wx_net_recv(sock->handle, data, maxlen)) == 0)
    emscripten_sleep(POLL_MS);
  return received;
}

SDLNet_SocketSet SDLNet_AllocSocketSet(int) { return new _SDLNet_SocketSet; }
void SDLNet_FreeSocketSet(SDLNet_SocketSet set) { delete set; }

int SDLNet_AddSocket(SDLNet_SocketSet set, SDLNet_GenericSocket sock)
{
  set->sockets.push_back((TCPsocket)sock);
  return set->sockets.size();
}

int SDLNet_DelSocket(SDLNet_SocketSet set, SDLNet_GenericSocket sock)
{
  std::vector<TCPsocket>& s = set->sockets;
  s.erase(std::remove(s.begin(), s.end(), (TCPsocket)sock), s.end());
  return s.size();
}

// A socket is ready when it has data or was closed (reading then reports it).
int SDLNet_CheckSockets(SDLNet_SocketSet set, Uint32 timeout)
{
  Uint32 start = SDL_GetTicks();
  for (;;) {
    int nb_ready = 0;
    for (size_t i = 0; i < set->sockets.size(); i++) {
      int status = wx_net_status(set->sockets[i]->handle);
      set->sockets[i]->ready = status > 0 || status == CLOSED;
      nb_ready += set->sockets[i]->ready;
    }
    if (nb_ready || SDL_GetTicks() - start >= timeout)
      return nb_ready;
    emscripten_sleep(POLL_MS);
  }
}

#endif // __EMSCRIPTEN__
