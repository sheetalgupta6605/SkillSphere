
import { useEffect, useRef, useState } from "react";
import { api } from "../../lib/api";

export function AssessmentTest({ onNavigate }) {
  const [assessmentId, setAssessmentId] = useState(null);
  const [questions, setQuestions] = useState([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [answers, setAnswers] = useState({});
  const [timeLeft, setTimeLeft] = useState(0);
  const [totalMarks, setTotalMarks] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  const mountedRef = useRef(true);
  const timerRef = useRef(null);
  const answersRef = useRef({});
  const assessmentIdRef = useRef(null);
  const timeLeftRef = useRef(0);
  const submissionLockRef = useRef(false);
  const answerSaveQueueRef = useRef(Promise.resolve());
  const answerSaveTimersRef = useRef({});

  useEffect(() => {
    const id = sessionStorage.getItem("current_assessment_id");
    if (!id) { onNavigate("assessment-dashboard"); return undefined; }
    assessmentIdRef.current = id;
    setAssessmentId(id);
    loadAssessment(id);

    return () => {
      mountedRef.current = false;
      if (timerRef.current) clearInterval(timerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function loadAssessment(id) {
    try {
      setLoading(true); setError("");
      const session = await api(`/api/assessment/candidate/assessments/${id}/session`);
      const loadedQuestions = session.questions || [];
      if (!loadedQuestions.length) throw new Error("No questions are available for this assessment.");
      const savedAnswers = Array.isArray(session.answers)
        ? Object.fromEntries(session.answers.map(a => [a.question_id, a.selected_option || a.answer_text || ""]))
        : session.answers || {};
      const remaining = Math.max(0, Math.floor(Number(session.remaining_seconds) || 0));
      answersRef.current = savedAnswers;
      timeLeftRef.current = remaining;
      setQuestions(loadedQuestions);
      setAnswers(savedAnswers);
      setTotalMarks(session.total_marks || 0);
      setTimeLeft(remaining);
      if (remaining <= 0) setTimeout(() => { if (mountedRef.current) submitAttempt(); }, 0);
      else startTimer(remaining);
    } catch (err) {
      setError(err.message || "Unable to load assessment.");
    } finally {
      setLoading(false);
    }
  }

  function startTimer(seconds) {
    if (timerRef.current) clearInterval(timerRef.current);
    timeLeftRef.current = seconds;
    setTimeLeft(seconds);
    timerRef.current = setInterval(() => {
      const remaining = Math.max(0, timeLeftRef.current - 1);
      timeLeftRef.current = remaining;
      setTimeLeft(remaining);
      if (remaining <= 0) {
        clearInterval(timerRef.current);
        timerRef.current = null;
        submitAttempt();
      }
    }, 1000);
  }

  function formatTime(seconds) {
    const s = Math.max(0, seconds);
    return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  }

  function selectOption(optionLabel) {
    if (submitting || submitted || timeLeftRef.current <= 0) return;
    const current = questions[currentIndex];
    const questionId = current?.id || current?._id;
    if (!questionId) return;
    const updated = { ...answersRef.current, [questionId]: optionLabel };
    answersRef.current = updated;
    setAnswers(updated);
    enqueueAnswerSave(questionId, { selected_option: optionLabel });
  }

  function selectTextAnswer(text) {
    if (submitting || submitted || timeLeftRef.current <= 0) return;
    const current = questions[currentIndex];
    const questionId = current?.id || current?._id;
    if (!questionId) return;
    answersRef.current = { ...answersRef.current, [questionId]: text };
    setAnswers(answersRef.current);
    clearTimeout(answerSaveTimersRef.current[questionId]);
    answerSaveTimersRef.current[questionId] = setTimeout(() => {
      enqueueAnswerSave(questionId, { answer_text: text });
      delete answerSaveTimersRef.current[questionId];
    }, 600);
  }

  function enqueueAnswerSave(questionId, answer) {
    answerSaveQueueRef.current = answerSaveQueueRef.current
      .then(() => api(`/api/assessment/candidate/assessments/${assessmentIdRef.current}/answer`, {
        method: "POST",
        body: JSON.stringify({ question_id: questionId, ...answer }),
      }))
      .catch(err => setError(err.message || "Your answer could not be saved yet. It will be included when you submit."));
  }

  function getSubmissionPayload() {
    return {
      answers: Object.entries(answersRef.current).map(([questionId, answer]) => ({
        question_id: questionId,
        ...(questions.find(q => (q.id || q._id) === questionId)?.question_type === "subjective"
          ? { answer_text: answer }
          : { selected_option: answer }),
      })),
    };
  }

  async function submitAttempt() {
    const id = assessmentIdRef.current;
    if (!id || submissionLockRef.current || submitted) return;
    submissionLockRef.current = true;
    setSubmitting(true);
    setError("");
    try {
      Object.entries(answerSaveTimersRef.current).forEach(([questionId, timer]) => {
        clearTimeout(timer);
        enqueueAnswerSave(questionId, { answer_text: answersRef.current[questionId] || "" });
      });
      answerSaveTimersRef.current = {};
      await answerSaveQueueRef.current;
      await api(`/api/assessment/candidate/assessments/${id}/submit`, {
        method: "POST",
        body: JSON.stringify(getSubmissionPayload()),
      });
      if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null; }
      sessionStorage.removeItem("current_assessment_id");
      setSubmitted(true);
      setSubmitting(false);
      onNavigate("candidate-assessment-results");
    } catch (err) {
      setError(err.message || "Unable to submit assessment.");
      submissionLockRef.current = false;
      setSubmitting(false);
    }
  }

  function submitAssessment() {
    if (submitting || submitted) return;
    if (window.confirm("Are you sure you want to finish this assessment? You cannot change your answers after submission.")) {
      submitAttempt();
    }
  }

  if (loading) {
    return (
      <section className="dashboard-page assessment-test-page">
        <div className="loading">Loading assessment...</div>
      </section>
    );
  }

  if (error && questions.length === 0) {
    return (
      <section className="dashboard-page assessment-test-page">
        <div className="error-box">{error}</div>
        <button className="secondary-button" onClick={() => onNavigate("assessment-dashboard")}>
          Back to Dashboard
        </button>
      </section>
    );
  }

  if (submitted) {
    return (
      <section className="dashboard-page candidate-form-page">
        <div className="success-box">Assessment submitted successfully. Your result will be evaluated.</div>
        <button className="primary-button" onClick={() => onNavigate("candidate-assessment-results")}>
          View Results
        </button>
      </section>
    );
  }

  const current = questions[currentIndex];
  const questionId = current?.id || current?._id;
  const isFirst = currentIndex === 0;
  const isLast = currentIndex === questions.length - 1;
  const timeExpired = timeLeft <= 0;
  const answeredCount = Object.keys(answers).filter(id => questions.some(q => (q.id || q._id) === id)).length;

  return (
    <section className="dashboard-page candidate-form-page assessment-test-page">

      {/* Assessment header */}
      <div className="assessment-header">
        <div className="assessment-heading">
          <span className="assessment-question-number">Question {currentIndex + 1}</span>
          <p className="assessment-question-text">{current?.question_text}</p>
        </div>
        <div className="assessment-timer-area">
          <strong className={timeExpired ? "expired" : ""}>Time Left: {formatTime(timeLeft)}</strong>
          <span>Question {currentIndex + 1} of {questions.length}</span>
        </div>
      </div>

      {error && <div className="error-box assessment-error">{error}</div>}

      {/* Answer options */}
      <div className="assessment-question-card">
        <div className="assessment-options-list">
          {current?.question_type === "subjective" ? (
            <label className="assessment-subjective-answer">Your answer
              <textarea
                rows={8}
                value={answers[questionId] || ""}
                disabled={submitting || timeExpired}
                onChange={e => selectTextAnswer(e.target.value)}
                placeholder="Write your response"
              />
            </label>
          ) : current?.options?.map((option, index) => {
            const letter = String(option.label || "ABCD"[index]).trim().replace(/[).]$/, "");
            const isSelected = answers[questionId] === letter;
            return (
              <label key={letter} className={`assessment-choice ${isSelected ? "is-selected" : ""}`}>
                <span className="assessment-choice-label">{letter}) {option.text}</span>
                <input
                  type="radio"
                  name={`question-${questionId}`}
                  value={letter}
                  checked={isSelected}
                  disabled={submitting || timeExpired}
                  onChange={() => selectOption(letter)}
                />
              </label>
            );
          })}
        </div>
      </div>

      {/* Navigation */}
      <div className="assessment-navigation">
        <button type="button" className="assessment-nav-button" disabled={isFirst || submitting} onClick={() => setCurrentIndex(i => Math.max(0, i - 1))}>
          ← Previous
        </button>
        <span className="assessment-answered-count">{answeredCount} / {questions.length} Answered</span>
        <button type="button" className="assessment-nav-button" disabled={isLast || submitting || timeExpired} onClick={() => setCurrentIndex(i => Math.min(questions.length - 1, i + 1))}>
          Next →
        </button>
        <button type="button" className="assessment-finish-button" disabled={submitting} onClick={submitAssessment}>
          {submitting ? "Submitting..." : "Finish"}
        </button>
      </div>

      {/* Footer */}
      <div className="assessment-footer">
        <p>Total Marks: {totalMarks}</p>
        <p>Select one answer for each question. You can review your answers before finishing.</p>
      </div>

    </section>
  );
}
