/******************************************************************************
 *  Warmux is a convivial mass murder game.
 *  Copyright (C) 2001-2011 Warmux Team.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation; either version 2 of the License, or
 *  (at your option) any later version.
 ******************************************************************************
 * Character traits from names and dispositions (see ai_personality.h).
 *****************************************************************************/

#include <algorithm>
#include <cctype>
#include <vector>
#include "ai/ai_personality.h"

namespace ai {

// The artists' vocabulary (engine/data/team/README.md). Keep it small and plain.
const Disposition kDispositions[] = {
  { "aggressive",     {{AGGRESSION, .35f}, {CAUTION, -.20f}, {COWARDICE, -.20f}} },
  { "cautious",       {{CAUTION, .35f}, {RECKLESSNESS, -.25f}} },
  { "grudge-holding", {{GRUDGE, .45f}} },
  { "forgiving",      {{GRUDGE, -.40f}, {LOYALTY, .10f}} },
  { "reckless",       {{RECKLESSNESS, .40f}, {CAUTION, -.25f}} },
  { "coward",         {{COWARDICE, .45f}, {AGGRESSION, -.15f}, {CAUTION, .10f}} },
  { "show-off",       {{SHOWMANSHIP, .45f}, {DRAMA, .10f}} },
  { "loyal",          {{LOYALTY, .45f}} },
  { "hothead",        {{AGGRESSION, .20f}, {GRUDGE, .25f}, {RECKLESSNESS, .15f}, {CAUTION, -.15f}} },
  { "pyromaniac",     {{PYROMANIA, .55f}, {RECKLESSNESS, .10f}} },
  { "sneaky",         {{CUNNING, .45f}, {SHOWMANSHIP, -.10f}} },
  { "dramatic",       {{DRAMA, .45f}, {SHOWMANSHIP, .10f}} },
};
const int kDispositionCount = sizeof(kDispositions) / sizeof(kDispositions[0]);

static const char* const kTraitNames[TRAIT_COUNT] = {
  "aggression", "caution", "grudge", "recklessness", "showmanship",
  "loyalty", "pyromania", "cowardice", "drama", "cunning"
};

const char* TraitName(Trait t) { return kTraitNames[t]; }

uint32_t StableHash(const std::string& text)
{
  uint32_t h = 2166136261u;
  for (unsigned char c : text) {
    h ^= c;
    h *= 16777619u;
  }
  return h;
}

Traits TraitsFromName(const std::string& name)
{
  Traits t;
  uint32_t h = StableHash(name);
  for (int i = 0; i < TRAIT_COUNT; i++) {
    // A fresh avalanche per trait so neighbouring traits are not correlated.
    h ^= h >> 15; h *= 0x2c1b3c6dU; h ^= h >> 12; h *= 0x297a2d39U; h ^= h >> 15;
    t.v[i] = 0.2f + 0.6f * float(h & 0xffff) / 65535.f;
  }
  return t;
}

// Letters only, lower case: "Show off", "show-off" and "SHOWOFF" are one word.
static std::string Normalize(const std::string& word)
{
  std::string out;
  for (unsigned char c : word)
    if (std::isalnum(c))
      out += char(std::tolower(c));
  return out;
}

static int EditDistance(const std::string& a, const std::string& b)
{
  std::vector<int> row(b.size() + 1);
  for (size_t j = 0; j <= b.size(); j++) row[j] = int(j);
  for (size_t i = 1; i <= a.size(); i++) {
    int diagonal = row[0];
    row[0] = int(i);
    for (size_t j = 1; j <= b.size(); j++) {
      int up = row[j];
      row[j] = std::min({ row[j] + 1, row[j - 1] + 1, diagonal + (a[i - 1] != b[j - 1]) });
      diagonal = up;
    }
  }
  return row[b.size()];
}

static const Disposition* Find(const std::string& word, const Disposition** closest)
{
  std::string key = Normalize(word);
  int best = 1 << 30;
  for (int i = 0; i < kDispositionCount; i++) {
    std::string known = Normalize(kDispositions[i].word);
    if (known == key)
      return &kDispositions[i];
    int d = EditDistance(key, known);
    if (d < best) { best = d; *closest = &kDispositions[i]; }
  }
  return nullptr;
}

void ApplyDisposition(Traits& traits, const std::string& words, const Warn& warn)
{
  size_t start = 0;
  while (start <= words.size()) {
    size_t end = words.find_first_of(",;", start);
    if (end == std::string::npos) end = words.size();
    std::string word = words.substr(start, end - start);
    start = end + 1;
    word.erase(0, word.find_first_not_of(" \t\n\r"));
    word.erase(word.find_last_not_of(" \t\n\r") + 1);
    if (Normalize(word).empty())
      continue;
    const Disposition* closest = nullptr;
    const Disposition* d = Find(word, &closest);
    if (!d) {
      if (warn)
        warn("unknown disposition \"" + word + "\" (did you mean \"" + closest->word + "\"?)");
      continue;
    }
    for (const Disposition::Nudge& n : d->nudges)
      if (n.delta != 0)
        traits[n.trait] = std::min(1.f, std::max(0.f, traits[n.trait] + n.delta));
  }
}

Traits MakeTraits(const std::string& name, const std::string& team_words,
                  const std::string& character_words, const Warn& warn)
{
  Traits t = TraitsFromName(name);
  ApplyDisposition(t, team_words, warn);
  ApplyDisposition(t, character_words, warn);
  return t;
}

} // namespace ai
