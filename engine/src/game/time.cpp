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
 *  Handle the game time. The game can be paused.
 *****************************************************************************/

#include "game/game.h"
#include "game/game_time.h"
#include "network/network.h"
#include "team/team.h"
#include "team/teams_list.h"
#include <SDL.h>
#include <sstream>
#include <iomanip>
#include <algorithm>

bool GameTime::drawing = false;

GameTime::GameTime()
{
  delta_t = 20;
  Reset();
}

void GameTime::Reset()
{
  current_time = 0;
  waiting_for_user = false;
  waiting_for_network = false;
  if (IsLOGGING("extra_slow")) {
    stopwatch.Reset(0.1);
  } else if (IsLOGGING("slow")) {
    stopwatch.Reset(0.25);
  } else {
    stopwatch.Reset();
  }
}

void GameTime::Increase()
{
  //if (paused) return;
  ASSERT(!IsWaiting());
  ASSERT(CanBeIncreased());
  current_time += delta_t;
  MSG_DEBUG("time.increase", "Real time without pause: %d; Game time: %d", stopwatch.GetValue(), current_time);
}

float GameTime::GetDrawAlpha() const
{
  static bool off = getenv("WX_NO_INTERP");
  if (IsWaiting() || off)
    return 1;
  // The loop steps while real time >= current_time, so it is now in the
  // previous step's span (current_time - delta_t, current_time]
  int ahead = current_time - (int64_t)stopwatch.GetValue();
  return 1 - std::min(std::max(ahead, 0), (int)delta_t) / (float)delta_t;
}

void GameTime::SetWaitingForUser(bool value)
{
  if (waiting_for_user == value)
    return;
  waiting_for_user = value;
  PauseWhileWaiting();
}

void GameTime::SetWaitingForNetwork(bool value)
{
  if (waiting_for_network == value)
    return;
  waiting_for_network = value;
  if (waiting_for_network) {
    network_wait_time_stopwatch.Reset();
    MSG_DEBUG("time.waiting", "Start waiting for network.");
  } else {
    MSG_DEBUG("time.waiting", "Waited %d ms for network.", network_wait_time_stopwatch.GetValue());
  }
  PauseWhileWaiting();
}

void GameTime::PauseWhileWaiting()
{
  stopwatch.SetPause(IsWaiting());
  // Frames show the current step while waiting (alpha 1): carry on from there
  if (!IsWaiting())
    Resynch();
}

uint GameTime::GetMSWaitingForNetwork()
{
  if (waiting_for_network)
    return network_wait_time_stopwatch.GetValue();
  else
    return 0;
}

std::string GameTime::GetString() const
{
  std::ostringstream ss;

  ss << ClockMin() << ":" << std::setfill('0') << std::setw(2) << ClockSec();
  return ss.str();
}

void GameTime::SetSpeed(const Double& speed)
{
  MSG_DEBUG("time", ">>> Speed from %.1f to %.1f", stopwatch.GetSpeed().tofloat(), speed.tofloat());
  stopwatch.SetSpeed(speed);
}
