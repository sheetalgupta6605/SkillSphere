import { useEffect, useState } from "react";
import { api } from "../../lib/api";

const STATUS_LABELS = {
  submitted: "Submitted",
  time_expired: "Time Expired",
};

export function CandidateAssessmentResults({ onNavigate }) {
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selectedResult, setSelectedResult] = useState(null);

  useEffect(() => {
    fetchResults();
  }, []);

  async function fetchResults() {
    setLoading(true);
    setError("");

    try {
      const data = await api("/api/assessment/candidate/assessments");

      const evaluated = (data || []).filter(
        (assessment) =>
          assessment.attempt_status === "submitted" ||
          assessment.attempt_status === "time_expired"
      );

      setResults(evaluated);
    } catch (err) {
      setError(err.message || "Unable to load results.");
      setResults([]);
    } finally {
      setLoading(false);
    }
  }

  async function viewDetail(assessmentId) {
    try {
      setError("");
      const detail = await api(
        `/api/assessment/candidate/results/${assessmentId}`
      );
      setSelectedResult(detail);
    } catch (err) {
      setError(err.message || "Unable to load assessment details.");
    }
  }

  const clearedCount = results.filter(
    (result) => result.result === "cleared"
  ).length;

  const notClearedCount = results.filter(
    (result) => result.result === "not_cleared"
  ).length;

  function resultLabel(result) {
    if (result === "cleared") return "Cleared";
    if (result === "not_cleared") return "Not Cleared";
    return "Pending Evaluation";
  }

  return (
    <section className="dashboard-page candidate-form-page candidate-assessment-results-page">
      {error && <div className="error-box">{error}</div>}

      <span className="eyebrow">Round 1 Results</span>
      <h1>
        My <em>Assessment Results</em>
      </h1>
      <p className="muted page-intro">
        Review your completed technical assessments. Correct answers and
        explanations are not disclosed.
      </p>

      <div className="stat-grid">
        <div className="stat-card pink">
          <span>Total Evaluated</span>
          <strong>{results.length}</strong>
          <small>Completed assessments</small>
        </div>

        <div className="stat-card green">
          <span>Round 1 Cleared</span>
          <strong>{clearedCount}</strong>
          <small>Eligible for Round 2</small>
        </div>

        <div className="stat-card red">
          <span>Not Cleared</span>
          <strong>{notClearedCount}</strong>
          <small>Below passing marks</small>
        </div>
      </div>

      {loading ? (
        <div className="loading">Loading results…</div>
      ) : results.length > 0 ? (
        <div className="dashboard-panel">
          <div className="panel-heading">
            <div>
              <span className="eyebrow">Assessment Outcomes</span>
              <h2>Completed Assessments</h2>
            </div>
          </div>

          <div className="data-list">
            {results.map((result) => (
              <div
                className="data-row"
                key={result.id}
                onClick={() => viewDetail(result.id)}
              >
                <div className="row-main">
                  <strong>{result.title}</strong>
                  <div className="muted">
                    {result.total_questions} questions ·{" "}
                    {result.duration_minutes} mins
                  </div>
                  <div className="muted">
                    {STATUS_LABELS[result.attempt_status] ||
                      result.attempt_status}
                  </div>
                </div>

                <div className="row-actions">
                  <span
                    className={`status-badge status-${result.result}`}
                  >
                    {resultLabel(result.result)}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="dashboard-panel">
          <div className="empty-state">
            <div className="empty-icon">✦</div>
            <h3>No evaluated assessments yet</h3>
            <p>
              Complete an assessment from your dashboard to see results here.
            </p>
          </div>
        </div>
      )}

      {selectedResult && (
        <div className="dashboard-panel" style={{ marginTop: 20 }}>
          <div className="panel-heading">
            <div>
              <span className="eyebrow">Assessment Detail</span>
              <h2>{selectedResult.assessment_title || "Assessment"}</h2>
            </div>

            <button
              className="secondary-button"
              onClick={() => setSelectedResult(null)}
            >
              Close
            </button>
          </div>

          <div className="form-grid">
            <div>
              <strong>Status:</strong>{" "}
              {STATUS_LABELS[selectedResult.status] ||
                selectedResult.status}
            </div>

            <div>
              <strong>Obtained Marks:</strong>{" "}
              {selectedResult.obtained_marks ?? "—"} /{" "}
              {selectedResult.total_marks}
            </div>

            <div>
              <strong>Passing Marks:</strong>{" "}
              {selectedResult.passing_marks}
            </div>

            <div>
              <strong>Result:</strong>{" "}
              <span
                className={`status-badge status-${selectedResult.result}`}
              >
                {resultLabel(selectedResult.result)}
              </span>
            </div>

            <div>
              <strong>Submitted:</strong>{" "}
              {selectedResult.submitted_at
                ? new Date(selectedResult.submitted_at).toLocaleString()
                : "—"}
            </div>

            <div>
              <strong>Evaluated:</strong>{" "}
              {selectedResult.evaluated_at
                ? new Date(selectedResult.evaluated_at).toLocaleString()
                : "—"}
            </div>

            <div>
              <strong>Correct Answers:</strong>{" "}
              {selectedResult.correct_count ?? "—"}
            </div>

            <div>
              <strong>Incorrect Answers:</strong>{" "}
              {selectedResult.incorrect_count ?? "—"}
            </div>

            <div>
              <strong>Unanswered:</strong>{" "}
              {selectedResult.unanswered_count ?? "—"}
            </div>

            <div>
              <strong>Percentage:</strong>{" "}
              {selectedResult.percentage ?? "—"}%
            </div>
          </div>

          <div
            style={{
              marginTop: 16,
              padding: "12px 16px",
              borderRadius: "10px",
              background:
                "color-mix(in srgb, var(--accent) 8%, var(--card))",
              border: "1px solid var(--border)",
              color: "var(--muted)",
              fontSize: "13px",
            }}
          >
            Correct answers and explanations are withheld to preserve
            assessment integrity.
          </div>
        </div>
      )}
    </section>
  );
}

export default CandidateAssessmentResults;