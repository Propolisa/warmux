/******************************************************************************
 *  Warmux is a convivial mass murder game.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation; either version 2 of the License, or
 *  (at your option) any later version.
 ******************************************************************************
 * Joining a running match on fair terms (docs/ARCHITECTURE.md, "Join a
 * running match"). A newcomer gets the game as one coming back does
 * (network/seat.h), then asks for k teams. The turn master names them in a
 * frame (ACTION_GAME_JOIN_TEAMS), and every peer builds them at the start of
 * the next turn, from the same state: one averaged share of the teams in
 * play (as many characters as their mean, each rank's health the mean of
 * theirs), split among the k teams, which form one new alliance, last in the
 * turn order.
 *****************************************************************************/
#ifndef WARMUX_JOIN_H
#define WARMUX_JOIN_H

#include <string>
#include <WARMUX_types.h>

class Action;

namespace Join {

void Reset();                 // a game starts or ends
// Back in the lobby: the teams that joined the last game leave the list and
// their players (the lobby's are those picked there: a restart picks them again).
void Leave();
// How many teams this player may ask for now (0: none: it has teams, asked,
// or the game is full); the page hears it on change (`join`).
uint Offer();
void Poll();
void Ask(uint count);         // this player asks (ACTION_GAME_JOIN_ASK {player, count})
void Asked(Action* a);
void Drive();                 // the turn master names the teams of those who asked
void Framed(Action* a);       // ACTION_GAME_JOIN_TEAMS {player, team ids}
void Apply();                 // a turn starts: the teams named come in
// A team that came in during the game (not in the game's starting setup).
bool Added(const std::string& team);

}

#endif
