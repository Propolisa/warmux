/******************************************************************************
 *  Warmux is a convivial mass murder game.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation; either version 2 of the License, or
 *  (at your option) any later version.
 ******************************************************************************
 * Players away from a network game (docs/ARCHITECTURE.md, "Away players" and
 * "Unlimited-time matches"): one whose page is hidden or paused says so
 * (SetMine); one whose link went silent, the host tells (Poll). The game
 * waits for them: the turn master holds its frames, so nobody's clock runs
 * (Holds), for as long as the room says. Then the AI plays their teams if the
 * room or they say so (a stand-in), else their teams sit out, their turns
 * skipped, until they are back. A left player's teams are kept the same way
 * (when the AI plays them or the room waits for away players) unless it was
 * voted out, until it takes its seat back (network/seat.h).
 *
 * Who is away is news, each peer hearing it in its own time (the frame-less
 * ACTION_ANNOUNCE_PAUSE, which also carries each player's own stand-in
 * choice); what changes the game is frame-bound (ACTION_PLAYER_AWAY, from the
 * turn master: sit out, stand in, back), so every peer plays the same frames.
 * A player that goes away hands its teams over (they read as remote) until
 * the frame that says it is back: its last frames go out before its news, so
 * the runner may play its turn meanwhile (Drives: waits, the AI plays, or it
 * ends). The runner is the first present device by player id (the game master
 * first, then in join order, as the relay's heir): an away device's game loop
 * does not run.
 *****************************************************************************/
#ifndef WARMUX_AWAY_H
#define WARMUX_AWAY_H

#include <string>
#include <WARMUX_types.h>

class Action;
class Player;

namespace Away {

// The room's options: the host's lobby sets them, ACTION_RULES_SET_GAME_MODE
// carries them (PushRules / PopRules).
extern bool wait;     // wait for away players
extern uint timeout;  // minutes to wait at most; 0: as long as they are away
extern bool ai;       // the AI plays for every away player once not (or no longer) waited for
void PushRules(Action& a);
void PopRules(Action* a);

void Reset(bool starting); // a game starts or ends: nobody is away
// This player's page is hidden or paused (true), or back (false).
void SetMine(bool away);
// This player's own choice: the AI plays for it when it is away (and the room's ai is off).
void SetStandIn(bool on);
void Announced(Action* a);   // ACTION_ANNOUNCE_PAUSE {player, away, self, stand-in (-1: not said)}
void Framed(Action* a);      // ACTION_PLAYER_AWAY {player, SITS_OUT|BACK|STANDS_IN, team ids}
void Forget(const Player& player); // it left the game: its teams are kept, or abandoned
// A client lost its host: every player of that link left, their teams kept
// whatever the room says, for the heir that may go on with the game. If the
// relay replaced the host, its page frozen (server/protocol.js, takeOver),
// they are waited for as players away (they come back by their seats).
void HostLost(bool frozen = false);
// That player retakes the match, out of sync (ACTION_NETWORK_RESYNC): when it
// leaves, its teams are waited for, as an away player's, until it is back;
// back false: it gave up, and leaves as any player does.
void Resyncs(uint player, bool back = true);
bool Resyncing(uint player); // (told already, not yet gone)
void Kicked(uint player);    // voted out: its teams are never kept
bool Keeps(const std::string& team); // a left player's team, kept
// The host: the left player whose seat (digest) this is (false: none, or not kept).
bool LeftWith(const std::string& seat, uint& left);
// The host: a player took the seat of one who left: its teams are its own
// again, from the frame that says it is back; everyone hears it (ACTION_PLAYER_SEAT {player, left}).
void Reseat(uint player, uint left);
// The history's join frames (Join::Enter) may name a player who left before
// they ran, as when a page brings back a room the relay kept: the one who took
// its seat back (SeatOf), else its kept entry (Adopt: false if not kept).
uint SeatOf(uint player);
bool Adopt(uint player, const std::string& team);
void Reseated(Action* a);
// Who is away, for a player joining the running game (network/seat.h): it
// applies that once it has run the game's history (Joined).
void Push(Action& a);
void Pop(Action* a);
void Joined();
void Poll();                 // its news; the host: links gone silent, or back
// This device plays for away players now: the first present one by player id.
bool Runs();
// The turn master waits for someone: no frame.
bool Holds();
// The runner plays the turn of a team whose player is away (or left, kept).
bool Drives();
// The turn master puts the news into its next frame: who sits out, who is back.
void Drive();

}

#endif
