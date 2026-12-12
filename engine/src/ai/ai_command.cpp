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
 * Contains AICommand implementations which can be used to let the AI send actions.
 *****************************************************************************/

#include <WARMUX_action.h>
#include "ai/ai_ballistics.h"
#include "ai/ai_brain.h"
#include "ai/ai_planner.h"
#include "ai/ai_command.h"
#include "character/character.h"
#include "game/game.h"
#include "game/game_mode.h"
#include "game/game_time.h"
#include "include/action_handler.h"
#include "object/objects_list.h"
#include "team/macro.h"
#include "team/team.h"
#include "team/teams_list.h"
#include "weapon/jetpack.h"
#include "weapon/weapon_launcher.h"

// Aiming never waits longer than this (a weapon's limit can stop the crosshair short).
static const uint ANGLE_TIMEOUT_MS = 3000;

IncreaseAngleCommand::IncreaseAngleCommand(float target_angle, bool slowly):
  target_angle(target_angle),
  slowly(slowly),
  is_increasing(false),
  deadline(0)
{
  // Do nothing.
}

bool IncreaseAngleCommand::Execute()
{
  float current_angle = ActiveCharacter().GetAbsFiringAngle().tofloat();
  uint now = GameTime::GetInstance()->Read();
  if (!deadline)
    deadline = now + ANGLE_TIMEOUT_MS;
  if (current_angle >= target_angle || now > deadline) { // a limit of the weapon stops it short
    if (is_increasing) {
      Action *a = new Action(Action::ACTION_CHARACTER_STOP_MOVING_DOWN);
      a->Push(slowly);
      ActionHandler::GetInstance()->NewAction(a);
    }
    return true;
  } else {
    if (!is_increasing) {
      Action *a = new Action(Action::ACTION_CHARACTER_START_MOVING_DOWN);
      a->Push(slowly);
      ActionHandler::GetInstance()->NewAction(a);
      is_increasing = true;
    }
    return false;
  }
}

DecreaseAngleCommand::DecreaseAngleCommand(float target_angle, bool slowly):
  target_angle(target_angle),
  slowly(slowly),
  is_decreasing(false),
  deadline(0)
{
  // Do nothing.
}


bool DecreaseAngleCommand::Execute()
{
  float current_angle = ActiveCharacter().GetAbsFiringAngle().tofloat();
  uint now = GameTime::GetInstance()->Read();
  if (!deadline)
    deadline = now + ANGLE_TIMEOUT_MS;
  if (current_angle <= target_angle || now > deadline) {
    if (is_decreasing) {
      Action *a = new Action(Action::ACTION_CHARACTER_STOP_MOVING_UP);
      a->Push(slowly);
      ActionHandler::GetInstance()->NewAction(a);
    }
    return true;
  } else {
    if (!is_decreasing) {
      Action *a = new Action(Action::ACTION_CHARACTER_START_MOVING_UP);
      a->Push(slowly);
      ActionHandler::GetInstance()->NewAction(a);
      is_decreasing = true;
    }
    return false;
  }
}

CommandList::~CommandList() {
  while (commands.size() > 0) {
    AICommand * command = commands.front();
    commands.pop();
    delete command;
  }
}

bool CommandList::Execute()
{
  while (!commands.empty()) {
    AICommand * command = commands.front();
    if (command->Execute()) {
      commands.pop();
      delete command;
    } else {
      return false;
    }
  }
  return true;
}

SetWeaponAngleCommand::SetWeaponAngleCommand(float angle):target_angle(angle)
{
  // do nothing
}

bool SetWeaponAngleCommand::Execute()
{
  bool first_call = commands.Size() == 0;
  if (first_call) {
    float current_angle = ActiveCharacter().GetAbsFiringAngle().tofloat();
    if (current_angle > target_angle) {
      commands.Add(new DecreaseAngleCommand(target_angle, false));
      commands.Add(new IncreaseAngleCommand(target_angle, true));
    } else if (current_angle < target_angle) {
      commands.Add(new IncreaseAngleCommand(target_angle, false));
      commands.Add(new DecreaseAngleCommand(target_angle, true));
    } else {
      ASSERT(current_angle == target_angle);
      return true;
    }
  }
  return commands.Execute();
}

bool StartShootingCommand::Execute()
{
  Action *a = new Action(Action::ACTION_WEAPON_START_SHOOTING);
  ActionHandler::GetInstance()->NewAction(a);
  return true;
}

bool StopShootingCommand::Execute()
{
  Action *a = new Action(Action::ACTION_WEAPON_STOP_SHOOTING);
  ActionHandler::GetInstance()->NewAction(a);
  return true;
}

StartMovingCommand::StartMovingCommand(LRDirection direction, bool slowly):
  direction(direction),
  slowly(slowly)
{
  // do nothing
}

bool StartMovingCommand::Execute()
{
  Action *a;
  if (direction == DIRECTION_LEFT)
    a = new Action(Action::ACTION_CHARACTER_START_MOVING_LEFT);
  else
    a = new Action(Action::ACTION_CHARACTER_START_MOVING_RIGHT);
  a->Push(slowly ? 1 : 0);
  ActionHandler::GetInstance()->NewAction(a);
  return true;
}

StopMovingCommand::StopMovingCommand(LRDirection direction, bool slowly):
  direction(direction),
  slowly(slowly)
{
  // do nothing
}

bool StopMovingCommand::Execute()
{
  Action *a;
  if (direction == DIRECTION_LEFT)
    a = new Action(Action::ACTION_CHARACTER_STOP_MOVING_LEFT);
  else
    a = new Action(Action::ACTION_CHARACTER_STOP_MOVING_RIGHT);
  a->Push(slowly ? 1 : 0);
  ActionHandler::GetInstance()->NewAction(a);
  return true;
}

SetDirectionCommand::SetDirectionCommand(LRDirection direction):
  direction(direction),
  commands(NULL)
{
}

bool SetDirectionCommand::Execute()
{
  if (commands == NULL) {
    if (ActiveCharacter().GetDirection() == direction) {
      return true;
    } else {
      commands = new CommandList();
      commands->Add(new StartMovingCommand(direction, true));
      // Let one frame pass so that the movement get noticed.
      commands->Add(new DoNothingCommand(1));
      commands->Add(new StopMovingCommand(direction, true));
    }
  }
  return commands->Execute();
}

SetDirectionCommand::~SetDirectionCommand()
{
  if (commands)
    delete commands;
};

DoNothingCommand::DoNothingCommand(uint duration_in_ms):
  duration(duration_in_ms),
  start_time(0)
{
  // nothing else to do
}

bool DoNothingCommand::Execute()
{
  uint now = GameTime::GetInstance()->Read();
  if (!start_time) {
    start_time = now;
  }
  return (now >= start_time + duration);
}

SelectWeaponCommand::SelectWeaponCommand(Weapon::Weapon_type weapon):
  weapon(weapon)
{
  // do nothing
}

// The weapon in hand, picked again from the menu as a player may, to re-arm it:
// a spent one (its last unit used, the turn still going), or a jetpack's part-used
// tank, switched off (switching it on costs an ammo however full the tank is).
static bool Rearm(const Weapon& w)
{
  const JetPack* jet = dynamic_cast<const JetPack*>(&w);
  int units = ActiveTeam().ReadNbUnits();
  return w.EnoughAmmo() && units < int(w.ReadInitialNbUnit()) && (units == 0 || (jet && !jet->IsActive()));
}

bool SelectWeaponCommand::Execute()
{
  const Weapon& hand = ActiveTeam().GetWeapon();
  if ((weapon == hand.GetType() && !Rearm(hand)) || !hand.CanChangeWeapon())
    return true; // as for a player: no change while the weapon in hand holds it
  Action * a = new Action(Action::ACTION_PLAYER_CHANGE_WEAPON, weapon);
  ActionHandler::GetInstance()->NewAction(a);
  return true;
}

SelectCharacterCommand::SelectCharacterCommand(const Character * character):
  character(character)
{
  // do nothing
}

bool SelectCharacterCommand::Execute()
{
  if (character->IsActiveCharacter())
    return true;
  ActionHandler::GetInstance()->NewActionActiveCharacter(&character->GetTeam(), character->GetCharacterIndex());
  return true;
}

WaitForStrengthCommand::WaitForStrengthCommand(float target_strength):
target_strength(target_strength)
{
  // do nothing
}

bool WaitForStrengthCommand::Execute()
{
  const Weapon& weapon = ActiveTeam().GetWeapon();
  uint now = GameTime::GetInstance()->Read();
  if (!charging) {
    // The start of the shot is an action: it plays a step or two later.
    if (!deadline)
      deadline = now + 1000;
    charging = weapon.IsLoading();
    return !charging && now > deadline;
  }
  // Done at the strength, or when the weapon stopped charging (full, or fired).
  return weapon.GetStrength().tofloat() >= target_strength || !weapon.IsLoading();
}

SetTimeoutCommand::SetTimeoutCommand(int timeout):
  timeout(timeout)
{
  // do nothing
}

bool SetTimeoutCommand::Execute()
{
  Action * a = new Action(Action::ACTION_WEAPON_SET_TIMEOUT, timeout);
  ActionHandler::GetInstance()->NewAction(a);
  return true;
}

static void Send(Action* a)
{
  ActionHandler::GetInstance()->NewAction(a);
}

bool Progress::Stalled(uint now, float distance)
{
  if (!since || distance < best - 2) {
    best = std::min(best, distance);
    since = now;
  }
  return now - since > 500;
}

bool WalkToCommand::Execute()
{
  uint now = GameTime::GetInstance()->Read();
  int x = ActiveCharacter().GetCenter().x;
  if (!started) {
    if (std::abs(x - int(target_x)) <= 3)
      return true;
    direction = (target_x > x) ? DIRECTION_RIGHT : DIRECTION_LEFT;
    StartMovingCommand(direction, false).Execute();
    started = true;
  }
  // Off an edge under the parachute: steered over x until it lands, against the
  // wind (the side force stays as the last key held set it: Parachute::Refresh).
  if (ActiveCharacter().FootsInVacuum() && ActiveTeam().GetWeapon().GetType() == Weapon::WEAPON_PARACHUTE) {
    LRDirection want = target_x > x ? DIRECTION_RIGHT : DIRECTION_LEFT;
    if (want != direction) {
      StopMovingCommand(direction, false).Execute();
      StartMovingCommand(want, false).Execute();
      direction = want;
    }
    progress = Progress(); // walking on from where it lands
    return false;
  }
  bool there = (direction == DIRECTION_RIGHT) ? x >= target_x - 2 : x <= target_x + 2;
  bool stuck = progress.Stalled(now, std::fabs(target_x - x));
  if (!there && !stuck)
    return false;
  StopMovingCommand(direction, false).Execute();
  return true;
}

bool WaitForShotCommand::Execute()
{
  uint now = GameTime::GetInstance()->Read();
  if (!deadline)
    deadline = now + ms;
  return Game::GetInstance()->ReadState() != Game::PLAYING || now > deadline;
}

bool JumpCommand::Execute()
{
  uint now = GameTime::GetInstance()->Read();
  if (sent)
    return !ActiveCharacter().CanJump() || now > sent + 500;
  if (!deadline)
    deadline = now + 1500;
  if (!ActiveCharacter().CanJump() && now < deadline)
    return false;
  Send(new Action(Action::Action_t(action)));
  sent = now;
  return false;
}

bool ClickCommand::Execute()
{
  Action* a = new Action(Action::ACTION_WEAPON_SET_TARGET);
  a->Push(target);
  Send(a);
  return true;
}

bool GirderAngleCommand::Execute()
{
  Send(new Action(Action::ACTION_WEAPON_CONSTRUCTION, Double(angle)));
  return true;
}

HoldFireCommand::HoldFireCommand(uint ms)
{
  Add(new StartShootingCommand());
  Add(new DoNothingCommand(ms));
  Add(new StopShootingCommand());
}

const PhysicalObj* ShotWatch::Find()
{
  const Weapon* weapon = &ActiveTeam().GetWeapon();
  const PhysicalObj* shot = NULL;
  bool swims = weapon->GetType() == Weapon::WEAPON_SUPERTUX; // drowned, a tux swims on
  FOR_EACH_OBJECT(it) {
    const WeaponProjectile* p = dynamic_cast<const WeaponProjectile*>(*it);
    if (p && p->launcher == weapon && (!p->IsDead() || (swims && p->IsDrowned())))
      shot = p;
  }
  if (shot)
    seen = true, gone = 0;
  return shot;
}

bool ShotWatch::Spent(uint now, uint start)
{
  if (!seen)
    return now - start > 1000;
  if (!gone)
    gone = now;
  return now - gone > 2100 || Game::GetInstance()->ReadState() != Game::PLAYING;
}

// A second press sets the projectile off.
static void SetOff()
{
  Send(new Action(Action::ACTION_WEAPON_START_SHOOTING));
  Send(new Action(Action::ACTION_WEAPON_STOP_SHOOTING));
}

bool DetonateNearCommand::Execute()
{
  uint now = GameTime::GetInstance()->Read();
  if (!start)
    start = now;
  const PhysicalObj* walker = watch.Find();
  if (!walker)
    return watch.Spent(now, start);
  float to_target = float(walker->GetCenter().Distance(target->GetCenter()));
  bool near = !target->IsDead() && to_target < ai::kWalkerNear;
  // Not nearer one of us than its target, nor on time within its blast of one
  // of us: a walker hops either way at random, and may have come back.
  float to_us = 1e9f;
  FOR_ALL_LIVING_CHARACTERS(team, c)
    if ((*team)->GetGroup() == ActiveTeam().GetGroup())
      to_us = std::min(to_us, float(walker->GetCenter().Distance(c->GetCenter())));
  bool by_us = to_us < blast;
  if (!set_off && ((near && to_us > to_target) || (now - start >= duration && !by_us))) {
    SetOff();
    set_off = true;
  }
  return false;
}

void SteerTuxCommand::Hold(int new_side)
{
  if (new_side == side)
    return;
  if (side)
    StopMovingCommand(side < 0 ? DIRECTION_LEFT : DIRECTION_RIGHT, true).Execute();
  if (new_side)
    StartMovingCommand(new_side < 0 ? DIRECTION_LEFT : DIRECTION_RIGHT, true).Execute();
  side = new_side;
}

bool SteerTuxCommand::Execute()
{
  uint now = GameTime::GetInstance()->Read();
  if (!start)
    start = now;
  const PhysicalObj* tux = watch.Find();
  if (!tux) { // not shot yet, or gone off
    Hold(0);
    return watch.Spent(now, start);
  }
  if (set_off)
    return false;
  ai::Vec at(float(tux->GetCenterX()), float(tux->GetCenterY()));
  if (ai::TuxDetonate(route, at, &pilot) || now - start > duration) {
    Hold(0);
    SetOff();
    set_off = true;
    return false;
  }
  // Its heading as its push shows it (SuperTux::Refresh), or its speed before the first push.
  Point2d push = tux->GetExternForce();
  Point2d along = push.x.IsNotZero() || push.y.IsNotZero() ? push : tux->GetSpeedXY();
  Hold(ai::TuxSteer(route, at, along.ComputeAngle().tofloat(), &pilot));
  return false;
}

void FlyToCommand::Hold(int new_up, int new_side)
{
  if (new_up != up)
    Send(new Action(new_up ? Action::ACTION_CHARACTER_START_MOVING_UP : Action::ACTION_CHARACTER_STOP_MOVING_UP, 0));
  if (new_side != side) {
    if (side)
      StopMovingCommand(side < 0 ? DIRECTION_LEFT : DIRECTION_RIGHT, false).Execute();
    if (new_side)
      StartMovingCommand(new_side < 0 ? DIRECTION_LEFT : DIRECTION_RIGHT, false).Execute();
  }
  up = new_up;
  side = new_side;
}

bool FlyToCommand::Execute()
{
  uint now = GameTime::GetInstance()->Read();
  Point2i pos = ActiveCharacter().GetCenter();
  if (!start) {
    start = now;
    cruise = ai::JetpackCruise(ai::Vec(pos.x, pos.y), ai::Vec(target.x, target.y));
  }
  Point2i d = target - pos;
  bool grounded = !ActiveCharacter().FootsInVacuum();
  const Weapon& hand = ActiveTeam().GetWeapon();
  const JetPack* jet = dynamic_cast<const JetPack*>(&hand);
  bool on = jet && jet->IsActive();
  // The fire key's click (the plan's) reaches the jetpack a frame or so later.
  if (!on && !lit) {
    if (now - start < 1000)
      return false;
    landing = true; // it never lit
  }
  lit = lit || on;
  // Nearly dry in the air with tanks to spare: off (a full tank, as picking it again
  // gives) and on again (an ammo), as a player does.
  if (on && !landing && tanks > 1 && now >= refilled + 500 && ActiveTeam().ReadNbUnits() <= 3 && hand.EnoughAmmo()) {
    tanks--;
    refilled = now;
    Click();
    Click();
    return false;
  }
  bool fuel = on && (now < refilled + 500 || hand.EnoughAmmoUnit()); // a dry tank switches itself off
  if (landing && (grounded || !fuel)) {
    Hold(0, 0);
    if (on)
      Click(); // switch the jetpack off (refilled for later, while there is ammo); a dry one is off already
    return true;
  }
  if (landing) { // straight down, gently
    Steer(0, 1e9f);
    return false;
  }
  bool across = std::abs(d.x) > 12;
  // What is left of the way: up to the cruise height, across, down.
  float left = across ? std::max(0.f, pos.y - cruise) + std::abs(d.x) + (target.y - cruise) : std::abs(d.y);
  if ((!across && std::abs(d.y) < 16) || now - start > duration || !fuel || progress.Stalled(now, left))
    landing = true; // there, or no further: never let go in the air
  // The way the planner checked: up to the cruise height, across at it, then down onto the target.
  if (across && pos.y > cruise + 20)
    Steer(0, cruise - pos.y);
  else if (across)
    Steer(float(d.x), cruise - pos.y);
  else
    Steer(float(d.x), float(d.y));
  return false;
}

void FlyToCommand::Click()
{
  Send(new Action(Action::ACTION_WEAPON_START_SHOOTING));
  Send(new Action(Action::ACTION_WEAPON_STOP_SHOOTING));
}

void FlyToCommand::Steer(float dx, float dy)
{
  // Speeds (m/s) that close the gap in about half a second, capped: the jetpack has
  // no brakes but its thrust, so it must never go faster than it can stop.
  const float kPxPerMps = 20, kMax = 6, kDown = 3, kDeadband = 0.5f;
  Point2d v = ActiveCharacter().GetSpeed();
  float want_x = std::max(-kMax, std::min(kMax, dx / kPxPerMps));
  float want_y = std::max(-kMax, std::min(kDown, dy / kPxPerMps));
  float vx = v.x.tofloat(), vy = v.y.tofloat();
  int new_side = vx < want_x - kDeadband ? 1 : vx > want_x + kDeadband ? -1 : 0;
  Hold(vy > want_y ? 1 : 0, new_side); // thrust only lifts: gravity does the rest
}

void SwingToCommand::Hold(int new_up, int new_side)
{
  if (new_up != up)
    Send(new Action(new_up ? Action::ACTION_WEAPON_START_MOVING_UP : Action::ACTION_WEAPON_STOP_MOVING_UP));
  if (new_side != side) {
    if (side)
      Send(new Action(side < 0 ? Action::ACTION_WEAPON_STOP_MOVING_LEFT : Action::ACTION_WEAPON_STOP_MOVING_RIGHT));
    if (new_side)
      Send(new Action(new_side < 0 ? Action::ACTION_WEAPON_START_MOVING_LEFT : Action::ACTION_WEAPON_START_MOVING_RIGHT));
  }
  up = new_up;
  side = new_side;
}

bool SwingToCommand::Release()
{
  Hold(0, 0);
  Send(new Action(Action::ACTION_WEAPON_START_SHOOTING)); // another click lets go of it
  Send(new Action(Action::ACTION_WEAPON_STOP_SHOOTING));
  return true;
}

bool SwingToCommand::Execute()
{
  uint now = GameTime::GetInstance()->Read();
  Character& me = ActiveCharacter();
  Point2i pos = me.GetCenter();
  if (!start) {
    start = now;
    Send(new Action(Action::ACTION_WEAPON_START_SHOOTING)); // a click hooks the rope
    Send(new Action(Action::ACTION_WEAPON_STOP_SHOOTING));
    return false;
  }
  bool hooked = me.GetMotionType() == Pendulum;
  if (!hooked)
    return now - start > 500; // missed, or let go
  // The swing's speed (m/s): what letting go now leaves with (Physics::UnsetPhysFixationPoint).
  float a = me.GetRopeAngle().tofloat(), v = (me.GetRopeLength() * me.GetAngularSpeed()).tofloat();
  ai::Vec speed(v * std::cos(a), -v * std::sin(a));
  ai::Work work;
  ai::Flight f = ai::Knock(world, actor, ai::Vec(float(pos.x), float(pos.y)), speed, work);
  bool lands = f.end == ai::Flight::GROUND && f.impact_speed < world.safe_fall && f.pos.y < world.water_y - 30;
  float miss = lands ? std::hypot(f.pos.x - target.x, f.pos.y - target.y) : 1e9f;
  // Let go on the mark, or (the swing settled) at the nearest it comes.
  bool settled = now - start > duration / 2;
  if (miss < 30 || (settled && miss <= closest + 8))
    return Release();
  closest = std::min(closest, miss);
  if (now - start > duration + 4000 && lands) // nowhere good: anywhere dry
    return Release();
  // Climb off the ground, then pump: push along the swing (the planned way when nearly still).
  float feet = pos.y + world.fighters[actor].h / 2;
  if (world.GroundBelow(ai::Vec(float(pos.x), feet - 2)) - feet < ai::kSwingClearance && !side) {
    Hold(1, 0);
    return false;
  }
  Hold(0, std::fabs(speed.x) < 0.5f ? push : (speed.x > 0 ? 1 : -1));
  return false;
}

bool SayCommand::Execute()
{
  AIMind::Get().Say(*speaker, line, subject);
  return true;
}
