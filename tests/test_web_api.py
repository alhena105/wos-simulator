import copy
import json
import os
import random
import runpy

import pytest

import web_api
from Base_classes.BattleRound import BattleRound
from Base_classes.Fight import Fight
from Base_classes.Fighter import Fighter
from Base_classes.StatsBonus import StatsBonus

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SEED = 20261221


def _skill_counts(effects):
    return sorted((e._skill.skill_hero or '', e._skill.skill_name, e.name, int(e.level), e.trigger_count, e.uses_count)
                  for e in effects if e.trigger_count)


def _web_skill_counts(side):
    return sorted((s['hero'] or '', s['skill'], s['effect'], s['level'], s['triggers'], s['uses']) for s in side['skills'])


# --- web entry point == CLI --------------------------------------------------

def test_web_default_scenario_matches_battle_main_cli(tmp_path, monkeypatch, capsys):
    # Run battle_main.py itself (from another directory, so its last_battle_report.json lands in tmp_path).
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(BattleRound, 'DEBUG', False)
    monkeypatch.setattr(BattleRound, 'DEBUG_FREQ', BattleRound.DEBUG_FREQ)
    random.seed(SEED)
    cli = runpy.run_path(os.path.join(REPO_ROOT, 'battle_main.py'))
    capsys.readouterr()
    fight = cli['f']
    assert (tmp_path / 'last_battle_report.json').exists()

    web = web_api.run_battle(web_api.default_scenario(), seed=SEED)

    report = fight.battle_report()
    assert web['rounds'] == report['sim_rounds']
    assert web['attacker']['total_survivors'] == report['sim_result']['attacker']
    assert web['defender']['total_survivors'] == report['sim_result']['defender']
    assert _web_skill_counts(web['attacker']) == _skill_counts(fight.attacker.effects)
    assert _web_skill_counts(web['defender']) == _skill_counts(fight.defender.effects)
    # the default scenario has chance skills (Crystal Shield), so this is not a deterministic battle
    assert any(s['skill'] == 'Crystal Shield' for s in web['attacker']['skills'])


RALLY = {
    'attacker': {
        'name': 'Rally',
        'stats': {'inf': [300, 300, 250, 250], 'lanc': [280, 280, 240, 240], 'mark': [290, 290, 245, 245]},
        'heroes': {'Jeronimo': {'skill_1': 5, 'skill_2': 4, 'skill_3': 3},
                   'Molly': {'skill_1': 5, 'skill_2': 5, 'skill_3': 0},
                   'Alonso': {'skill_1': 4, 'skill_2': 4, 'skill_3': 4}},
        'joiner_heroes': [{'hero': 'Jessie', 'level': 5}, {'hero': 'Jasser', 'level': 5},
                          {'hero': 'Seo-yoon', 'level': 4}, {'hero': 'Lumak', 'level': 3}],
        'troops': {'infantry_t10_fc3': 60000, 'lancer_t10_fc3': 40000, 'marksman_t10_fc3': 50000},
    },
    'defender': {
        'name': 'Garrison',
        'stats': {'inf': [320, 320, 260, 260], 'lanc': [300, 300, 250, 250], 'mark': [300, 300, 250, 250]},
        'heroes': {'Natalia': {'skill_1': 5, 'skill_2': 5, 'skill_3': 5}, 'Reina': {'skill_1': 5, 'skill_2': 5, 'skill_3': 5}},
        'joiner_heroes': [{'hero': 'Sergey', 'level': 5}],
        'troops': {'infantry_t10': 70000, 'lancer_t9': 50000, 'marksman_t10_fc1': 40000},
    },
}


def _engine_fighter(side):
    # what a battle_main.py user would write for the same side
    f = Fighter(side['name'], load_fighter_data=False)
    f.stats = StatsBonus.from_list(side['stats'])
    f.troops = side['troops']
    f.heroes = side['heroes']
    f.joiner_heroes = {j['hero']: {'skill_1': j['level']} for j in side['joiner_heroes']}
    return f


def test_web_rally_with_joiners_matches_engine():
    random.seed(SEED)
    attacker, defender = _engine_fighter(RALLY['attacker']), _engine_fighter(RALLY['defender'])
    fight = Fight(attacker, defender, dont_save=True)
    sum_att, sum_def = fight.battle(show_rounds_freq=-1)

    web = web_api.run_battle(copy.deepcopy(RALLY), seed=SEED)

    assert (web['attacker']['total_survivors'], web['defender']['total_survivors']) == (sum_att, sum_def)
    assert web['rounds'] == fight.num_rounds
    assert _web_skill_counts(web['attacker']) == _skill_counts(attacker.effects)
    assert _web_skill_counts(web['defender']) == _skill_counts(defender.effects)
    joiner_skills = {s['hero'] for s in web['attacker']['skills'] if s['hero'] in ('Jessie', 'Jasser', 'Seo-yoon', 'Lumak')}
    assert joiner_skills, "joiner hero skills should fire"


def test_survivors_and_losses_add_up():
    web = web_api.run_battle(copy.deepcopy(RALLY), seed=1)
    for side in ('attacker', 'defender'):
        s = web[side]
        assert s['initial'] == {'inf': sum(v for k, v in RALLY[side]['troops'].items() if k.startswith('inf')),
                                'lanc': sum(v for k, v in RALLY[side]['troops'].items() if k.startswith('lanc')),
                                'mark': sum(v for k, v in RALLY[side]['troops'].items() if k.startswith('mark'))}
        for ut in ('inf', 'lanc', 'mark'):
            assert s['initial'][ut] == s['survivors'][ut] + s['losses'][ut]
            assert 0 <= s['survivors'][ut] <= s['initial'][ut]
    assert web['winner'] in ('attacker', 'defender', 'draw')


# --- run N times ---------------------------------------------------------------

def test_run_many_is_reproducible_and_consistent():
    progress = []
    a = web_api.run_many(copy.deepcopy(RALLY), 8, seed=7, on_progress=lambda i, n: progress.append((i, n)))
    b = web_api.run_many(copy.deepcopy(RALLY), 8, seed=7)
    assert a == b
    assert progress == [(i, 8) for i in range(1, 9)]
    assert sum(a['wins'].values()) == 8
    assert a['win_rate'] == round(100 * a['wins']['attacker'] / 8, 1)
    for side in ('attacker', 'defender'):
        t = a[side]['total_survivors']
        assert t['min'] <= t['avg'] <= t['max']
        assert [r[0 if side == 'attacker' else 1] for r in a['runs']].count(t['min']) >= 1

    # the first of the n battles is the same battle as run_battle with that seed
    first = web_api.run_battle(copy.deepcopy(RALLY), seed=7)
    assert a['runs'][0] == [first['attacker']['total_survivors'], first['defender']['total_survivors'], first['rounds']]


# --- JSON bridge and input errors ------------------------------------------------

def test_run_json_battle_and_catalog():
    out = json.loads(web_api.run_json(json.dumps({'action': 'battle', 'scenario': RALLY, 'seed': SEED})))
    assert out['ok'] and out['result']['seed'] == SEED

    cat = json.loads(web_api.run_json('{"action": "catalog"}'))['result']
    assert {h['name'] for h in cat['heroes']} >= {'Jessie', 'Jeronimo', 'Seo-yoon'}
    assert {h['type'] for h in cat['heroes']} == {'inf', 'lanc', 'mark'}
    assert any(t['id'] == 'infantry_t10_fc5' for t in cat['troops']['inf'])
    assert 'Nitro' in cat['fighters'] and set(cat['fighters']['Nitro']['stats']) == {'inf', 'lanc', 'mark'}
    assert cat['default_scenario'] == web_api.default_scenario()


@pytest.mark.parametrize('patch, message', [
    ({'heroes': {'Jessie': {}, 'Molly': {}}}, '같은 병종'),
    ({'heroes': {'Nobody': {}}}, 'Nobody'),
    ({'heroes': {'Jessie': {'skill_3': 5}}}, '스킬 3'),
    ({'heroes': {'Jessie': {'skill_1': 9}}}, '0~5'),
    ({'troops': {'infantry_t12': 10}}, 'infantry_t12'),
    ({'troops': {'infantry_t10': 0}}, '병력이 없습니다'),
    ({'joiner_heroes': [{'hero': h, 'level': 5} for h in ['Jessie', 'Jasser', 'Molly', 'Mia', 'Lumak']]}, '최대 4'),
    ({'joiner_heroes': [{'hero': 'Jessie', 'level': 5}] * 5}, '최대 4'),
    ({'stats': {'inf': [1, 2, 3]}}, '스탯'),
])
def test_invalid_scenarios_return_errors_instead_of_exiting(patch, message):
    scenario = copy.deepcopy(RALLY)
    scenario['attacker'].update(patch)
    out = json.loads(web_api.run_json(json.dumps({'action': 'battle', 'scenario': scenario})))
    assert out['ok'] is False
    assert message in out['error']


def test_saved_fighter_with_hero_stats():
    side = {'name': 'daut', 'fighter': 'daut', 'stats': None, 'add_heroes_stats': True,
            'heroes': {'Jessie': {'skill_1': 2, 'skill_2': 2}}, 'troops': {'lancer_t6': 1000}}
    fighter = web_api.build_fighter(side, 'test')
    assert fighter.stats.lanc.attack == round(9.94 + 33.46, 2)

    side['heroes'] = {'Reina': {'skill_1': 1}}
    with pytest.raises(web_api.ScenarioError, match='Reina'):
        web_api.build_fighter(side, 'test')


# --- web/engine_files.json ---------------------------------------------------------

def _build_manifest_module():
    return runpy.run_path(os.path.join(REPO_ROOT, 'web', 'build_manifest.py'))


def test_web_manifest_is_up_to_date():
    # Fails when a listed file was added, renamed or edited without rebuilding the manifest: the page
    # fetches each file as `<file>?v=<hash>`, so a stale hash lets the browser serve a cached old copy.
    with open(os.path.join(REPO_ROOT, 'web', 'engine_files.json'), encoding='utf-8') as f:
        assert json.load(f) == _build_manifest_module()['build'](), "run: python web/build_manifest.py"


def test_web_manifest_hash_follows_file_content(tmp_path):
    module = _build_manifest_module()
    build = module['build']
    for rel in [f'web/{name}' for name in module['WEB_FILES']] + ['web_api.py', 'Base_classes/Hero.py']:
        (tmp_path / rel).parent.mkdir(parents=True, exist_ok=True)
        with open(os.path.join(REPO_ROOT, rel), 'rb') as f:
            (tmp_path / rel).write_bytes(f.read())
    before = build(str(tmp_path))
    assert set(before['engine']) == {'web_api.py', 'Base_classes/Hero.py'}

    hero = tmp_path / 'Base_classes' / 'Hero.py'
    hero.write_bytes(hero.read_bytes() + b'\n# changed\n')
    worker = tmp_path / 'web' / 'worker.js'
    worker.write_bytes(worker.read_bytes() + b'\n// changed\n')
    after = build(str(tmp_path))
    assert after['engine']['Base_classes/Hero.py'] != before['engine']['Base_classes/Hero.py']
    assert after['engine']['web_api.py'] == before['engine']['web_api.py']
    assert after['web']['worker.js'] != before['web']['worker.js']
    assert after['web']['app.js'] == before['web']['app.js']

    # line endings alone (git autocrlf checkouts) do not change a hash
    api = tmp_path / 'web_api.py'
    api.write_bytes(api.read_bytes().replace(b'\r\n', b'\n').replace(b'\n', b'\r\n'))
    assert build(str(tmp_path))['engine']['web_api.py'] == before['engine']['web_api.py']
