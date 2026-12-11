/******************************************************************************
 *  Warmux is a convivial mass murder game.
 *  Copyright (C) 2001-2011 Warmux Team.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation; either version 2 of the License, or
 *  (at your option) any later version.
 ******************************************************************************
 * The AI's words in a team manifest (team.xml, data/team/README.md):
 * <disposition> for the team, disposition="..." on each <character>.
 *****************************************************************************/

#ifndef AI_MANIFEST_H
#define AI_MANIFEST_H

#include <string>
#include <vector>
#include "ai/ai_personality.h"

typedef struct _xmlNode xmlNode;

namespace ai {

struct Dispositions {
  std::string team;
  std::vector<std::string> characters; // in the manifest's order ("" if none)
};

// Reads them from the manifest's root; unknown words go to `warn` (with the
// closest known word) and are otherwise ignored: a typo never breaks a team.
Dispositions ReadDispositions(const xmlNode* root, const Warn& warn);

} // namespace ai

#endif
