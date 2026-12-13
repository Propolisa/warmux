/******************************************************************************
 *  Warmux is a convivial mass murder game.
 *  Copyright (C) 2001-2011 Warmux Team.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation; either version 2 of the License, or
 *  (at your option) any later version.
 ******************************************************************************
 * The AI in the game.
 *
 * AIMind (one per game) remembers: every peer feeds it the same events from
 * the simulation (damage, deaths, turns, weapons used), so the ledger is the
 * same everywhere, though only the machine that runs an AI team reads it.
 * After each turn it lets the local AI characters react (a line, a revenge
 * vow). Lines travel as ACTION_AI_SAY, frame-less like chat, and each peer
 * shows them in its own language.
 *
 * AIBrain (one per local AI team) plays the team's turns: it reads the world
 * (ai_engine.h), maybe picks a gag, thinks a slice per simulation step (a
 * fixed amount of work, so the same game gives the same thoughts on any
 * device, and no frame stalls), then plays the plan as ordinary actions.
 *
 * Network: an AI team is local to one machine, which alone runs its brain,
 * draws its random numbers (RandomLocal, never RandomSync) and sends its
 * actions; the others only see the actions, as from a human.
 *****************************************************************************/

#ifndef AI_BRAIN_H
#define AI_BRAIN_H

#include <cstdint>
#include <map>
#include <memory>
#include <string>
#include <WARMUX_point.h>
#include "ai/ai_gags.h"
#include "ai/ai_player.h"
#include "ai/ai_planner.h"

class Action;
class AICommand;
class CommandList;
class Character;
class Team;

class AIMind
{
  ai::Memory memory;
  ai::Director director;
  bool react = false;          // a turn ended: local AIs may react
  long uses = 0;               // weapons and tools gone off, all game (Used)
  uint32_t seed = 1;           // Roll()'s state
  // Per character key: its last vow, on a character or a whole team.
  struct Vowed { int turn = -100; ai::Who on; int team = -1; };
  std::vector<Vowed> vowed;
  ai::Vec expected{-1, -1};    // where the last shot should go off (calibration)
  // Grave plans under way (local AIs'): who dug for whom, and when.
  struct Grave { ai::Who digger, victim; int turn; };
  std::vector<Grave> graves;
  ai::Who paid_digger;         // a grave that paid off, to be gloated over
  std::string paid_victim;
  ai::Who kept_vower;          // a vow that came true, to be said so
  std::string kept_victim;
  std::string expected_what;
  // Hands seen firing, per weapon type, by aim (see ai::HandSample).
  std::map<int, std::vector<ai::HandSample>> hands;

  void React();
  bool Vow(const ai::World& world, int fighter);

public:
  static AIMind& Get();
  const ai::Memory& Memory() const { return memory; }
  ai::Director& Gags() { return director; }
  static float Roll();         // uniform [0, 1); local AIs only (never RandomSync)

  // From the simulation, on every peer.
  void GameStarted();
  void TurnStarted(const Team& team);
  void Hurt(const Character& victim, const Character* dealer, int amount, bool fatal);
  void Used(int weapon_type);
  long Uses() const { return uses; } // weapons and tools used so far (a count: did it go off?)
  // A projectile leaves `who`'s hand (WeaponProjectile::Shoot): where the hand is at that aim.
  void Fired(const Character& who, int weapon_type, int hand_x, int hand_y);
  const std::vector<ai::HandSample>& Hands(int weapon_type) { return hands[weapon_type]; }
  // An explosion (ApplyExplosion), on every peer: checks the last shot's prediction.
  // `lost`: the shot left the map or drowned there instead.
  void Exploded(int x, int y, const char* lost = nullptr);
  // The local AI's shot is expected to go off here (calibration log).
  void Expect(const ai::Vec& at, const std::string& what) { expected = at; expected_what = what; }
  // A local AI's grave plan starts (its payoff is said when the victim dies soon after).
  void Dug(const ai::Who& digger, const ai::Who& victim) { graves.push_back({ digger, victim, memory.Turn() }); }
  // Each simulation step, on every peer (local AIs react, outside action execution).
  void Refresh();

  // A local AI character says a line (ai::Lines()), to everyone.
  void Say(const Character& who, int line, const std::string& subject);
  // ACTION_AI_SAY: shows it.
  static void Said(Action* a);
};

class AIBrain : public AIPlayer
{
  Team& team;
  const ai::Skill& skill;
  enum Phase { WAITING, THINKING, ACTING, FINISHED } phase;
  ai::World world;
  ai::DistanceField field;     // this turn's, shared by its moves
  std::unique_ptr<ai::Planner> planner;
  ai::Plan plan;
  std::unique_ptr<AICommand> command;
  int moves;                   // plans played this turn
  int stalls;                  // of them, moves that got nowhere
  bool desperate; // the turn's last shot taken (nothing else ended it)
  bool closing;                // the turn's moves are spent: the next plan is its last (a shot, if any)
  Point2i last_at;             // where the last plan started
  long uses_at_play = 0;       // AIMind::Uses() when the plan began: its tool went off if it grew
  uint played_at = 0;          // when it began (game time)
  int tries = 0;               // last shots tried this turn (one the engine would not take: another)
  std::vector<int> refused;    // this turn's tools the engine would not fire: not planned again
  bool has_goal;               // the last plan's first move, and where it headed
  ai::Vec goal;
  std::vector<ai::Vec> blocked; // this turn's moves that got stuck short of their goal
  std::shared_ptr<const ai::Plan> follow; // the shot the last move was made for
  std::vector<ai::Who> played;  // this turn's fighters, in the order they acted (mid-turn switches)
  ai::Who owed{ -1, -1 };       // the fighter a handover made way for
  std::vector<ai::Vec> visited; // where this turn's moves started: not gone back to (no to and fro)
  uint32_t since;                // game time the phase began
  ai::Director::Choice gag;    // a gag waiting for the plan (flavour, bias)
  int actor;
  std::string deviation;       // set by a checkpoint: the plan went wrong mid-move
  ai::Tool intent = ai::NO_TOOL; // the tool of a plan cut short (re-aimed first)
  int replans = 0;             // this turn

  void Begin();
  void Checkpoints(CommandList* list, const ai::Plan& p, const ai::Step& s, bool acts_later);
  void Replan();
  float Retune(const ai::Plan& p, float strength);
  void Decide();
  void Play(ai::Plan p);
  void Refuse();
  AICommand* Compile(const ai::Plan& p);
  void SayLine(ai::Plan& p, const ai::Director::Choice& c) const;

public:
  AIBrain(Team& team, const std::string& ai_name);
  virtual ~AIBrain();
  virtual void PrepareTurn();
  virtual void Refresh();
};

#endif
