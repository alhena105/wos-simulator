import copy
import csv
import glob
import json
import random

import pytest

from Base_classes.Fighter import Fighter
from Base_classes.Fight import Fight
from Base_classes.JsonUtil import JsonUtil
from Base_classes.Skill import Skill, Effect, RoundEffect, Benefit
from Base_classes.StatsBonus import StatsBonus
from Base_classes.UnitType import UnitType


def _hero_skill(hero, skill_num):
    for skill in JsonUtil.hero_registery[hero]:
        if skill['skill_num'] == skill_num:
            return skill
    raise KeyError(f"{hero} has no skill {skill_num}")


EQUAL_STATS = {"attack": 100.0, "defense": 100.0, "lethality": 100.0, "health": 100.0}


def _fighter(troops, heroes=None, joiner_heroes=None):
    f = Fighter(None, load_fighter_data=False)
    f.stats = StatsBonus.from_dict({ut.name: dict(EQUAL_STATS) for ut in UnitType})
    f.troops = troops
    f.heroes = heroes or {}
    f.joiner_heroes = joiner_heroes or {}
    return f


# --- Fix 1: joiner hero skills -------------------------------------------------

def test_joiner_hero_first_skill_is_applied():
    f = _fighter({"infantry_t6": 1000}, joiner_heroes=['Jessie', 'Jasser'])
    f.calc_skills()

    joiner_skills = sorted((s.skill_hero, s.skill_name, s.skill_level) for s in f.skills if s.skill_type == 'hero_skill')
    expected = sorted((h, _hero_skill(h, 1)['skill_name'], '5') for h in ['Jessie', 'Jasser'])
    assert joiner_skills == expected


def test_joiner_hero_uses_given_level_and_only_skill_1():
    f = _fighter({"infantry_t6": 1000}, joiner_heroes={'Jessie': {'skill_1': 3, 'skill_2': 5}})
    f.calc_skills()

    hero_skills = [(s.skill_hero, s.skill_name, s.skill_level) for s in f.skills if s.skill_type == 'hero_skill']
    assert hero_skills == [('Jessie', _hero_skill('Jessie', 1)['skill_name'], '3')]


def test_joiner_skill_changes_battle_result():
    def run(joiners):
        random.seed(0)
        attacker = _fighter({"infantry_t6": 1000, "lancer_t6": 1000, "marksman_t6": 1000}, joiner_heroes=joiners)
        defender = _fighter({"infantry_t6": 1000, "lancer_t6": 1000, "marksman_t6": 1000})
        return Fight(attacker, defender, dont_save=True).battle(show_rounds_freq=-1)

    # Jessie's first skill raises damage dealt, so the attacker must do better with her as a joiner.
    without_joiner = run({})
    with_joiner = run({'Jessie': {'skill_1': 5}})
    assert with_joiner != without_joiner
    assert with_joiner[0] > without_joiner[0] or with_joiner[1] < without_joiner[1]


# --- Fix 2: "turns" duration type ----------------------------------------------

def _benefit_from_effect_dict(effect_dict, start_round=0):
    skill_dict = copy.deepcopy(_hero_skill('Greg', 2))
    skill_dict['skill_effects'] = [effect_dict]
    skill = Skill(skill_dict, level=5)
    effect = Effect(skill, effect_dict)
    return Benefit(RoundEffect(effect, start_round), None, UnitType.inf, UnitType.inf)


@pytest.mark.parametrize("duration_type", ["turn", "turns"])
def test_turn_effect_expires_after_its_duration(duration_type):
    effect_dict = copy.deepcopy(_hero_skill('Greg', 2)['skill_effects'][0])
    effect_dict['effect_duration'] = {'duration_type': duration_type, 'duration_value': 2, 'effect_lag': 1}
    benefit = _benefit_from_effect_dict(effect_dict, start_round=10)

    # lag 1: not active in the trigger round, active for 2 rounds, then gone
    validity = [benefit.is_valid("any", "any", r) for r in range(10, 15)]
    assert validity == [False, True, True, False, False]


def test_unknown_duration_type_is_rejected():
    effect_dict = copy.deepcopy(_hero_skill('Greg', 2)['skill_effects'][0])
    effect_dict['effect_duration'] = {'duration_type': 'tunrs', 'duration_value': 2, 'effect_lag': 1}
    skill = Skill(_hero_skill('Greg', 2), level=5)
    with pytest.raises(ValueError, match="duration_type"):
        Effect(skill, effect_dict)


@pytest.mark.parametrize("hero, skill_num", [("Greg", 1), ("Greg", 2), ("Norah", 3)])
def test_shipped_turn_effects_expire(hero, skill_num):
    for effect_dict in _hero_skill(hero, skill_num)['skill_effects']:
        assert effect_dict['effect_duration']['duration_type'] == 'turn'
        skill = Skill(_hero_skill(hero, skill_num), level=5)
        benefit = Benefit(RoundEffect(Effect(skill, effect_dict), 0), None, UnitType.inf, UnitType.inf)
        end = benefit.lag + benefit.duration
        assert benefit.is_valid("any", "any", end - 1)
        assert not benefit.is_valid("any", "any", end)


def test_no_plural_duration_types_in_skill_data():
    with open('skills/Fitz_hero_skills.csv', newline='', encoding='utf-8') as f:
        csv_types = {row['effect_duration_type'] for row in csv.DictReader(f, delimiter=';')}
    json_types = set()
    for path in glob.glob('assets/hero_skills/*.json') + ['assets/troop_skills.json']:
        with open(path, encoding='utf-8') as f:
            for skill in json.load(f):
                for effect in skill['skill_effects']:
                    json_types.add(effect['effect_duration']['duration_type'])
    assert csv_types <= {'turn', 'attack'}
    assert json_types <= {'turn', 'attack'}


# --- Fix 3: Greg skill 1 level 5 -----------------------------------------------

def test_greg_sword_of_justice_level_5_is_40():
    values = _hero_skill('Greg', 1)['skill_effects'][0]['effect_values']
    assert [values[str(i)] for i in range(1, 6)] == [8, 16, 24, 32, 40]


def test_linear_skill_values_continue_at_level_5():
    # Every skill whose levels 1-4 grow by a fixed step keeps that step at level 5.
    broken = []
    for hero, skills in JsonUtil.hero_registery.items():
        for skill in skills:
            for effect in skill['skill_effects']:
                values = effect['effect_values']
                if not values:
                    continue
                v = [values[str(i)] for i in range(1, 6)]
                steps = [v[i + 1] - v[i] for i in range(4)]
                if steps[0] == steps[1] == steps[2] and steps[3] != steps[0]:
                    broken.append((hero, effect['effect_num'], v))
    assert broken == []
