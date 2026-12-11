# Teams

Each folder is a team: `team.xml` (its manifest, checked against `team.dtd`),
its flags, and its characters' bodies.

## Dispositions: how a team's AI behaves

When a team is played by the computer, its characters have a personality.
You can set it in the manifest with a few plain words, separated by commas:

```xml
<resources>
  <name>Android</name>
  <disposition>grudge-holding, reckless</disposition>
  ...
  <team>
    <character name="Cupcake" body="android" disposition="coward, show-off" />
    <character name="Donut" body="android" />
  </team>
</resources>
```

- `<disposition>` (just after `<name>`) is for the whole team.
- `disposition="..."` on a `<character>` is for that character, on top of the team's.
- Both are optional. Without them, each character still gets a personality of
  its own, made up from its name (always the same one for the same name).
- Words add up: `"aggressive, reckless"` is both. Repeating a word does nothing more.
- A misspelt word is skipped and the game says which one, and what you probably
  meant (`unknown disposition "agressive" (did you mean "aggressive"?)`).
  It never stops the team from loading.

| Word             | The character...                                                         |
|------------------|--------------------------------------------------------------------------|
| `aggressive`     | goes for damage and takes more risks to get it                            |
| `cautious`       | keeps away from its own blasts, avoids long shots near itself            |
| `grudge-holding` | hunts whoever hurt it, its team and its player, for a long time          |
| `forgiving`      | lets go of grudges quickly, picks targets on the merits                  |
| `reckless`       | accepts hurting itself and friends if the shot is good                   |
| `coward`         | hates getting hurt: hides, flees, surrenders in style                    |
| `show-off`       | plays for the crowd: trick shots, victory dances, taunts                 |
| `loyal`          | protects teammates, avenges them, never hits them                        |
| `hothead`        | quick to anger: aggressive, grudge-holding and a bit reckless            |
| `pyromaniac`     | loves fire and dynamite                                                  |
| `sneaky`         | prefers mines, traps and dirty tricks                                    |
| `dramatic`       | speeches, last words, theatrical deaths                                  |

The words and what each one changes are in `src/ai/ai_personality.cpp`
(`kDispositions`), one line per word.
