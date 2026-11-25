from collections import Counter

from app.services.question_selection import select_balanced_questions


def test_balanced_selection_chooses_even_difficulty_mix_from_question_pool():
    questions = [
        {"id": f"{difficulty}-{index}", "difficulty": difficulty}
        for difficulty in ("Easy", "Medium", "Hard")
        for index in range(8)
    ]

    selected = select_balanced_questions(questions, 8)
    counts = Counter(question["difficulty"] for question in selected)

    assert len(selected) == 8
    assert set(counts) == {"Easy", "Medium", "Hard"}
    assert max(counts.values()) - min(counts.values()) <= 1


def test_balanced_selection_uses_available_pool_and_defaults_unknown_levels_to_medium():
    questions = [{"id": "easy", "difficulty": "easy"}, {"id": "medium", "difficulty": "Expert"}]

    selected = select_balanced_questions(questions, 5)

    assert {question["id"] for question in selected} == {"easy", "medium"}
