"""Gwen's Eagle vision (skill 1) only lasts the first turn (round 0), for the rally leader and for joiners.

Driven by Gwen skill 1 in skills/Fitz_hero_skills.csv (-> assets/hero_skills/Gwen.json): not permanent,
skill_last_round 1, effect duration 1 turn.
"""
import copy
import random

from Base_classes.Fight import Fight
from Base_classes.Fighter import Fighter
from Base_classes.JsonUtil import JsonUtil
from Base_classes.Skill import Skill
from Base_classes.StatsBonus import StatsBonus
from Base_classes.UnitType import UnitType

EQUAL_STATS = {"attack": 100.0, "defense": 100.0, "lethality": 100.0, "health": 100.0}
EAGLE_VISION = 'Eagle vision'


def _fighter(troops, heroes=None, joiner_heroes=None):
    f = Fighter(None, load_fighter_data=False)
    f.stats = StatsBonus.from_dict({ut.name: dict(EQUAL_STATS) for ut in UnitType})
    f.troops = troops
    f.heroes = heroes or {}
    f.joiner_heroes = joiner_heroes or []
    return f


def _battle(heroes=None, joiner_heroes=None):
    """A long battle (the defender is 3x bigger) so 'late rounds' exist."""
    random.seed(7)
    attacker = _fighter({"infantry_t6": 1000, "lancer_t6": 1000, "marksman_t6": 1000}, heroes, joiner_heroes)
    defender = _fighter({"infantry_t6": 3000, "lancer_t6": 3000, "marksman_t6": 3000})
    attacker.name, defender.name = 'A', 'D'
    Fight(attacker, defender, dont_save=True).battle(show_rounds_freq=-1)
    return attacker


def _eagle_rounds(fighter, skill):
    """Round indexes in which `skill` gives the fighter a valid Eagle vision benefit."""
    return [idx for idx, rnd in sorted(fighter.rounds.items())
            if any(b._effect._skill is skill and b.is_valid('any', 'any', idx) for b in rnd.round_benefits)]


def _fought_rounds(fighter):
    """The last entry of fighter.rounds is only the end-of-battle troop check: no skills run in it."""
    return list(range(max(fighter.rounds)))


def _eagle_skills(fighter):
    return [s for s in fighter.skills if s.skill_hero == 'Gwen' and s.skill_name == EAGLE_VISION]


def test_leader_gwen_eagle_vision_only_first_turn():
    attacker = _battle(heroes={'Gwen': {'skill_1': 5}})
    (skill,) = _eagle_skills(attacker)
    assert skill.joiner_slot is None and skill.skill_permanent is False
    assert len(_fought_rounds(attacker)) > 10
    assert _eagle_rounds(attacker, skill) == [0]
    effect = next(e for e in attacker.effects if e._skill is skill)
    assert effect.value == 25 and effect.trigger_count == 1


def test_joiner_gwen_eagle_vision_only_first_turn():
    attacker = _battle(joiner_heroes=[{'hero': 'Gwen', 'skill_1': 5}])
    (skill,) = _eagle_skills(attacker)
    assert skill.joiner_slot == 1
    assert len(_fought_rounds(attacker)) > 10
    assert _eagle_rounds(attacker, skill) == [0]
    effect = next(e for e in attacker.effects if e._skill is skill)
    assert effect.value == 25 and effect.trigger_count == 1


def test_two_joiner_gwens_each_limited_to_first_turn():
    attacker = _battle(joiner_heroes=[{'hero': 'Gwen', 'skill_1': 5}, {'hero': 'Gwen', 'skill_1': 3}])
    skills = _eagle_skills(attacker)
    assert [s.joiner_slot for s in skills] == [1, 2]
    for skill in skills:
        assert _eagle_rounds(attacker, skill) == [0]
    # both stack in the first turn (25% + 15%)
    first = [b.value for b in attacker.rounds[0].round_benefits if b._effect._skill in skills]
    assert sorted(first) == [15, 25]


def test_leader_and_joiner_gwen_together():
    attacker = _battle(heroes={'Gwen': {'skill_1': 5}}, joiner_heroes=[{'hero': 'Gwen', 'skill_1': 5}])
    leader, joiner = sorted(_eagle_skills(attacker), key=lambda s: s.joiner_slot or 0)
    assert _eagle_rounds(attacker, leader) == [0]
    assert _eagle_rounds(attacker, joiner) == [0]


def test_joiner_override_does_not_touch_the_shared_registry():
    """The joiner_override mechanism (no hero uses it now) applies to joiners only and returns a copy."""
    registry_skill = next(s for s in JsonUtil.hero_registery['Gwen'] if s['skill_num'] == 1)
    before = copy.deepcopy(registry_skill)
    skill_dict = {**registry_skill, 'joiner_override': {'skill_frequency': {'skill_last_round': 3},
                                                        'effect_duration': {'duration_value': 2}}}
    leader, joiner = Skill(skill_dict, level=5), Skill(skill_dict, level=5, joiner_slot=1)
    assert leader.skill_frequency['skill_last_round'] == 1
    assert leader.skill_effects_data[0]['effect_duration']['duration_value'] == 1
    assert joiner.skill_frequency == {'frequency_type': 'turn', 'frequency_value': 1, 'skill_last_round': 3}
    assert joiner.skill_effects_data[0]['effect_duration']['duration_value'] == 2
    assert registry_skill == before
