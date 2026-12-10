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
 * Graphical interface showing various information about the game.
 *****************************************************************************/

#ifndef INTERFACE_H
#define INTERFACE_H
#include <string>
#include <vector>
#include <WARMUX_base.h>
#include <WARMUX_singleton.h>
#include "interface/weapon_menu.h"
#include "gui/progress_bar.h"
#include "weapon/weapon_strength_bar.h"

// Forward declarations
class Character;
class Team;
class Text;
class Polygon;
class Weapon;
class WeaponHelp;
class Profile;
class EnergyBar;

#ifdef WIN32
#undef interface
#endif

class Interface : public Singleton<Interface>
{
public:
  typedef enum
  {
    CLICK_TYPE_LONG,
    CLICK_TYPE_DOWN,
    CLICK_TYPE_UP
  } ClickType;

  typedef enum
  {
    MODE_NORMAL,
    MODE_CONTROL,
    MODE_SMALL,
    MODE_REPLAY
  } Mode;

  Character *character_under_cursor;
  Weapon *weapon_under_cursor;
  WeaponsMenu weapons_menu;
  WeaponHelp *help;
  Team *tmp_team;

private:
  // Regular part of the interface
  int     clock_width;

  // Timers
  Text * global_timer;
  Text * timer;
  uint remaining_turn_time;

  ProgressBar wind_bar;

  // This part is for normal interface mode
  EnergyBar * energy_bar;

  // Character information
  Text * t_character_name;
  Text * t_team_name;
  Text * t_player_name;
  Text * t_character_energy;

  // Weapon information
  Text * t_weapon_name;
  Text * t_weapon_stock;

  // Replay info
  Text * t_speed;
  void SetSpeed(const Double& speed);

  // Related to interface mode
  Mode mode;
  Surface default_toolbar;
  Surface control_toolbar;
  Surface replay_toolbar;
  Surface small_interface;

  // Other stuff
  int start_hide_display;
  int start_show_display;
  bool display_timer;
  bool display_minimap;
  WeaponStrengthBar weapon_strength_bar;

  Sprite *clock, *clock_normal, *clock_emergency;
  Point2i bottom_bar_pos;
  int last_width;
  float zoom;

  //Minimap
  Surface *minimap;
  uint m_last_minimap_redraw;
  Point2i m_last_preview_size;
  //Styled box
  Surface *mask;
  Surface *scratch;

  Color m_camera_preview_color;
  Color m_playing_character_preview_color;
  Color m_text_color, m_energy_text_color;

  void FreeDrawElements();
  void DrawCharacterInfo();
  void DrawTeamEnergy() const;
  void DrawWeaponInfo() const;
  int WeaponNameRight() const;
  void DrawWindIndicator(const Point2i &wind_bar_pos) const;
  void DrawWindInfo() const;
  void DrawClock(const Point2i &time_pos) const;
  void DrawTimeInfo() const;
  void DrawMapPreview();
  void DrawReplayInfo() const;
  void DrawSmallInterface() const;

  void LoadDataInternal(Profile *res);
  int GetHeight() const;
#ifdef __EMSCRIPTEN__
  // The web page draws the bottom bar and the weapons menu in HTML
  // (web/hud.cpp reports their state); the engine keeps their logic.
  int web_bottom;      // frame pixels at the bottom covered by the page's HUD
  uint turn_duration;  // the turn timer when its hourglass was last turned
#endif
  Point2i GetSize() const { return Point2i(GetWidth(), GetHeight()); }

  // Handle clicks for various states of the interface
  bool ReplayClick(const Point2i &mouse_pos, ClickType type, Point2i old_mouse_pos = Point2i());
  bool ControlClick(const Point2i &mouse_pos, ClickType type, Point2i old_mouse_pos = Point2i());
  bool DefaultClick(const Point2i &mouse_pos, ClickType type, Point2i old_mouse_pos = Point2i());
  // -1 means nothing clicked, 0 means return false, 1 means return true
  int AnyClick(const Point2i &mouse_pos, ClickType type, Point2i old_mouse_pos = Point2i());

protected:
  friend class Singleton<Interface>;
  Interface();
  ~Interface();

public:
  const WeaponsMenu &GetWeaponsMenu() const { return weapons_menu; }
#ifdef __EMSCRIPTEN__
  // The web page draws every screen-space element (the bar, the replay
  // toolbar, the weapons menu, the minimap, messages, labels...): web/hud.cpp
  // and web/overlay.cpp report their state; the engine keeps their logic.
  bool WebHud() const { return true; }
#else
  bool WebHud() const { return false; }
#endif

  void Reset();
  void Draw();
  void LoadData();

  Point2i GetMenuPosition() const { return bottom_bar_pos; }
  bool IsDisplayed () const { return mode != MODE_SMALL; }
  Mode GetMode() const { return mode; }
  void SetMode(Mode new_mode) { mode = new_mode; }
  void EnableDisplay(bool display)
  {
    if (mode==MODE_REPLAY) return;
    mode = (display) ? MODE_NORMAL : MODE_SMALL;
  }
  void Show();
  void Hide();

  void SetCurrentOverflyWeapon(Weapon * weapon) { weapon_under_cursor = weapon; }
  void UpdateTimer(uint utimer, bool emergency, bool reset_anim);
  void UpdateWindIndicator(int wind_value);
  void EnableDisplayTimer(bool _display) { display_timer = _display; }
  void ToggleMinimap() { display_minimap = !display_minimap; }
  void MinimapSizeDelta(int delta);
  bool Intersect(const Point2i &mouse_pos);

  bool ActionClickUp(const Point2i &mouse_pos, const Point2i &old_click_pos);
  bool ActionLongClick(const Point2i &mouse_pos, const Point2i &old_mouse_pos);
  bool ActionClickDown(const Point2i &mouse_pos);
  bool ActionDoubleClick(const Point2i &mouse_pos);

  int GetMenuHeight() const;
  int GetWidth() const { return default_toolbar.GetWidth(); }

#ifdef __EMSCRIPTEN__
  // For the page's HUD (web/hud.cpp): what Draw() would show, and its clicks.
  void SetWebBottom(int pixels) { web_bottom = pixels; }
  bool IsTimerDisplayed() const { return display_timer; }
  uint GetRemainingTurnTime() const { return remaining_turn_time; }
  uint GetTurnDuration() const { return turn_duration; }
  bool IsEmergency() const { return clock && clock == clock_emergency; }
  int GetWind() const { return wind_bar.GetCurrentValue(); }
  // A click (or long click) on the page's character, weapon or clock, as
  // AnyClick() and DefaultClick() handle it on the engine's bar.
  void WebClick(const std::string& target, bool long_click);
  bool IsMinimapDisplayed() const { return display_minimap; }
  WeaponHelp& GetHelp() { return *help; }
  // A click on the page's minimap, in preview pixels: centres the camera there.
  void WebMinimapClick(const Point2i& preview_pos);
  // A button of the page's replay toolbar, as ReplayClick() handles it on the
  // engine's: play (pause/resume), stop, skip (30 s; skip-long: 60 s),
  // slower, faster; bar: the wind button's switch to the normal bar and back.
  void WebReplay(const std::string& action);
#endif
};

void AbsoluteDraw(const Surface& s, const Point2i& pos);
void HideGameInterface();
inline void ShowGameInterface() { Interface::GetInstance()->Show(); }

#endif
