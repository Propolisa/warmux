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
 * Contains AICommand classes which can be used to let the AI send actions.
 *****************************************************************************/

#ifndef AI_COMMAND_H
#define AI_COMMAND_H

#include <WARMUX_types.h>
#include <functional>
#include <queue>
#include <string>
#include <WARMUX_point.h>
#include "weapon/weapon.h"
#include "ai/ai_ballistics.h"

class PhysicalObj;

class AICommand
{
public:
  /**
   * Tries to execute the command or tries to continue the execution of the command.
   * If the command requires an increment in game time then this method returns false.
   * In such a case this method should be called again when the game time has been increased.
   * A return value of true indicates that the command has been executed and that the object should not be used further.
   */
  virtual bool Execute() = 0;
  virtual ~AICommand() {};
};

class DoNothingForeverCommand : public AICommand
{
public:
  virtual bool Execute() { return false; };
};

/**
 * Increases the weapon angle until it's higher or equal then a specifc value.
 * Does nothing if the specified angle is larger then the current angle.
 */
class IncreaseAngleCommand : public AICommand
{
  const float target_angle;
  const bool slowly;
  bool is_increasing;
  uint deadline;
public:
  IncreaseAngleCommand(float target_angle, bool slowly);
  virtual bool Execute();
};


/**
 * Decreases the weapon angle until it's higher or equal then a specifc value.
 * Does nothing if the specified angle is smaller then the current angle.
 */
class DecreaseAngleCommand : public AICommand
{
  const float target_angle;
  const bool slowly;
  bool is_decreasing;
  uint deadline;
public:
  DecreaseAngleCommand(float target_angle, bool slowly);
  virtual bool Execute();
};

class CommandList : public AICommand
{
  std::queue<AICommand *> commands;
public:
  CommandList() {};
  virtual ~CommandList();
  virtual bool Execute();
  void Add(AICommand * command) { commands.push(command); }
  int Size() { return commands.size(); }
};

class SetWeaponAngleCommand : public AICommand
{
  CommandList commands;
  const float target_angle;
public:
  SetWeaponAngleCommand(float angle);
  virtual bool Execute();
};

class StartShootingCommand : public AICommand
{
public:
  virtual bool Execute();
};

class StopShootingCommand : public AICommand
{
public:
  virtual bool Execute();
};

class StartMovingCommand : public AICommand
{
  LRDirection direction;
  bool slowly;
public:
  StartMovingCommand(LRDirection direction, bool slowly);
  virtual bool Execute();
};

class StopMovingCommand : public AICommand
{
  LRDirection direction;
  bool slowly;
public:
  StopMovingCommand(LRDirection direction, bool slowly);
  virtual bool Execute();
};

class SetDirectionCommand : public AICommand
{
  LRDirection direction;
  bool turning;
  CommandList * commands;
public:
  SetDirectionCommand(LRDirection direction);
  virtual ~SetDirectionCommand();
  virtual bool Execute();
};

// Until the shot is really gone (the throw's wind-up done: the turn is over
// for weapons, Game::HAS_PLAYED), or `ms` at most. Moving before that turns
// or moves the hand that throws.
class WaitForShotCommand : public AICommand
{
  uint deadline;
  const uint ms;
public:
  WaitForShotCommand(uint ms) : deadline(0), ms(ms) { }
  virtual bool Execute();
};

class DoNothingCommand : public AICommand
{
  const uint duration;
  uint start_time;
public:
  DoNothingCommand(const uint duration_in_ms);
  virtual bool Execute();
};

class SelectWeaponCommand : public AICommand
{
  Weapon::Weapon_type weapon;
public:
  SelectWeaponCommand(Weapon::Weapon_type weapon);
  virtual bool Execute();
};

class SelectCharacterCommand : public AICommand
{
  const Character * character;
public:
  SelectCharacterCommand(const Character * character);
  virtual bool Execute();
};

class WaitForStrengthCommand : public AICommand
{
  float target_strength;
  bool charging = false;   // the start of the shot has been played
  uint deadline = 0;       // game time: give up waiting for the charge to begin
public:
  WaitForStrengthCommand(float target_strength);
  void Retarget(float strength) { target_strength = strength; }
  virtual bool Execute();
};

class SetTimeoutCommand : public AICommand
{
  int timeout;
public:
  SetTimeoutCommand(int timeout);
  virtual bool Execute();
};

// A move's progress toward its goal: stalled once the distance has not shrunk
// by a couple of pixels for half a second of game time, whatever blocks it.
class Progress
{
  float best;
  uint since;
public:
  Progress() : best(1e9f), since(0) { }
  bool Stalled(uint now, float distance);
};

// Walks until x is reached, or the walk stalls (a wall, a fighter, anything),
// steering any parachute drop on the way over x.
class WalkToCommand : public AICommand
{
  const float target_x;
  LRDirection direction;
  bool started;
  Progress progress;
public:
  WalkToCommand(float x) : target_x(x), direction(DIRECTION_RIGHT), started(false) { }
  virtual bool Execute();
};

// A jump (Action::ACTION_CHARACTER_JUMP, HIGH_JUMP or BACK_JUMP), once standing
// still (the engine ignores a jump on the move: Character::CanJump), done when
// it is off the ground (the action takes a frame or so).
class JumpCommand : public AICommand
{
  int action;
  uint deadline, sent;
public:
  JumpCommand(int action) : action(action), deadline(0), sent(0) { }
  virtual bool Execute();
};

// A click on the map: the target of an airstrike, a teleport, a girder...
class ClickCommand : public AICommand
{
  Point2i target;
public:
  ClickCommand(const Point2i& target) : target(target) { }
  virtual bool Execute();
};

class GirderAngleCommand : public AICommand
{
  float angle;
public:
  GirderAngleCommand(float angle) : angle(angle) { }
  virtual bool Execute();
};

// Holds the trigger down for a while (flamethrower, blowtorch, airhammer).
class HoldFireCommand : public CommandList
{
public:
  HoldFireCommand(uint ms);
};

// Lets a walking weapon (gnu, polecat, supertux) go off near a character.
// The active weapon's projectile, followed until the launcher is done with it: it
// uses its ammo up 2 s after the projectile is gone (TuxLauncher, GnuLauncher,
// PolecatLauncher::Refresh), and switching weapons before would leave that pending.
class ShotWatch
{
  bool seen;   // the projectile has been seen
  uint gone;   // when it was first missed after that
public:
  ShotWatch() : seen(false), gone(0) { }
  const PhysicalObj* Find();
  // With it nowhere: whether to stop waiting (a second for it to appear; then the launcher's time).
  bool Spent(uint now, uint start);
};

// Sets the walker off (second press) once it is next to its target (and not
// nearer one of us), or when time runs out with none of us within `blast` of
// it; then waits for the launcher to be done with it.
class DetonateNearCommand : public AICommand
{
  const Character * target;
  uint duration, start;
  float blast;
  bool set_off;
  ShotWatch watch;
public:
  DetonateNearCommand(const Character * target, uint ms, float blast) :
    target(target), duration(ms), start(0), blast(blast), set_off(false) { }
  virtual bool Execute();
};

// Pilots the supertux (just launched) along a route with left and right, sets
// it off at the route's end (ai::TuxSteer, ai::TuxDetonate) or when the time is
// up, and waits for the launcher to be done with it.
class SteerTuxCommand : public AICommand
{
  ai::TuxRoute route;
  ai::TuxPilot pilot;
  uint duration, start;
  int side;            // the key held: -1 left, 0 none, 1 right
  bool set_off;        // told to go off
  ShotWatch watch;
  void Hold(int new_side);
public:
  SteerTuxCommand(const ai::TuxRoute& route, uint ms)
    : route(route), duration(ms), start(0), side(0), set_off(false) { }
  virtual bool Execute();
};

// Flies the jetpack (already lit) to a point, then lets go of it.
class FlyToCommand : public AICommand
{
  Point2i target;
  int push;            // the first push: 1 right, -1 left
  uint duration, start;
  float cruise;  // the height it crosses at (ai::JetpackCruise)
  bool landing;  // the flight is over: settling down where it is
  int up, side; // keys held: up 0/1, side -1/0/1
  int tanks;     // it may burn, a refill in the air each
  bool lit;      // the jetpack was seen on
  uint refilled; // when it was last refilled in the air
  Progress progress;
  void Hold(int new_up, int new_side);
  void Click(); // the fire key: switches the jetpack on or off
  void Steer(float dx, float dy); // thrust toward a speed that brings it there (px off), no faster
public:
  FlyToCommand(const Point2i& target, uint ms, int tanks = 1)
    : target(target), duration(ms), start(0), cruise(0), landing(false), up(0), side(0), tanks(tanks), lit(false), refilled(0) { }
  virtual bool Execute();
};

namespace ai { struct World; }

// Swings on the ninja rope: hooks it along the aim, pumps the swing, and lets
// go once the flight from there is predicted to land, unhurt, by `target`.
class SwingToCommand : public AICommand
{
  const ai::World& world;
  int actor;           // index in the world's fighters
  Point2i target;
  int push;            // the first push: 1 right, -1 left
  uint duration, start;
  float closest;       // the nearest a predicted landing came to the target (px)
  int up, side;        // keys held: up (shorter rope) 0/1, side -1/0/1
  void Hold(int new_up, int new_side);
  bool Release();
public:
  SwingToCommand(const ai::World& world, int actor, const Point2i& target, int push, uint ms)
    : world(world), actor(actor), target(target), push(push), duration(ms), start(0), closest(1e9f), up(0), side(0) { }
  virtual bool Execute();
};

// A checkpoint between a plan's moves: compares what happened with what the
// plan expected (a few comparisons, no search) and reports a deviation.
class CheckpointCommand : public AICommand
{
  std::function<void()> check;
public:
  explicit CheckpointCommand(std::function<void()> check) : check(check) { }
  virtual bool Execute() { check(); return true; }
};

// A line said by a character, shown to every player (AIMind::Say).
class SayCommand : public AICommand
{
  const Character * speaker;
  int line;
  std::string subject;
public:
  SayCommand(const Character * speaker, int line, const std::string& subject)
    : speaker(speaker), line(line), subject(subject) { }
  virtual bool Execute();
};

#endif
