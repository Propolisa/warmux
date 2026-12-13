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
#include "ai/ai_brain.h"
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
#include "weapon/teleportation.h"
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

bool EngineTerrain::RulesTeleport(Vec at, bool* lands) const
{
  *lands = Teleportation::CanLandAt(ActiveCharacter(), Point2i(int(at.x), int(at.y)));
  return true;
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
  b.water_resist = p.GetWaterResistFactor().tofloat();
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
  // The weapon in hand, mid-use, has what is left of its ammo (read live); any
  // other is picked afresh, full.
  bool in_hand = &team == &ActiveTeam() && &team.GetWeapon() == &weapon;
  spec.left = in_hand ? std::max(0, std::min(spec.units, team.ReadNbUnits(type))) : spec.units;
  spec.usable = spec.ammo != 0 && (GetWorld().IsOpen() || weapon.CanBeUsedOnClosedMap());
  spec.min_angle = weapon.GetMinAngle().tofloat();
  spec.max_angle = weapon.GetMaxAngle().tofloat();
  spec.max_strength = weapon.GetMaxStrength().tofloat();
  const ConfigElementList* settings = weapon.GetConfig();
  spec.range = Setting(settings, type == Weapon::WEAPON_GRAPPLE ? "max_rope_length" : "range");
  spec.strength = Setting(settings, type == Weapon::WEAPON_GRAPPLE ? "push_force" : "strength");
  spec.damage = int(Setting(settings, "damage"));
  spec.turns = int(Setting(settings, "turns"));
  spec.shape.hands = HandsFor(Tool(type), AIMind::Get().Hands(int(type))); // where it was fired or swung from
  if (type == Weapon::WEAPON_FOOTBOMB) {
    spec.split.count = int(Setting(settings, "nb_fragments"));
    spec.split.depth = int(Setting(settings, "nb_recursions"));
    spec.split.spread = Setting(settings, "nb_angle_dispersion") * 3.14159265f / 180;
    spec.split.min_speed = Setting(settings, "nb_min_speed");
    spec.split.max_speed = Setting(settings, "nb_max_speed");
  } else if (type == Weapon::WEAPON_CLUSTER_BOMB) { // ClusterBomb::DoExplosion's own numbers
    spec.split.count = int(Setting(settings, "nb_fragments"));
    spec.split.depth = 1;
    spec.split.spread = 3.14159265f / 4;
    spec.split.min_speed = 10;
    spec.split.max_speed = 25;
    spec.split.fixed = spec.split.on_contact = true;
  }
  WeaponLauncher* launcher = dynamic_cast<WeaponLauncher*>(&weapon);
  if (launcher) {
    spec.blast = BlastOf(launcher->cfg());
    spec.timeout = float(launcher->cfg().timeout);
    spec.timer_settable = launcher->cfg().allow_change_timeout;
    if (type == Weapon::WEAPON_SUPERTUX)
      spec.speed = Setting(settings, "speed");
    if (WeaponProjectile* pr = launcher->GetProjectile()) {
      pr->ResetConstants(); // as WeaponProjectile::Shoot sends it (a flame is made with air hold of its own)
      spec.body = BodyOf(*pr);
      Shape& sh = spec.shape;
      sh.known = true;
      sh.w = pr->GetImageSize().x;
      sh.h = pr->GetImageSize().y;
      sh.hole = Vec(float(weapon.GetHoleDelta().x), float(weapon.GetHoleDelta().y));
      sh.on_ground = pr->ExplodesOnGround();
      sh.on_object = pr->ExplodesOnObject();
      sh.whole = type == Weapon::WEAPON_SUPERTUX;
      // As each projectile's Refresh turns its image.
      switch (type) {
      case Weapon::WEAPON_FOOTBOMB: sh.turn = Shape::SPIN; sh.spin = 4; break;
      case Weapon::WEAPON_CLUZOOKA: sh.turn = Shape::WHIRL; sh.spin = 4; break;
      default: sh.turn = Shape::ALONG; break;
      }
    }
  } else if (type == Weapon::WEAPON_SUICIDE || type == Weapon::WEAPON_AIR_ATTACK) { // one bomb's
    spec.blast.damage = Setting(settings, "damage");
    spec.blast.range = Setting(settings, "explosion_range");
    spec.blast.blast_range = Setting(settings, "blast_range");
    spec.blast.blast_force = Setting(settings, "blast_force");
    spec.speed = Setting(settings, "speed");
    spec.count = std::max(1, int(Setting(settings, "nbr_obus")));
    if (type == Weapon::WEAPON_SUICIDE)
      spec.timeout = 3.6f;  // it goes off when its sound ends (SUICIDE_SOUND_DURATION_IN_MS)
  } else if (type == Weapon::WEAPON_PARACHUTE) { // the canopy's hold on the air and wind; the keys' push
    spec.body.air_resist = Setting(settings, "air_resist_factor");
    spec.body.wind_factor = Setting(settings, "wind_factor");
    spec.strength = Setting(settings, "force_side_displacement");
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
  w.flood_y = map.water.IsActive()
                  ? float(map.GetHeight() - int(map.water.GetHeightWithin(GameTime::GetInstance()->Read(), 90000)) - 2)
                  : 1e9f;
  w.flood_y = std::min(w.flood_y, w.water_y);
  w.wave = 13 - 2;         // WAVE_HEIGHT_A + WAVE_HEIGHT_B, less water_y's 2
  w.open_sky = map.IsOpen();
  w.gravity = float(mode->gravity);
  w.wind = Wind::GetRef().GetStrength().tofloat();
  w.safe_fall = float(mode->safe_fall);
  w.death_blast = BlastOf(mode->death_explosion_cfg);
  w.fall_damage = float(mode->damage_per_fall_unit);
  w.turn_ms = 1000.f * float(mode->duration_turn);
  w.after_fire_ms = 1000.f * float(mode->duration_move_player);
  w.time_left_ms = Game::GetInstance()->ReadState() == Game::PLAYING
                   ? 1000.f * float(Game::GetInstance()->GetRemainingTime()) : w.turn_ms;
  w.walk_speed = 1000.f / std::max(1u, uint(mode->character.walking_pause));
  // Read from the mode file in radians; GameMode's own defaults are in degrees.
  auto rad = [](Double a) { float r = a.tofloat(); return std::fabs(r) > 7 ? r * 3.14159265f / 180 : r; };
  w.jumps[0] = { float(mode->character.jump_strength), rad(mode->character.jump_angle) };
  w.jumps[1] = { float(mode->character.super_jump_strength), rad(mode->character.super_jump_angle) };
  w.jumps[2] = { float(mode->character.back_jump_strength), rad(mode->character.back_jump_angle) };
  w.start_energy = std::max(1, int(mode->character.init_energy));
  w.max_energy = int(mode->character.max_energy);
  // As a player may (Mouse::ActionLeftClick): any time within the team when the
  // mode says always or within_team, else only before the turn's first action.
  // (Always would also allow an allied team's fighters: ours are what we play.)
  w.switch_mid_turn = mode->AllowChangeWithinTeam();
  w.can_choose_character = Game::GetInstance()->ReadState() == Game::PLAYING &&
                           (w.switch_mid_turn || (mode->AllowCharacterSelection() &&
                                                  !Game::GetInstance()->IsCharacterAlreadyChosen()));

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
      f.gravity = c->GetGravityFactor().tofloat();
      f.traits = TraitsOf(*c);
      // The hand as the body has it now, mirrored for the other facing.
      Point2i rel;
      c->GetRelativeHandPosition(rel);
      float body_w = float(Body::GetSize().x);
      float rx = c->GetDirection() == DIRECTION_RIGHT ? float(rel.x) : body_w - float(rel.x);
      // From the centre the AI uses (the test rectangle's), as GetHandPosition adds it to the corner.
      f.hand_right = Vec(float(c->GetX()) + rx - f.pos.x, float(c->GetY() + rel.y) - f.pos.y);
      f.hand_left = Vec(float(c->GetX()) + body_w - rx - f.pos.x, f.hand_right.y);
      Rectanglei box = c->GetTestRect();
      f.hit_lo = Vec(float(box.GetPositionX()), float(box.GetPositionY())) - f.pos;
      f.hit_hi = f.hit_lo + Vec(float(box.GetSizeX()), float(box.GetSizeY()));
      f.corner = Vec(float(c->GetX()), float(c->GetY())) - f.pos;
      if (f.alive) {
        info.alive++;
        info.energy += f.energy;
        if (!f.active) // as the body is, not under the low gravity the active one may have lit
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
    Rectanglei box = o->GetTestRect();
    t.lo = Vec(float(box.GetPositionX()), float(box.GetPositionY())) - t.pos;
    t.hi = t.lo + Vec(float(box.GetSizeX()), float(box.GetSizeY()));
    t.mass = o->GetMass().tofloat();
    const std::string& name = o->GetName();
    if (name == "mine") {
      t.kind = Thing::MINE;
      t.blast = BlastOf(MineConfig::GetRef());
      t.trigger = kPixelPerMeter * MineConfig::GetRef().detection_range.tofloat();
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

  // Mid-use of a weapon that holds the hand (a jetpack's fuel spent, say), a player
  // cannot change weapons: nor can the AI.
  bool locked = &team == &ActiveTeam() && !team.GetWeapon().CanChangeWeapon();
  for (Weapon* weapon : Game::GetInstance()->GetWeaponsList()->GetList()) {
    CaptureTool(w.tools[weapon->GetType()], *weapon, team);
    if (locked && weapon->GetType() != team.GetWeapon().GetType())
      w.tools[weapon->GetType()].usable = false;
  }
}

} // namespace ai
