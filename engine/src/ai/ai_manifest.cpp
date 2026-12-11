/******************************************************************************
 *  Warmux is a convivial mass murder game.
 *  Copyright (C) 2001-2011 Warmux Team.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation; either version 2 of the License, or
 *  (at your option) any later version.
 ******************************************************************************/

#include "ai/ai_manifest.h"
#include "tool/xml_document.h"

namespace ai {

Dispositions ReadDispositions(const xmlNode* root, const Warn& warn)
{
  Dispositions d;
  Traits check; // words are checked as they would be applied
  XmlReader::ReadString(root, "disposition", d.team);
  ApplyDisposition(check, d.team, warn);
  for (const xmlNode* c : XmlReader::GetNamedChildren(XmlReader::GetMarker(root, "team"), "character")) {
    std::string words;
    XmlReader::ReadStringAttr(c, "disposition", words);
    ApplyDisposition(check, words, warn);
    d.characters.push_back(words);
  }
  return d;
}

} // namespace ai
