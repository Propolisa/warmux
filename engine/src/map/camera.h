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
 * Camera : follow an object, center on it or follow mouse interaction.
 *****************************************************************************/

#ifndef SCROLLING_H
#define SCROLLING_H

#include <WARMUX_base.h>
#include <WARMUX_point.h>
#include <WARMUX_rectangle.h>

#include "game/stopwatch.h"
#include "interface/mouse.h"
#include "interface/movable_by_user.h"

class PhysicalObj;

class Camera : public Singleton<Camera>, public Rectanglei, public MovableByUser
{
public :
  enum CameraControlMode {
    NO_CAMERA_CONTROL,
    MOUSE_CAMERA_CONTROL,
    KEYBOARD_CAMERA_CONTROL
  };

private:
  Mouse::pointer_t pointer_used_before_scroll;
  uint m_started_shaking;
  uint m_shake_duration;
  Point2i m_shake_amplitude;
  Point2i m_shake_centerpoint;
  mutable Point2i m_shake;
  mutable uint m_last_time_shake_calculated;

  Point2f m_speed;
  bool m_stop;
  CameraControlMode m_control_mode;
  int m_begin_controlled_move_time;

  // Kinetic scrolling
  uint m_mouse_counter;
  Point2i m_scroll_start_pos;
  Point2i m_last_mouse_pos;
  Point2f m_scroll_vector;

  void SaveMouseCursor();
  void RestoreMouseCursor();

  void HandleMouseMovement();
  void HandleMoveIntentions();
  void ScrollCamera();

  bool auto_crop;
  bool overridden;          // the player moved the view: no following until a new object (a shot) or turn
  const PhysicalObj* followed_object;
  bool framed;              // the followed object got inside the view's margin (KeepInFrame)
  const PhysicalObj* followed_last; // the object KeepInFrame saw last, and its centre then
  Point2i followed_last_pos;
  void AutoCrop();
  void KeepInFrame(const PhysicalObj& obj);
  Point2i Clamped(const Point2i& pos) const;

  Point2i FreeDegrees() const { return Point2i(HasFixedX()? 0 : 1, HasFixedY()? 0 : 1); };
  Point2i NonFreeDegrees() const { return Point2i(1, 1) - FreeDegrees(); };
  Point2i ComputeShake() const;

  // Render interpolation (see GameTime::GetDrawAlpha)
  Point2i draw_from;        // position before the latest step that moved the camera
  uint draw_from_step;      // that step
  Point2i step_position;    // position at the current step, while a frame is drawn

  // The view's zoom (frame pixels per world pixel): the camera is the frame's
  // size divided by it. View only: the simulation never reads it.
  float zoom;
  float base; // the zoom that shows the original's view: 1, less in a coarse frame (SetBase)
  Point2i frame_size;

protected:
  friend class Singleton<Camera>;
  Camera();

public:
  // The zoom's range: from GetMinZoom (the view as large as the world allows,
  // never past it; at most the base) to GetMaxZoom. The base is the original's
  // view: 1, but in a frame with fewer pixels than the original's.

  // before beginning a game
  void Reset();

  // The frame's size in pixels (Video::SetConfig)
  void SetFrameSize(const Point2i& size);
  float GetZoom() const { return zoom; }
  float GetMinZoom() const;
  float GetMaxZoom() const;
  float GetBase() const { return base; }
  // The frame has `base` times the original's pixels a side (the web's Toaster
  // Oven, web/bridge.cpp): the view keeps showing as much of the world
  void SetBase(float base);
  // Zoom (clamped to the range) keeping the world point under `anchor`
  // (frame pixels) where it is
  void SetZoom(float zoom, const Point2f& anchor);
  // A point of the frame, in view pixels (world pixels from the camera's position)
  Point2i FrameToView(const Point2i& frame) const;
  // Where a rectangle of view pixels is drawn in the frame: rectangles that
  // touch still touch
  Rectanglei ViewToFrame(const Rectanglei& view) const;

  bool HasFixedX() const;
  bool HasFixedY() const;

  // set camera to position
  void SetXY(Point2i pos);
  void SetXYabs(int x, int y);
  void SetXYabs(const Point2i &pos) { SetXYabs(pos.x, pos.y); };

  // Auto crop on an object
  void FollowObject(const PhysicalObj *obj, bool follow_closely = false);
  void StopFollowingObj(const PhysicalObj* obj);
  const PhysicalObj* GetFollowedObj() const { return followed_object; }

  void CenterOnActiveCharacter();

  bool IsVisible(const PhysicalObj &obj) const;

  void Refresh(bool ignore_user = false);

  // While a frame is drawn, the camera is between its previous and current steps
  void SetDrawing(bool drawing);

  Point2i GetPosition() const;

  int GetPositionX() const { return GetPosition().x; }

  int GetPositionY() const { return GetPosition().y; }

  void Shake(uint how_long_msec, const Point2i & amplitude, const Point2i & centerpoint);
  void ResetShake();

  void SetAutoCrop(bool crop) { auto_crop = crop && !overridden; }
  // A new turn: the camera follows the action again
  void NewTurn() { overridden = false; }
  // The player moves the view (a drag, the keys, the minimap): following stops until a new object or turn
  void Override();
};

#endif
