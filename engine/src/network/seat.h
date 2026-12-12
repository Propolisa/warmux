/******************************************************************************
 *  Warmux is a convivial mass murder game.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation; either version 2 of the License, or
 *  (at your option) any later version.
 ******************************************************************************
 * Joining a running network game (docs/ARCHITECTURE.md, "Unlimited-time
 * matches"). Each player has a seat token, its own per room (the page keeps
 * it), sent with its handshake. A running game's host takes in a player whose
 * token is that of one who left and whose teams it kept (network/away.h), or
 * a newcomer, who may then join on fair terms (network/join.h): it flushes
 * its frames, then sends it the game: its setup (map, seed, teams,
 * players, who is away) and its history (the replay recorded so far, then
 * what it has queued but not run), and only then forwards it anything else.
 * The joiner starts the game from that setup, as every peer did, queues the
 * history before whatever came since, and runs it at catch-up speed until it
 * is live (Game::PaceSpectator); its teams come back to it by frame
 * (Away::Reseat).
 *
 * Seats are known by their digest (SHA-256 of the token, from the page): the
 * host tells every player's to everyone (ACTION_SEAT_DIGEST), so that the
 * heir that hosts the running game after it (Away::HostLost) takes back the
 * others, its old host included, without anyone knowing another's token.
 *****************************************************************************/
#ifndef WARMUX_SEAT_H
#define WARMUX_SEAT_H

#include <string>
#include <WARMUX_types.h>

class Action;
class DistantComputer;

namespace Seat {

// This player's token (the page's, for this room).
void SetMine(const std::string& token);
const std::string& Mine();
std::string Digest(const std::string& token);

// The host: each connected player's seat digest, told to everyone (the
// newcomer hears every other one's).
void Connected(DistantComputer* client, uint player, const std::string& digest);
void Digests(Action* a); // ACTION_SEAT_DIGEST {n, (player, digest) × n}
std::string Of(uint player);
// The host: whether a player had this id (never given again: a left one's
// teams are kept under it, network/away.h).
bool Taken(uint player);
// The host: whether a running game takes this player in (by its seat
// digest): back, as the one who left (`left`), or as a newcomer (NEWCOMER),
// who asks for teams once it has caught up (network/join.h). Never one voted
// out.
const uint NEWCOMER = ~0u;
bool Admits(const std::string& digest, uint& left);
void Kicked(uint player);
// The host: sends the game to the player it took in (before anything else).
void Welcome(DistantComputer* client, uint player, uint left);
// The host, at each turn's start: the relay keeps the game, as a newcomer
// (`player`, its id) would get it, so that the first one back resumes it once
// everyone left (docs/ARCHITECTURE.md, "Paused rooms").
void Keep(uint player);

void Received(Action* a);  // ACTION_GAME_JOIN_RUNNING {SETUP|HISTORY|END, ...}
void Caught(Action* a);    // ACTION_GAME_JOINED: the history has run
// This client joins a running game: it starts it at once (web/lobby.cpp) and
// skips the start handshake (Game::InitEverything), until Started.
bool Joining();
// This client runs the history it was sent (until ACTION_GAME_JOINED).
bool CatchingUp();
void Started();

}

#endif
