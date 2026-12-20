"""Library entry point for the web UI (web/), which runs it in Pyodide.

The battle engine (Base_classes/) stays the single source of truth: this module
only turns a JSON scenario into Fighter/Fight calls and the results back into
plain dicts. It never prints, exits, asks for input or writes files.

    run_battle(scenario, seed)      -> one battle report (dict)
    run_many(scenario, n, seed)     -> summary of n battles (dict)
    catalog()                       -> heroes, troops, saved fighters, default scenario
    run_json(request_json)          -> the same, as a JSON string in and out (used by the web worker)
"""
import contextlib
import io
import json
import math
import random
import statistics

from Base_classes.JsonUtil import JsonUtil
from Base_classes.Fighter import Fighter
from Base_classes.Fight import Fight
from Base_classes.StatsBonus import StatsBonus
from Base_classes.UnitType import UnitType, _to_unitx

if JsonUtil.fighter_stats is None:
    JsonUtil.load_fighters_data()

TYPES = [ut.name for ut in UnitType]                  # ['inf', 'lanc', 'mark']
STATS = ['attack', 'defense', 'lethality', 'health']  # order used by fighters_stats.json
MAX_HEROES = 3
MAX_JOINERS = 4
MAX_RUNS = 500


class ScenarioError(ValueError):
    """The scenario cannot be simulated; the message is shown to the user."""


# ---------------------------------------------------------------------------
# Catalog
# ---------------------------------------------------------------------------

def _stats_by_type(stats_dict):
    # fighters_stats.json uses 'inf'/'infantry', 'lanc'/'lancers', ... as keys
    return {ut: list(next(v for k, v in stats_dict.items() if ut in k.lower())) for ut in TYPES}


def catalog():
    heroes = []
    for name, skills in sorted(JsonUtil.hero_registery.items()):
        heroes.append({
            'name': name,
            'type': _to_unitx(skills[0]['skill_troop_type']).name,
            'skills': [{'num': s['skill_num'], 'name': s['skill_name']} for s in sorted(skills, key=lambda s: s['skill_num'])],
        })

    troops = {ut: [] for ut in TYPES}
    for troop_id, troop in JsonUtil.troop_stats.items():
        troops[_to_unitx(troop_id).name].append({
            'id': troop_id,
            'tier': troop['tier'],
            'fc': troop['fc'],
            'boss': troop_id.startswith('alliance_boss'),
        })
    for ut in TYPES:
        troops[ut].sort(key=lambda t: (t['boss'], t['tier'], t['fc']))

    fighters = {}
    for name, stats in JsonUtil.fighter_stats.items():
        fighters[name] = {
            'stats': _stats_by_type(stats),
            'heroes': JsonUtil.fighter_heroes.get(name),
        }

    return {
        'heroes': heroes,
        'troops': troops,
        'fighters': fighters,
        'stat_names': STATS,
        'default_scenario': default_scenario(),
    }


def default_scenario():
    """The scenario of battle_main.py (Nitro vs Beast_30), so web and CLI start the same."""
    return {
        'attacker': {
            'name': 'Nitro',
            'fighter': 'Nitro',
            'stats': _stats_by_type(JsonUtil.fighter_stats['Nitro']),
            'heroes': {},
            'joiner_heroes': [],
            'troops': {'infantry_t10_fc5': 50000, 'lancer_t10_fc5': 0, 'marksman_t10_fc5': 0},
        },
        'defender': {
            'name': 'Beast_30',
            'fighter': 'Beast_30',
            'stats': _stats_by_type(JsonUtil.fighter_stats['Beast_30']),
            'heroes': {},
            'joiner_heroes': [],
            'troops': {'infantry_t10': 6450, 'lancer_t10': 7525, 'lancer_t9': 30105,
                       'marksman_t10': 7525, 'marksman_t9': 30105},
        },
    }


# ---------------------------------------------------------------------------
# Scenario -> Fighter
# ---------------------------------------------------------------------------

def _hero_name(name):
    hero = str(name).lower().capitalize()   # same normalisation as Hero.get_heroes_skill_levels
    if hero not in JsonUtil.hero_registery:
        raise ScenarioError(f"영웅 '{name}'을(를) 찾을 수 없습니다.")
    return hero


def _int(value, what, lo, hi):
    number = value
    if isinstance(value, float) and value.is_integer():
        number = int(value)
    elif isinstance(value, str) and value.strip().lstrip('-').isdigit():
        number = int(value)
    if isinstance(number, bool) or not isinstance(number, int):
        raise ScenarioError(f"{what}: 정수가 아닙니다 ({value!r}).")
    if not lo <= number <= hi:
        raise ScenarioError(f"{what}: {lo}~{hi} 범위여야 합니다 ({number}).")
    return number


def _heroes(raw, label):
    heroes = {}
    types = {}
    for name, levels in (raw or {}).items():
        hero = _hero_name(name)
        if hero in heroes:
            raise ScenarioError(f"{label}: 영웅 {hero}를 두 번 넣었습니다.")
        h_type = _to_unitx(JsonUtil.hero_registery[hero][0]['skill_troop_type']).name
        if h_type in types:
            raise ScenarioError(f"{label}: {types[h_type]}와 {hero}는 같은 병종 영웅입니다. 병종마다 1명만 넣을 수 있습니다.")
        types[h_type] = hero
        nums = {s['skill_num'] for s in JsonUtil.hero_registery[hero]}
        clean = {}
        for key, level in (levels or {}).items():
            num = _int(str(key).replace('skill_', ''), f"{label} {hero} 스킬 번호", 1, 3)
            if num not in nums:
                raise ScenarioError(f"{label}: {hero}에게는 스킬 {num}이 없습니다.")
            clean[f'skill_{num}'] = _int(level, f"{label} {hero} 스킬 {num} 레벨", 0, 5)
        if not clean:   # an empty dict would make the engine use level 5 for every skill
            clean = {f'skill_{n}': 0 for n in sorted(nums)}
        heroes[hero] = clean
    if len(heroes) > MAX_HEROES:
        raise ScenarioError(f"{label}: 영웅은 최대 {MAX_HEROES}명입니다.")
    return heroes


def _joiners(raw, label):
    # [{'hero': 'Jessie', 'level': 5}, ...] or {'Jessie': {'skill_1': 5}} or ['Jessie', ...]
    # The same hero may appear several times: each joiner brings its own first skill.
    if isinstance(raw, dict):
        items = [{'hero': k, 'level': (v or {}).get('skill_1', 5)} for k, v in raw.items()]
    else:
        items = [x if isinstance(x, dict) else {'hero': x, 'level': 5} for x in (raw or [])]
    items = [item for item in items if item.get('hero')]
    if len(items) > MAX_JOINERS:
        raise ScenarioError(f"{label}: 집결 영웅은 최대 {MAX_JOINERS}명입니다.")
    joiners = []
    for item in items:
        hero = _hero_name(item['hero'])
        level = _int(item.get('level', 5), f"{label} 집결 영웅 {hero} 레벨", 0, 5)
        if level:
            joiners.append({'hero': hero, 'skill_1': level})
    return joiners


def _troops(raw, label):
    troops = {}
    for troop_id, count in (raw or {}).items():
        if troop_id not in JsonUtil.troop_stats:
            raise ScenarioError(f"{label}: 병종 '{troop_id}' 데이터가 없습니다.")
        number = _int(count, f"{label} {troop_id} 병력", 0, 10_000_000)
        if number:
            troops[troop_id] = troops.get(troop_id, 0) + number
    if not troops:
        raise ScenarioError(f"{label}: 병력이 없습니다.")
    return troops


def _stats(raw, label):
    stats = {}
    for ut in TYPES:
        values = (raw or {}).get(ut)
        if not isinstance(values, (list, tuple)) or len(values) != 4:
            raise ScenarioError(f"{label}: {ut} 스탯은 [공격, 방어, 살상력, 생명력] 4개여야 합니다.")
        try:
            stats[ut] = [float(v) for v in values]
        except (TypeError, ValueError):
            raise ScenarioError(f"{label}: {ut} 스탯에 숫자가 아닌 값이 있습니다.")
        if any(not math.isfinite(v) or v < -100 or v > 100_000 for v in stats[ut]):
            raise ScenarioError(f"{label}: {ut} 스탯 범위가 잘못되었습니다.")
    return stats


def build_fighter(side, label='side'):
    """Make a Fighter the same way battle_main.py does."""
    if not isinstance(side, dict):
        raise ScenarioError(f"{label}: 설정이 비어 있습니다.")
    saved = side.get('fighter') or None
    name = str(side.get('name') or saved or label)

    if side.get('stats') is None:
        if saved not in JsonUtil.fighter_stats:
            raise ScenarioError(f"{label}: 스탯을 입력하거나 저장된 파이터를 고르세요.")
        fighter = Fighter(saved)
    else:
        fighter = Fighter(saved or name, load_fighter_data=False)
        fighter.stats = StatsBonus.from_list(_stats(side['stats'], label))
    fighter.name = name

    fighter.troops = _troops(side.get('troops'), label)
    fighter.heroes = _heroes(side.get('heroes'), label)
    if side.get('add_heroes_stats') and fighter.heroes:
        heroes_data = JsonUtil.fighter_heroes.get(saved) or {}
        missing = [h for h in fighter.heroes if not any(h in k.lower().capitalize() for k in heroes_data)]
        if missing:
            raise ScenarioError(f"{label}: 저장된 파이터 '{saved}'에 {', '.join(missing)} 스탯이 없습니다.")
        fighter.name = saved            # add_heroes_stats looks the fighter up by name
        fighter.add_heroes_stats()
        fighter.name = name
    fighter.joiner_heroes = _joiners(side.get('joiner_heroes'), label)
    return fighter


# ---------------------------------------------------------------------------
# Battles
# ---------------------------------------------------------------------------

def _side_result(fighter, num_rounds):
    initial = {ut.name: int(fighter.troops_by_type.get(ut, 0)) for ut in UnitType}
    final = fighter.rounds[num_rounds].round_troops
    survivors = {ut.name: math.ceil(final.get(ut, 0)) for ut in UnitType}
    skills = []
    for effect in fighter.effects:
        if not effect.trigger_count:
            continue
        skill = effect._skill
        skills.append({
            'hero': skill.skill_hero,
            'joiner': skill.joiner_slot,                # 1-4 for a rally joiner's skill, else None
            'troop_type': None if skill.skill_hero else _to_unitx(skill.skill_troop_type).name,
            'skill': skill.skill_name,
            'effect': effect.name,
            'effects_in_skill': len(skill.skill_effects_data),
            'level': int(effect.level),
            'type': effect.type,
            'permanent': bool(skill.skill_permanent),   # permanent skills count one trigger per battle
            'triggers': effect.trigger_count,
            'uses': effect.uses_count,
            'extra_kills': round(effect.extra_kills, 1),
        })
    return {
        'name': fighter.name,
        'heroes': fighter.heroes,
        'joiner_heroes': fighter.joiner_heroes,
        'initial': initial,
        'survivors': survivors,
        'losses': {ut: initial[ut] - survivors[ut] for ut in initial},
        'total_initial': sum(initial.values()),
        'total_survivors': sum(survivors.values()),
        'skills': skills,
    }


def _fight(scenario):
    if not isinstance(scenario, dict):
        raise ScenarioError("시나리오가 비어 있습니다.")
    attacker = build_fighter(scenario.get('attacker'), '공격측')
    defender = build_fighter(scenario.get('defender'), '방어측')
    fight = Fight(attacker, defender, dont_save=True)
    with contextlib.redirect_stdout(io.StringIO()):
        sum_att, sum_def = fight.battle(show_rounds_freq=-1)
    if sum_att and sum_def:
        winner = 'draw'
    else:
        winner = 'attacker' if sum_att > 0 else 'defender'   # same rule as Fight.format_report
    return {
        'winner': winner,
        'rounds': fight.num_rounds,
        'attacker': _side_result(attacker, fight.num_rounds),
        'defender': _side_result(defender, fight.num_rounds),
    }


def _new_seed():
    return random.SystemRandom().randrange(2 ** 31)


def run_battle(scenario, seed=None):
    """One battle. The engine draws from the global `random`, so a seed makes it reproducible."""
    seed = _new_seed() if seed is None else int(seed)
    random.seed(seed)
    result = _fight(scenario)
    result['seed'] = seed
    return result


def _spread(values):
    return {'avg': round(statistics.fmean(values), 1), 'min': min(values), 'max': max(values)}


def run_many(scenario, n, seed=None, on_progress=None):
    """n battles in a row from one seed: win rate, average/min/max survivors, average skill triggers."""
    n = _int(n, "반복 횟수", 1, MAX_RUNS)
    seed = _new_seed() if seed is None else int(seed)
    random.seed(seed)
    results = []
    for i in range(n):
        results.append(_fight(scenario))
        if on_progress is not None:
            on_progress(i + 1, n)

    summary = {
        'n': n,
        'seed': seed,
        'wins': {w: sum(r['winner'] == w for r in results) for w in ('attacker', 'defender', 'draw')},
        'rounds': _spread([r['rounds'] for r in results]),
        'runs': [[r['attacker']['total_survivors'], r['defender']['total_survivors'], r['rounds']] for r in results],
    }
    summary['win_rate'] = round(100 * summary['wins']['attacker'] / n, 1)
    for side in ('attacker', 'defender'):
        first = results[0][side]
        skills = {}
        for r in results:
            for s in r[side]['skills']:
                key = (s['hero'], s['joiner'], s['troop_type'], s['skill'], s['effect'])
                skills.setdefault(key, {**s, 'triggers': [], 'uses': [], 'extra_kills': []})
        for key, s in skills.items():
            for r in results:
                hit = next((x for x in r[side]['skills'] if (x['hero'], x['joiner'], x['troop_type'], x['skill'], x['effect']) == key), None)
                s['triggers'].append(hit['triggers'] if hit else 0)
                s['uses'].append(hit['uses'] if hit else 0)
                s['extra_kills'].append(hit['extra_kills'] if hit else 0)
            s['triggers'] = _spread(s['triggers'])
            s['uses'] = round(statistics.fmean(s['uses']), 1)
            s['extra_kills'] = round(statistics.fmean(s['extra_kills']), 1)
        summary[side] = {
            'name': first['name'],
            'initial': first['initial'],
            'total_initial': first['total_initial'],
            'total_survivors': _spread([r[side]['total_survivors'] for r in results]),
            'survivors': {ut: _spread([r[side]['survivors'][ut] for r in results]) for ut in TYPES},
            'skills': list(skills.values()),
        }
    # the run closest to the average, to show as a sample battle report
    avg_att = summary['attacker']['total_survivors']['avg']
    avg_def = summary['defender']['total_survivors']['avg']
    sample = min(results, key=lambda r: abs(r['attacker']['total_survivors'] - avg_att) + abs(r['defender']['total_survivors'] - avg_def))
    summary['sample'] = sample
    return summary


# ---------------------------------------------------------------------------
# JSON bridge for the web worker
# ---------------------------------------------------------------------------

def run_json(request_json, on_progress=None):
    """{"action": "catalog" | "battle" | "many", "scenario": {...}, "n": 20, "seed": null}
    -> {"ok": true, "result": ...} or {"ok": false, "error": "..."}"""
    try:
        request = json.loads(request_json)
        action = request.get('action')
        if action == 'catalog':
            result = catalog()
        elif action == 'battle':
            result = run_battle(request.get('scenario'), request.get('seed'))
        elif action == 'many':
            result = run_many(request.get('scenario'), request.get('n', 20), request.get('seed'), on_progress)
        else:
            raise ScenarioError(f"알 수 없는 요청: {action!r}")
        return json.dumps({'ok': True, 'result': result}, ensure_ascii=False)
    except ScenarioError as e:
        return json.dumps({'ok': False, 'error': str(e)}, ensure_ascii=False)
    except SystemExit:
        # The engine still calls exit() on some invalid input; it never reaches the user as a crash.
        return json.dumps({'ok': False, 'error': '엔진이 이 설정을 거부했습니다.'}, ensure_ascii=False)
    except Exception as e:  # report engine bugs instead of killing the worker
        return json.dumps({'ok': False, 'error': f'{type(e).__name__}: {e}'}, ensure_ascii=False)
