"""Mia skill 1 (Bad luck streak): a cursed target takes X% more damage, i.e. damage x (1 + X)."""
import random

import pytest

from Base_classes import Skill as skill_module
from Base_classes.BattleRound import BattleRound
from Base_classes.Fight import Fight
from Base_classes.Fighter import Fighter
from Base_classes.StatsBonus import StatsBonus
from Base_classes.UnitType import UnitType

EQUAL_STATS = {"attack": 100.0, "defense": 100.0, "lethality": 100.0, "health": 100.0}
TROOPS = {"infantry_t6": 1000, "lancer_t6": 1000, "marksman_t6": 1000}
CALC_COEF = BattleRound.calc_coef
EMPTY = {'DamageUp': {}, 'OppDamageDown': {}, 'DefenseUp': {}, 'OppDefenseDown': {}}


def _fighter(name, heroes=None, joiners=None):
    f = Fighter(None, load_fighter_data=False)
    f.name = name
    f.stats = StatsBonus.from_dict({ut.name: dict(EQUAL_STATS) for ut in UnitType})
    f.troops = dict(TROOPS)
    f.heroes = heroes or {}
    f.joiner_heroes = joiners or []
    return f


def _attacker_round_0_bonuses(monkeypatch, heroes=None, joiners=None):
    """Bonus dicts the attacker's first attack is computed from, with every chance roll succeeding."""
    seen = []

    def spy(self, stats_dict):
        if self.round_idx == 0 and self.fighter.name == 'A' and not seen:
            seen.append({k: dict(v) for k, v in stats_dict.items()})
        return CALC_COEF(self, stats_dict)

    monkeypatch.setattr(BattleRound, 'calc_coef', spy)
    monkeypatch.setattr(skill_module, 'random', lambda: 0.0)
    random.seed(0)
    Fight(_fighter('A', heroes, joiners), _fighter('D'), dont_save=True).battle(show_rounds_freq=-1)
    return seen[0]


def _coef(stats_dict):
    return CALC_COEF(None, stats_dict)


@pytest.mark.parametrize("level, multiplier", [(1, 1.1), (2, 1.2), (3, 1.3), (4, 1.4), (5, 1.5)])
def test_one_mia_curse_multiplies_damage_by_one_plus_x(monkeypatch, level, multiplier):
    bonuses = _attacker_round_0_bonuses(monkeypatch, heroes={'Mia': {'skill_1': level, 'skill_2': 0, 'skill_3': 0}})
    assert bonuses['DamageUp']['103'] == level * 10
    assert '212' not in bonuses['OppDefenseDown']
    assert _coef({**EMPTY, 'DamageUp': {'103': bonuses['DamageUp']['103']}}) == pytest.approx(multiplier)


def test_two_mias_add_up_to_x2(monkeypatch):
    # Leader Mia + joiner Mia: same effect op, so the values add up (1 + 0.5 + 0.5).
    # Under the old 1/(1-X) formula this was 1/(1-1.0), a division by zero.
    bonuses = _attacker_round_0_bonuses(monkeypatch, heroes={'Mia': {'skill_1': 5, 'skill_2': 0, 'skill_3': 0}},
                                        joiners=[{'hero': 'Mia', 'skill_1': 5}])
    assert bonuses['DamageUp']['103'] == 100
    assert _coef({**EMPTY, 'DamageUp': {'103': bonuses['DamageUp']['103']}}) == pytest.approx(2.0)


def test_two_mias_battle_runs():
    random.seed(1)
    attacker = _fighter('A', heroes={'Mia': {'skill_1': 5}}, joiners=[{'hero': 'Mia', 'skill_1': 5}] * 3)
    Fight(attacker, _fighter('D'), dont_save=True).battle(show_rounds_freq=-1)
