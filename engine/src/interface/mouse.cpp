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
 * Mouse management
 *****************************************************************************/

#include <WARMUX_point.h>

#include "character/character.h"
#include "game/config.h"
#include "game/game.h"
#include "game/game_mode.h"
#include "game/game_time.h"
#include "graphic/video.h"
#include "include/app.h"
#include "include/action_handler.h"
#include "interface/cursor.h"
#include "interface/interface.h"
#include "interface/mouse.h"
#include "interface/mouse_cursor.h"
#include "map/camera.h"
#include "map/map.h"
#include "replay/replay.h"
#include "team/macro.h"
#include "team/team.h"
#include "team/teams_list.h"
#include "tool/resource_manager.h"
#include "weapon/weapon.h"

#define MOUSE_CLICK_SQUARE_DISTANCE 5*5
#define LONG_CLICK_DURATION 600
#define DOUBLE_CLICK_DURATION 300
#define DOUBLE_CLICK_SQUARE_DISTANCE 25

std::string __pointers[] = {
  "mouse/pointer_standard",
  "mouse/pointer_select",
  "mouse/pointer_move",
  "mouse/pointer_arrow_up",
  "mouse/pointer_arrow_up_right",
  "mouse/pointer_arrow_up_left",
  "mouse/pointer_arrow_down",
  "mouse/pointer_arrow_down_right",
  "mouse/pointer_arrow_down_left",
  "mouse/pointer_arrow_right",
  "mouse/pointer_arrow_left",
  "mouse/pointer_aim",
  "mouse/pointer_attack_from_left",
  "mouse/pointer_attack_from_right",
};
std::map<Mouse::pointer_t, MouseCursor> Mouse::cursors;

Mouse::Mouse()
  : lastpos(-1,-1)
  , moved(false)
  , last_hide_time(0)
  , long_click_timer(0)
  , click_pos(-1,-1)
  , is_long_click(false)
  , was_long_click(false)
  , touch(false)
  , cancelled(false)
  , clickup_time(0)
{
  visible = MOUSE_VISIBLE;

  // Load the different pointers
  Profile *res = GetResourceManager().LoadXMLProfile("cursors.xml", false);

  for (int i=POINTER_SELECT; i < POINTER_ATTACK; i++) {
    cursors.insert(std::make_pair(Mouse::pointer_t(i),
                                  GetResourceManager().LoadMouseCursor(res, __pointers[i],
                                                                       Mouse::pointer_t(i))));
  }

  current_pointer = POINTER_STANDARD;
  GetResourceManager().UnLoadXMLProfile(res);

}

void Mouse::EndLongClickTimer()
{
  if (long_click_timer) {
    SDL_RemoveTimer(long_click_timer);
    long_click_timer = 0;
  }
  is_long_click = false;
  was_long_click = false;
}

bool Mouse::HasFocus() const
{
  return SDL_GetMouseFocus() && SDL_GetKeyboardFocus();
}

static bool FindCharacter(const Point2i& pos, Team* team)
{
  Team::iterator   it          = team->begin();
  const Character* active_char = &ActiveCharacter();

  for (; it != team->end(); ++it) {
    if (&(*it) != active_char && !it->IsDead() && it->GetRect().Contains(pos)) {
      // Warning! team may not yet be the active team...
      team->SelectCharacter(&(*it));
      return true;
    }
  }

  return false;
}
void Mouse::ActionLeftClick(bool /*shift*/) const
{
  const Point2i& pos    = GetWorldPosition();
  Team*          active = &ActiveTeam();

  //Change character by mouse click only if the choosen weapon allows it
  if (active->GetWeapon().mouse_character_selection) {
    if (GameMode::GetConstInstance()->AllowCharacterSelection()) {
      TeamGroup& tlist = TeamsList::GetInstance()->GetGroupList()[ActiveTeam().GetGroup()];

      for (TeamGroup::iterator it = tlist.begin(); it != tlist.end(); ++it) {
        if (FindCharacter(pos, *it)) {
          tlist.active_team = it;
          ActionHandler::GetInstance()->NewActionActiveCharacter(*it);
          return;
        }
      }
    } else if (GameMode::GetConstInstance()->AllowChangeWithinTeam()) {
      // Choose a character of our own team
      if (FindCharacter(pos, active)) {
        ActionHandler::GetInstance()->NewActionActiveCharacter();
        return;
      }
    }

    if (ActiveCharacter().GetRect().Contains(pos)) {
      CharacterCursor::GetInstance()->FollowActiveCharacter();
      return;
    }
  }

  // Choosing target for a weapon, many posibilities :
  // - Do nothing
  // - Choose a target but don't fire
  // - Choose a target and fire it !
  Action* a = new Action(Action::ACTION_WEAPON_SET_TARGET);
  a->Push(pos);
  ActionHandler::GetInstance()->NewAction (a);
}


void Mouse::ActionRightClick(bool /*shift*/) const
{
  Interface::GetInstance()->weapons_menu.SwitchDisplay(GetPosition());
}

void Mouse::ActionWheelUp(bool shift) const
{
  ActiveTeam().AccessWeapon().HandleMouseWheelUp(shift);
}

void Mouse::ActionWheelDown(bool shift) const
{
  ActiveTeam().AccessWeapon().HandleMouseWheelDown(shift);
}

bool Mouse::IS_CLICK_BUTTON(uint button)
{
  return (button==SDL_BUTTON_LEFT || button==SDL_BUTTON_RIGHT || button==SDL_BUTTON_MIDDLE);
}

uint8_t Mouse::BUTTON_RIGHT() // static method
{
  return Config::GetConstRef().GetLeftHandedMouse() ? SDL_BUTTON_LEFT : SDL_BUTTON_RIGHT;
}

uint8_t Mouse::BUTTON_LEFT() // static method
{
  return Config::GetConstRef().GetLeftHandedMouse() ? SDL_BUTTON_RIGHT : SDL_BUTTON_LEFT;
}

// A click held still: the interface's long-click action (weapon help,
// centering); on the battlefield, a held finger opens the weapons menu, as a
// right click does. Runs as soon as the delay is over, while still held.
bool Mouse::LongClick()
{
  is_long_click = false;
  was_long_click = true; // its release is no click
  Point2i pos = GetPosition();
  if (touch && !Interface::GetInstance()->Intersect(pos)
      && Game::GetInstance()->ReadState() == Game::PLAYING
      && !Replay::GetConstInstance()->IsPlaying() && ActiveTeam().IsLocalHuman()) {
    ActionRightClick();
    return true;
  }
  return Interface::GetInstance()->ActionLongClick(pos, click_pos);
}

void Mouse::CancelPress()
{
  EndLongClickTimer();
  cancelled = true; // its release is no click, nor its press if it is still to come
}

static Uint32 HandleLongClick(Uint32 /*interval*/, void *param)
{
  ((Mouse*)param)->SetLongClick();
  return 0;
}

bool Mouse::HandleEvent(const SDL_Event& evnt)
{
  if (evnt.type == SDL_MOUSEMOTION && evnt.motion.which != SDL_TOUCH_MOUSEID)
    moved = true;
  if (!HasFocus()) {
    return false;
  }

  Point2i pos = GetPosition();

  if (cancelled && (evnt.type == SDL_MOUSEBUTTONDOWN || evnt.type == SDL_MOUSEBUTTONUP) && evnt.button.button == BUTTON_LEFT()) {
    cancelled = evnt.type == SDL_MOUSEBUTTONDOWN;
    return true;
  }

  if (click_pos.SquareDistance(pos) > MOUSE_CLICK_SQUARE_DISTANCE) {
    // We have moved too much, consider we are not long-clicking
    EndLongClickTimer();
  }

  if (is_long_click) {
    bool handled = LongClick();
    if (evnt.type == SDL_MOUSEBUTTONUP && evnt.button.button == BUTTON_LEFT())
      was_long_click = false; // its release, done
    return handled;
  }

  if (evnt.type != SDL_MOUSEBUTTONDOWN && evnt.type != SDL_MOUSEBUTTONUP) {
    return false;
  }

  if (evnt.type==SDL_MOUSEBUTTONDOWN && evnt.button.button==BUTTON_LEFT()) {
    click_pos = pos;
    touch = evnt.button.which == SDL_TOUCH_MOUSEID;
    if (Interface::GetInstance()->ActionClickDown(pos))
      return true;

    // Either it's out of the menu, or we want to know how long the click was
    long_click_timer = SDL_AddTimer(LONG_CLICK_DURATION, HandleLongClick, this);
    return true;
  }

  if (evnt.type==SDL_MOUSEBUTTONUP && evnt.button.button==BUTTON_LEFT()) {
    // Ignore click-ups from long clicks
    if (was_long_click) {
      was_long_click = false;
      return true;
    } else {
      uint double_click_time = GameTime::GetInstance()->Read() - clickup_time;
      clickup_time = GameTime::GetInstance()->Read();
      EndLongClickTimer();
      if (Interface::GetInstance()->ActionClickUp(pos, click_pos))
        return true;
      if (double_click_time < DOUBLE_CLICK_DURATION && click_pos.SquareDistance(pos) < DOUBLE_CLICK_SQUARE_DISTANCE)
        if (Interface::GetInstance()->ActionDoubleClick(pos))
          return true;
      if (click_pos.SquareDistance(pos) > MOUSE_CLICK_SQUARE_DISTANCE)
        return true;
    }
  }

  if (Game::GetInstance()->ReadState() != Game::PLAYING ||
      Replay::GetConstInstance()->IsPlaying() ||
      !ActiveTeam().IsLocalHuman())
    return true;

  bool shift = !!(SDL_GetModState() & KMOD_SHIFT);
  if (evnt.type == SDL_MOUSEBUTTONUP) {
    if (evnt.button.button == Mouse::BUTTON_RIGHT())
      ActionRightClick(shift);
    else if (evnt.button.button == Mouse::BUTTON_LEFT())
      ActionLeftClick(shift);
    else if (evnt.button.button == Mouse::BUTTON_WHEELDOWN)
      ActionWheelDown(shift);
    else if (evnt.button.button == Mouse::BUTTON_WHEELUP)
      ActionWheelUp(shift);
  }

  return true;
}

void Mouse::GetDesignatedCharacter() const
{
  if (Game::GetInstance()->ReadState() != Game::PLAYING)
    return;

  const Point2i pos_monde = GetWorldPosition();

  // Which character is pointed by the mouse ? (appart from the active one)
  Interface::GetInstance()->character_under_cursor = NULL;
  FOR_ALL_LIVING_CHARACTERS(team, character) {
    if (&(*character) != &ActiveCharacter()
        && character->GetRect().Contains(pos_monde)) {
      Interface::GetInstance()->character_under_cursor = &(*character);
    }
  }

  // No character is pointed... what about the active one ?
  if (Interface::GetConstInstance()->character_under_cursor
      && ActiveCharacter().GetRect().Contains(pos_monde)) {
    Interface::GetInstance()->character_under_cursor = &ActiveCharacter();
  }

}

void Mouse::Refresh()
{
  /* FIXME the 200 is hardcoded because I cannot find where the main loop
   * refresh rate is set... */
#define NB_LOOP_BEFORE_HIDE 200
  static int counter = 0;
  GetDesignatedCharacter();
  if (is_long_click)
    LongClick();

  Point2i pos = GetPosition();

#ifdef __EMSCRIPTEN__
  // In a page the position also changes with no mouse moving (a finger, the
  // canvas resized, a warp), which would bring the bar back right after
  // walking or a jump hid it, over and over: only a mouse's motion counts.
  if (!moved)
    lastpos = pos;
  moved = false;
#endif
  if (lastpos != pos) {
    Show();
    lastpos = pos;
    counter = NB_LOOP_BEFORE_HIDE;
    ShowGameInterface();
  } else if (visible == MOUSE_VISIBLE) {
    /* The mouse is hidden after a while when not moving */
    if (--counter <= 0)
      Hide();
  }
}

Point2i Mouse::GetPosition() const
{
  return AppWarmux::GetInstance()->video->GetMousePosition();
}

Point2i Mouse::GetWorldPosition() const
{
  const Camera* camera = Camera::GetConstInstance();
  return camera->FrameToView(GetPosition()) + camera->GetPosition();
}

MouseCursor& Mouse::GetCursor(pointer_t pointer) const
{
  ASSERT(pointer != POINTER_STANDARD);

  if (pointer == POINTER_ATTACK) {
    if (ActiveCharacter().GetDirection() == DIRECTION_RIGHT)
      return GetCursor(POINTER_ATTACK_FROM_LEFT);
    else
      return GetCursor(POINTER_ATTACK_FROM_RIGHT);
  }
  return (*cursors.find(pointer)).second;
}

// set the new pointer type and return the previous one
Mouse::pointer_t Mouse::SetPointer(pointer_t pointer)
{
  if (Config::GetConstInstance()->GetDefaultMouseCursor()) {
    Show(); // be sure cursor is visible
    return Mouse::POINTER_STANDARD;
  }

  if (current_pointer == pointer) return pointer;

  if (pointer == POINTER_STANDARD)
    SDL_ShowCursor(true);
  else
    SDL_ShowCursor(false);

  pointer_t old_pointer = current_pointer;
  current_pointer = pointer;

  return old_pointer;
}

void Mouse::Draw() const
{
  if (visible != MOUSE_VISIBLE)
    return;
#ifdef __EMSCRIPTEN__
  return; // the page shows it as the canvas' CSS cursor (WebPointer)
#endif

  if (current_pointer == POINTER_STANDARD)
    return; // use standard SDL cursor

  const MouseCursor& cursor = GetCursor(current_pointer);
  const Surface& surf = cursor.GetSurface();
  Point2i pos = GetPosition() - cursor.GetClicPos();
  GetMainWindow().Blit(surf, pos);
  GetWorld().ToRedrawOnScreen(Rectanglei(pos, surf.GetSize()));
}

#ifdef __EMSCRIPTEN__
std::string Mouse::WebPointer() const
{
  if (Config::GetConstInstance()->GetDefaultMouseCursor() || current_pointer == POINTER_STANDARD)
    return visible == MOUSE_VISIBLE ? "" : "none";
  if (visible != MOUSE_VISIBLE)
    return "none";
  pointer_t pointer = current_pointer;
  if (pointer == POINTER_ATTACK) // GetCursor()
    pointer = ActiveCharacter().GetDirection() == DIRECTION_RIGHT ? POINTER_ATTACK_FROM_LEFT : POINTER_ATTACK_FROM_RIGHT;
  const std::string& name = __pointers[pointer];
  return name.substr(name.find('/') + 1);
}
#endif

void Mouse::Show()
{
  if (GameTime::GetConstInstance()->Read()-last_hide_time > 10000 && visible == MOUSE_HIDDEN) {
    CenterPointer();
  }
  visible = MOUSE_VISIBLE;

  if (Config::GetConstInstance()->GetDefaultMouseCursor()) {
    SDL_ShowCursor(true); // be sure cursor is visible
  }

}

void Mouse::Hide()
{
  // If doing a pause or the like, we do want to see it
  if (Replay::GetConstInstance()->IsPlaying())
    return;

  if (visible == MOUSE_VISIBLE)
    last_hide_time = GameTime::GetConstInstance()->Read();

  visible = MOUSE_HIDDEN;
  SDL_ShowCursor(false); // be sure cursor is invisible

}

// Center the pointer on the screen
void Mouse::CenterPointer()
{
  SetPosition(GetMainWindow().GetSize() / 2);
}

void Mouse::SetPosition(Point2i pos)
{
  if (!HasFocus()) // The application has not the focus, don't move the mouse cursor!
    return;

  MSG_DEBUG("mouse", "1) %d, %d\n", GetPosition().GetX(), GetPosition().GetY());

  AppWarmux::GetInstance()->video->WarpMouse(pos);
  SDL_PumpEvents(); // force new position else GetPosition does not return new position

  lastpos = GetPosition();

  MSG_DEBUG("mouse", "2) %d, %d\n", GetPosition().GetX(), GetPosition().GetY());
}
