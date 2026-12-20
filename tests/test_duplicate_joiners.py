"""Rally joiners may bring the same hero (e.g. four Jessies): each one adds its own first skill."""
import copy
import json
import random

import pytest

import web_api
from Base_classes.BattleRound import BattleRound
from Base_classes.Fight import Fight
from Base_classes.Fighter import Fighter
from Base_classes.StatsBonus import StatsBonus
from Base_classes.UnitType import UnitType

SEED = 4242
EQUAL_STATS = {"attack": 100.0, "defense": 100.0, "lethality": 100.0, "health": 100.0}
TROOPS = {"infantry_t6": 1000, "lancer_t6": 1000, "marksman_t6": 1000}


def _fighter(joiner_heroes=None):
    f = Fighter(None, load_fighter_data=False)
    f.stats = StatsBonus.from_dict({ut.name: dict(EQUAL_STATS) for ut in UnitType})
    f.troops = dict(TROOPS)
    f.heroes = {}
    f.joiner_heroes = joiner_heroes if joiner_heroes is not None else []
    return f


def _battle(joiners):
    random.seed(SEED)
    attacker, defender = _fighter(joiners), _fighter()
    attacker.name, defender.name = 'A', 'D'
    fight = Fight(attacker, defender, dont_save=True)
    result = fight.battle(show_rounds_freq=-1)
    return result, fight


def _jessie_skills(fighter):
    return [(s.skill_hero, s.skill_name, s.skill_level, s.joiner_slot) for s in fighter.skills if s.skill_hero == 'Jessie']


# --- engine --------------------------------------------------------------------------

def test_duplicate_joiners_are_kept_with_their_own_level():
    f = _fighter([{'hero': 'Jessie', 'skill_1': 5}, {'hero': 'jessie', 'skill_1': 3}, 'Jasser', 'Jessie'])
    assert f.joiner_heroes == [{'hero': 'Jessie', 'skill_1': 5}, {'hero': 'Jessie', 'skill_1': 3},
                               {'hero': 'Jasser', 'skill_1': 5}, {'hero': 'Jessie', 'skill_1': 5}]
    f.calc_skills()
    assert _jessie_skills(f) == [('Jessie', 'Stand of Arms', '5', 1), ('Jessie', 'Stand of Arms', '3', 2),
                                 ('Jessie', 'Stand of Arms', '5', 4)]
    # three separate Skill objects, so three separate effects
    assert len({id(s) for s in f.skills if s.skill_hero == 'Jessie'}) == 3


def test_old_dict_format_still_loads():
    f = _fighter({'Jessie': {'skill_1': 4, 'skill_2': 5}, 'Jasser': {}})
    assert f.joiner_heroes == [{'hero': 'Jessie', 'skill_1': 4}, {'hero': 'Jasser', 'skill_1': 5}]


def test_more_than_four_joiners_is_still_an_error():
    with pytest.raises(SystemExit):
        _fighter(['Jessie'] * 5)


def test_two_jessies_give_more_than_one():
    (one_att, one_def), _ = _battle(['Jessie'])
    (two_att, two_def), _ = _battle(['Jessie', 'Jessie'])
    # Stand of Arms raises damage dealt: a second Jessie must make the attacker do better again
    assert (two_att, two_def) != (one_att, one_def)
    assert two_att > one_att or two_def < one_def


def _attacker_damage_up_round_0(joiners, monkeypatch):
    seen = []
    original = BattleRound.calc_coef

    def spy(self, stats_dict):
        if self.round_idx == 0 and self.fighter.name == 'A':
            seen.append(dict(stats_dict['DamageUp']))
        return original(self, stats_dict)

    monkeypatch.setattr(BattleRound, 'calc_coef', spy)
    _battle(joiners)
    monkeypatch.setattr(BattleRound, 'calc_coef', original)
    return seen[0]


def test_two_jessies_stack_additively_in_the_damage_bonus(monkeypatch):
    # Same effect op (101) -> the values add up: each level-5 Stand of Arms adds 25% damage up.
    none = _attacker_damage_up_round_0([], monkeypatch).get('101', 0)
    one = _attacker_damage_up_round_0(['Jessie'], monkeypatch)['101']
    two = _attacker_damage_up_round_0(['Jessie', 'Jessie'], monkeypatch)['101']
    assert (one - none, two - none) == (25, 50)

    _, fight = _battle(['Jessie', 'Jessie'])
    benefits = [b for b in fight.attacker.rounds[1].round_benefits if b._effect._skill.skill_hero == 'Jessie']
    assert len({id(b._effect._skill) for b in benefits}) == 2


def test_skill_report_shows_both_jessies():
    _, fight = _battle(['Jessie', 'Jessie'])
    used = fight.battle_report()['sim_skills_used']['attacker']
    jessie = [line for line in used if line.startswith('Jessie')]
    assert len(jessie) == 2
    assert any('(joiner 1)' in line for line in jessie) and any('(joiner 2)' in line for line in jessie)
    assert fight.battle_report()['attacker']['joiner_heroes'] == [{'hero': 'Jessie', 'skill_1': 5}] * 2


# --- web_api -------------------------------------------------------------------------

def _scenario(joiners):
    side = {'name': 'A', 'stats': {ut: [100, 100, 100, 100] for ut in ('inf', 'lanc', 'mark')},
            'heroes': {}, 'troops': dict(TROOPS), 'joiner_heroes': joiners}
    return {'attacker': side, 'defender': {**copy.deepcopy(side), 'name': 'D', 'joiner_heroes': []}}


def test_web_four_identical_joiners():
    joiners = [{'hero': 'Jessie', 'level': lv} for lv in (5, 5, 4, 3)]
    web = web_api.run_battle(_scenario(joiners), seed=SEED)
    jessie = sorted((s['joiner'], s['level']) for s in web['attacker']['skills'] if s['hero'] == 'Jessie')
    assert jessie == [(1, 5), (2, 5), (3, 4), (4, 3)]
    assert web['attacker']['joiner_heroes'] == [{'hero': 'Jessie', 'skill_1': lv} for lv in (5, 5, 4, 3)]

    # matches the engine fed the same joiners directly
    (att, dfn), _ = _battle([{'hero': 'Jessie', 'skill_1': lv} for lv in (5, 5, 4, 3)])
    assert (web['attacker']['total_survivors'], web['defender']['total_survivors']) == (att, dfn)

    one = web_api.run_battle(_scenario(joiners[:1]), seed=SEED)
    assert web['attacker']['total_survivors'] > one['attacker']['total_survivors'] \
        or web['defender']['total_survivors'] < one['defender']['total_survivors']


def test_web_run_many_keeps_duplicate_joiners_apart():
    summary = web_api.run_many(_scenario([{'hero': 'Jessie', 'level': 5}] * 4), 3, seed=SEED)
    rows = [s for s in summary['attacker']['skills'] if s['hero'] == 'Jessie']
    assert sorted(s['joiner'] for s in rows) == [1, 2, 3, 4]


def test_web_still_limits_to_four_joiners():
    out = json.loads(web_api.run_json(json.dumps({'action': 'battle', 'scenario': _scenario([{'hero': 'Jessie', 'level': 5}] * 5)})))
    assert out['ok'] is False and '최대 4' in out['error']
