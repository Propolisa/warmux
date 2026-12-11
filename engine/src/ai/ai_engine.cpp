/******************************************************************************
 *  Warmux is a convivial mass murder game.
 *  Copyright (C) 2001-2011 Warmux Team.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation; either version 2 of the License, or
 *  (at your option) any later version.
 ******************************************************************************
 * Reads the engine into the AI's world model (see ai_engine.h).
 *****************************************************************************/

#include "ai/ai_engine.h"
#include "character/body.h"
#include "character/character.h"
#include "game/game.h"
#include "game/game_mode.h"
#include "map/map.h"
#include "map/wind.h"
#include "object/objects_list.h"
#include "team/macro.h"
#include "team/team.h"
#include "tool/config_element.h"
#include "weapon/mine.h"
#include "weapon/weapon_launcher.h"
#include "weapon/weapons_list.h"

namespace ai {

// ai::Tool mirrors Weapon::Weapon_type.
static_assert(int(BAZOOKA) == int(Weapon::WEAPON_BAZOOKA) && int(SLAP) == int(Weapon::WEAPON_SLAP) &&
              int(MINE) == int(Weapon::WEAPON_MINE) && int(BOUNCE_BALL) == int(Weapon::WEAPON_BOUNCE_BALL) &&
              int(AIR_HAMMER) == int(Weapon::WEAPON_AIR_HAMMER) && int(TOOL_COUNT) == int(Weapon::LAST) + 1,
              "ai::Tool must follow Weapon::Weapon_type");

bool EngineTerrain::Solid(int x, int y) const
{
  return !GetWorld().IsInVacuum(x, y);
}

Who WhoIs(const Character& c)
{
  Who w;
  w.team = int(c.GetTeamIndex());
  w.index = int(c.GetCharacterIndex());
  return w;
}

Character* FindCharacter(Who who)
{
  std::vector<Team*>& teams = GetTeamsList().GetPlayingList();
  if (who.team < 0 || who.team >= (int)teams.size())
    return nullptr;
  return teams[who.team]->FindByIndex(who.index);
}

Traits TraitsOf(const Character& c)
{
  const Team& team = c.GetTeam();
  return MakeTraits(c.GetName(), team.GetDisposition(), team.GetCharacterDisposition(c.GetCharacterIndex()), Warn());
}

// A value of a weapon's settings, by its name in the game mode (0 if it has none).
static float Setting(const ConfigElementList* list, const char* name)
{
  if (!list)
    return 0;
  for (const ConfigElement* e : *list) {
    if (strcmp(e->m_name, name))
      continue;
    switch (e->m_type) {
    case ConfigElement::TYPE_INT: return float(*static_cast<const IntConfigElement*>(e)->m_val);
    case ConfigElement::TYPE_UINT: return float(*static_cast<const UintConfigElement*>(e)->m_val);
    case ConfigElement::TYPE_DOUBLE: return static_cast<const DoubleConfigElement*>(e)->m_val->tofloat();
    default: return 0;
    }
  }
  return 0;
}

static Blast BlastOf(const ExplosiveWeaponConfig& c)
{
  Blast b;
  b.damage = float(c.damage);
  b.range = c.explosion_range.tofloat();
  b.blast_range = c.blast_range.tofloat();
  b.blast_force = c.blast_force.tofloat();
  return b;
}

static Ballistics BodyOf(const PhysicalObj& p)
{
  Ballistics b;
  b.mass = p.GetMass().tofloat();
  b.wind_factor = p.GetWindFactor().tofloat();
  b.air_resist = p.GetAirResistFactor().tofloat();
  b.gravity_factor = p.GetGravityFactor().tofloat();
  b.rebounds = p.GetRebounding();
  b.rebound_factor = p.GetReboundingFactor().tofloat();
  b.radius = std::min(8.f, std::max(1.f, std::min(p.GetWidth(), p.GetHeight()) / 2.f));
  return b;
}

static void CaptureTool(ToolSpec& spec, Weapon& weapon, const Team& team)
{
  Weapon::Weapon_type type = weapon.GetType();
  spec.ammo = team.ReadNbAmmos(type);
  spec.units = std::max(1, int(weapon.ReadInitialNbUnit()));
  spec.usable = spec.ammo != 0 && (GetWorld().IsOpen() || weapon.CanBeUsedOnClosedMap());
  spec.min_angle = weapon.GetMinAngle().tofloat();
  spec.max_angle = weapon.GetMaxAngle().tofloat();
  spec.max_strength = weapon.GetMaxStrength().tofloat();
  const ConfigElementList* settings = weapon.GetConfig();
  spec.range = Setting(settings, "range");
  spec.strength = Setting(settings, "strength");
  spec.damage = int(Setting(settings, "damage"));
  WeaponLauncher* launcher = dynamic_cast<WeaponLauncher*>(&weapon);
  if (launcher) {
    spec.blast = BlastOf(launcher->cfg());
    spec.timeout = float(launcher->cfg().timeout);
    spec.timer_settable = launcher->cfg().allow_change_timeout;
    if (launcher->GetProjectile())
      spec.body = BodyOf(*launcher->GetProjectile());
  } else if (type == Weapon::WEAPON_SUICIDE) {
    spec.blast.damage = Setting(settings, "damage");
    spec.blast.range = Setting(settings, "explosion_range");
    spec.blast.blast_range = Setting(settings, "blast_range");
    spec.blast.blast_force = Setting(settings, "blast_force");
    spec.timeout = 3.6f;  // it goes off when its sound ends (SUICIDE_SOUND_DURATION_IN_MS)
  }
}

void Capture(World& w, const Team& team)
{
  GameMode* mode = GameMode::GetInstance();
  Map& map = GetWorld();
  static EngineTerrain terrain;
  w = World();
  w.terrain = &terrain;
  w.width = map.GetWidth();
  w.height = map.GetHeight();
  w.water_y = map.water.IsActive() ? float(map.GetHeight() - int(map.water.GetSelfHeight()) - 2) : 1e9f;
  w.open_sky = map.IsOpen();
  w.gravity = float(mode->gravity);
  w.wind = Wind::GetRef().GetStrength().tofloat();
  w.safe_fall = float(mode->safe_fall);
  w.fall_damage = float(mode->damage_per_fall_unit);
  w.max_energy = int(mode->character.max_energy);
  w.can_choose_character = mode->AllowCharacterSelection() && Game::GetInstance()->ReadState() == Game::PLAYING &&
                           !Game::GetInstance()->IsCharacterAlreadyChosen();

  int team_index = 0;
  FOR_EACH_TEAM(t) {
    TeamInfo info;
    info.id = (*t)->GetId();
    info.name = (*t)->GetName();
    info.player = (*t)->GetPlayerName();
    info.group = int((*t)->GetGroup());
    info.ai = (*t)->IsAI();
    info.local_ai = (*t)->IsLocalAI();
    FOR_EACH_LIVING_AND_DEAD_CHARACTER(*t, c) {
      Fighter f;
      f.who.team = team_index;
      f.who.index = int(c->GetCharacterIndex());
      f.name = c->GetName();
      f.pos = Vec(float(c->GetCenterX()), float(c->GetCenterY()));
      f.w = float(c->GetWidth());
      f.h = float(c->GetHeight());
      f.energy = c->GetEnergy();
      f.alive = !c->IsDead();
      f.active = c->IsActiveCharacter();
      f.poisoned = c->IsDiseased() ? int(c->GetDiseaseDamage()) : 0;
      f.traits = TraitsOf(*c);
      // The hand as the body has it now, mirrored for the other facing.
      Point2i rel;
      c->GetRelativeHandPosition(rel);
      float body_w = float(Body::GetSize().x);
      float rx = c->GetDirection() == DIRECTION_RIGHT ? float(rel.x) : body_w - float(rel.x);
      f.hand_right = Vec(rx - f.w / 2, float(rel.y) - f.h / 2);
      f.hand_left = Vec(body_w - rx - f.w / 2, f.hand_right.y);
      Rectanglei box = c->GetTestRect();
      f.hit_lo = Vec(float(box.GetPositionX()), float(box.GetPositionY())) - f.pos;
      f.hit_hi = f.hit_lo + Vec(float(box.GetSizeX()), float(box.GetSizeY()));
      if (f.alive) {
        info.alive++;
        info.energy += f.energy;
        w.fighter_body = BodyOf(*c);
      }
      w.fighters.push_back(f);
    }
    w.teams.push_back(info);
    team_index++;
  }

  FOR_EACH_OBJECT(it) {
    const PhysicalObj* o = *it;
    if (o->IsDead() || o->IsGhost())
      continue;
    Thing t;
    t.pos = Vec(float(o->GetCenterX()), float(o->GetCenterY()));
    const std::string& name = o->GetName();
    if (name == "mine") {
      t.kind = Thing::MINE;
      t.blast = BlastOf(MineConfig::GetRef());
    } else if (name == "barrel") {
      t.kind = Thing::BARREL;
      t.blast = BlastOf(mode->barrel_explosion_cfg);
    } else if (name == "bonus_box") {
      t.kind = Thing::WEAPON_CRATE;
    } else if (name == "medkit") {
      t.kind = Thing::MEDKIT;
    } else {
      continue;
    }
    w.things.push_back(t);
  }

  for (Weapon* weapon : Game::GetInstance()->GetWeaponsList()->GetList())
    CaptureTool(w.tools[weapon->GetType()], *weapon, team);
}

} // namespace ai
