# Ryo's WOS Battle simulator

---

This is still a work in progress.
The simulator does not support FC troops yet. FC troops skills will be added soon.
Only the heroes and attributes in green in [Fitz Hero Skill Spreadsheet](https://docs.google.com/spreadsheets/d/1q-i8auhNUcwU6-eUGvqGdJ4Xf2yswV6oo6z-KG1RJMQ) have been tested (limited testing for now).
Feel free to test and give feedback.

# HOW TO USE

1. Edit `fighters_data\fighter_stats.json` to add your accounts bonus stats from a battle report
2. You can add heroes stats and skill levels in `fighters_data\fighters_heroes.json` (if the hero stats are not included in the previous step stats)
3. Edit fighters names, troops, heroes and joiner_heroes in `main.py`
4. You can change `BattleRound.DEBUG` and `show_rounds_freq` in `main.py` to show rounds and more details
5. run `main.py`
6. You can print the round report using `f.format_report()`
7. You can save a testcase using `f.save_testcase(testcase_file_path, result)`, by specifying the result from the actual game reports.

# Web UI

`web/` is a static web page that runs this same Python engine in the browser with [Pyodide](https://pyodide.org) (no server, no JS port of the engine).
It lets you set up both sides (up to 3 heroes with skill levels, troops by type/tier/FC, stats or a saved fighter from `fighters_data`, up to 4 rally joiners), run one battle or N battles (win rate, average/min/max survivors, skill triggers), and keeps the last setup in the browser.

Run it locally from the repo root, then open http://127.0.0.1:8000/web/ :

```
python -m http.server 8000 --bind 127.0.0.1
```

- **My profiles (★ next to each side's fighter list):** save the current side (stats, heroes and skill levels, troops, optionally rally joiners) as a named profile, then load it into the attacker or defender from the fighter list or the ★ dialog. Profiles live only in this browser's localStorage (`wos-sim-profiles:v1`) and are never sent anywhere or written to the repo, so put your own account there rather than in `fighters_data`. Use export/import (a JSON file) to back them up or move them to another browser. Logic: `web/profiles.js`, tests: `tests/web/profiles.test.js` (run by pytest when Node is installed).
- The page needs internet access once to download Pyodide from the jsDelivr CDN; the engine files are loaded from this repo.
- `web_api.py` is the entry point the page calls (`run_battle`, `run_many`, `catalog`). It returns plain dicts and never prints, exits or writes files.
- After changing, adding or renaming a file in `Base_classes/`, `assets/`, `fighters_data/`, `web_api.py` or `web/` (app.js, style.css, worker.js), run `python web/build_manifest.py` (a test checks that `web/engine_files.json` is up to date). It stores a content hash per file; the page fetches the manifest with `cache: 'no-cache'` and every file as `file?v=<hash>`, so a reload after an update never mixes cached old files with new ones.

# Stats

Add your accounts stats to `fighters_data\fighter_stats.json`.
You can add stats from a battle report (A report from a beast attack without heroes works). BUT, for more precision (since battle report only show 1 digit) it's better if you calculate them from Bonus Overview Section (click the Power next to your PFP). For example, for infantry Attack, sum the following :

-   Troops Attack (from Bonus Overview section)
-   Infantry Attack (from Bonus Overview section)
    Also, you need to add:
-   Natalia's special bonus for Attack/defense (for example: +10% at 5 stars) ;
-   Jeronimo's special bonus for Lethality/Health (for example: +15% at 5 stars) ;

Add your heroes stats to `fighters_data\fighters_heroes.json` (Hero overall stats in Stats tab of each hero). Might as well add hero skill levels.
When using heroes, you then can simply specify the heroes names and the simulator will calculate the total bonus stats by adding fighters stats and heroes stats.
Be careful when you're saving testcases, make sure your stats didn't change (Buffs, Facilities, Research, Hero upgrades, etc). If they changed, you need to update them in `fighters_data`.

# Troops

You can specify the troops in the format `infantry_t7_fc2` (FC skills not yet supported but will be soon).

# Heroes and Joiner heroes

Heroes and Joiner_heroes could be specified in one of the two following formats:

1. `{'Jessie': { 'skill_1_level': 1, 'skill_2_level': 0 } }`
   If level specified is 0, the skill is skipped.

2. OR `['Jessie', 'Jasser', 'molly']`
   If this format is used, skill levels will be fetched in `fighters_data\fighters_heroes.json`. If not found, they will be considered at level 5 (only first skill for hero_joiners).

Several rally joiners can bring the same hero (for example four Jessies). Use the list format for that:
`['Jessie', 'Jessie', 'Jasser', 'Jessie']`, or with levels `[{'hero': 'Jessie', 'skill_1': 5}, {'hero': 'Jessie', 'skill_1': 3}]`.
Each joiner's first skill is a separate skill instance and stacks with the others like any two skills: the same effect op adds up, different ops multiply.
The dict format above holds one joiner per hero. `joiner_heroes` (and the battle report) always come back as the list format.

You can use `attacker.add_heroes_stats()` to add the specified heroes bonus stats (if they are not included already in `fighters_data\fighter_stats.json`).

# Skills

Improving the simulator accuracy means finding the correct attributes for the different hero and troop skills.

-   All hero skills attributes are summarized in one spreadsheet called 'Fitz_hero_skills.csv'.
-   Access the latest update of skills registery here: [Fitz Hero Skill Spreadsheet](https://docs.google.com/spreadsheets/d/1q-i8auhNUcwU6-eUGvqGdJ4Xf2yswV6oo6z-KG1RJMQ)
-   Save the spreadsheet in csv format in the `skills` folder.
-   run `skills/export_hero_skills_dicts.py` to export hero dicts from the csv file to assets folder.
-   Feel free to modify the hero skills attributes for testing, and share feedback with us.
-   `joiner_override` (optional JSON on a skill's first row) changes a skill only when a rally joiner brings the hero. It replaces skill keys and merges `skill_frequency` and every effect's `effect_duration`. Gwen's Eagle vision uses it to last only the first turn for a joiner, while the rally leader's lasts all battle.

# Testcases

The last battle report is always saved in `last_battle_report.json`

It's recommended to save the testcases reports by specifying the actual result from the game report of the battle using `f.save_testcase(testcase_file_path, result)` in `main.py`.
If you run `check_testcases.py`, it will re-run all battles in the specified files in `testcases` folder, and check the difference to actual game report results.
This is helpful if you intend to make changes to the skills data or the simulator logic. It allows you to make sure the simulator still works for previous testcases.

For testcases with chance skills, it's recommended to run multiple battles in the game with the same squads, and the different results in the testcase list `game_report_result`.

When using `check_testcases.py`:

-   You can specify the path to the testcases file or set it to 'all' to check all files in `testcases` folder
-   You can run simulations multiple times for each testcase by specifying `repeat`. This is recommeneded for chance skills. The simulation will not be repeated for files ending with `_nc` (not chance).
-   If a testcase dict contains a list of results in `game_report_result`, the average of these results will be considered for comparing against the simulations.
-   When repeating, if `combine_repeats = True` then the average result of the repeated simulation will be printed for each testcase, otherwise it will print individual repeated simulation result up to `max_show`.

Unit tests for the engine and skill data live in `tests/`. Run them with `pip install pytest` then `python -m pytest tests`.

# CREDITS

This is being made with the help of:

-   Expert nerds from [WOS Nerds Discord server](https://discord.gg/BW288dNExX)
-   Members from [HIT Alliance in State 1589](https://discord.gg/X6wpn7j3cC)
-   [SOS Simulator](https://github.com/request-laurent/sos.battle) by Request-Laurent

Programming is not my profession, so the code for this simulator might look ugly to some people lol
But I'm hoping that, with your help, we can at least make it an accuate and reliable simulator

[1589] HIT-Ryo
