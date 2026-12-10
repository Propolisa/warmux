/******************************************************************************
 *  Warmux is a convivial mass murder game.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation; either version 2 of the License, or
 *  (at your option) any later version.
 ******************************************************************************
 * Players away from a network game (docs/ARCHITECTURE.md, "Away players"):
 * one whose page is hidden or paused says so (SetMine); one whose link went
 * silent, the host tells (Poll). The game waits for them: the turn master
 * holds its frames, so nobody's clock runs (Holds). Unless the room says not
 * to wait, or they are away for longer than its timeout: then their teams sit
 * out, their turns skipped, until they are back.
 *
 * Who is away is news, each peer hearing it in its own time (the frame-less
 * ACTION_ANNOUNCE_PAUSE); what changes the game is frame-bound
 * (ACTION_PLAYER_AWAY, from the turn master: sit out, back), so every peer
 * plays the same frames. A player that goes away hands its teams over (they
 * read as remote) until the frame that says it is back: its last frames go
 * out before its news, so the game master may play its turn meanwhile (Drives:
 * waits, or ends it).
 *****************************************************************************/
#ifndef WARMUX_AWAY_H
#define WARMUX_AWAY_H

#include <WARMUX_types.h>

class Action;

namespace Away {

// The room's options: the host's lobby sets them, ACTION_RULES_SET_GAME_MODE
// carries them (PushRules / PopRules).
extern bool wait;     // wait for away players
extern uint timeout;  // minutes to wait at most; 0: as long as they are away
void PushRules(Action& a);
void PopRules(Action* a);

void Reset(); // a game starts or ends: nobody is away
// This player's page is hidden or paused (true), or back (false).
void SetMine(bool away);
void Announced(Action* a);   // ACTION_ANNOUNCE_PAUSE {player, away, self}
void Framed(Action* a);      // ACTION_PLAYER_AWAY {player, sits out, team ids}
void Forget(uint player);    // it left the game
void Poll();                 // the host: links gone silent, or back
// The turn master waits for someone: no frame.
bool Holds();
// The game master plays the turn of a team whose player is away.
bool Drives();
// The turn master puts the news into its next frame: who sits out, who is back.
void Drive();

}

#endif
