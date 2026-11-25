import random


DIFFICULTY_LEVELS = ("Easy", "Medium", "Hard")


def select_balanced_questions(questions: list[dict], count: int) -> list[dict]:
    """Choose a randomized, as-even-as-possible difficulty mix from a pool."""
    count = max(0, int(count))
    pools = {level: [] for level in DIFFICULTY_LEVELS}
    for question in questions:
        value = str(question.get("difficulty", "Medium")).strip().casefold()
        level = next((item for item in DIFFICULTY_LEVELS if item.casefold() == value), "Medium")
        pools[level].append(question)
    for pool in pools.values():
        random.shuffle(pool)

    selected = []
    while len(selected) < count:
        available = [level for level in DIFFICULTY_LEVELS if pools[level]]
        if not available:
            break
        random.shuffle(available)
        for level in available:
            if len(selected) == count:
                break
            selected.append(pools[level].pop())
    return selected
