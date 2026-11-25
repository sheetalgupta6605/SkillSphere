
import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { EmptyState } from "../../components/Layout";

const STATUS_LABELS = {
  not_started: "Not Started",
  in_progress: "In Progress",
  submitted: "Submitted",
  time_expired: "Time Expired",
};

export function AssessmentDashboard({ onNavigate }) {
  const [assessments, setAssessments] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    fetchAssessments();
  }, []);

  async function fetchAssessments() {
    setLoading(true);
    setError("");

    try {
      const data = await api("/api/assessment/candidate/assessments");
      setAssessments(data);
    } catch (err) {
      setError(err.message);
      setAssessments([]);
    } finally {
      setLoading(false);
    }
  }

  async function startAssessment(assessmentId) {
    setError("");

    try {
      sessionStorage.setItem("current_assessment_id", assessmentId);
      setNotice("Camera and consent checks are required before the assessment timer starts.");
      onNavigate("assessment-test");
    } catch (err) {
      setError(err.message);
      fetchAssessments();
    }
  }

  async function viewResults(assessmentId) {
    setError("");

    try {
      await api(`/api/assessment/candidate/results/${assessmentId}`);
      onNavigate("candidate-assessment-results");
    } catch (err) {
      setError(err.message);
    }
  }

  const now = new Date();

  return (
    <section className="dashboard-page candidate-form-page candidate-assessment-results-page">
      {error && <div className="error-box">{error}</div>}
      {notice && <div className="success-box">{notice}</div>}

      <span className="eyebrow">First Round Assessment</span>

      <h1>
        Technical <em>Assessment</em>
      </h1>

      <p className="muted page-intro">
        Complete your timed MCQ assessment to proceed to the next round.
      </p>

      {loading ? (
        <div className="loading">Loading assessments…</div>
      ) : assessments?.length ? (
        <div className="dashboard-two-column">
          {assessments.map((assessment) => {
            const deadline = assessment.deadline
              ? new Date(assessment.deadline)
              : null;

            const isDeadlinePassed =
              deadline &&
              !Number.isNaN(deadline.getTime()) &&
              now > deadline;

            // Actual candidate attempt status, not invitation status.
            const attemptStatus =
              assessment.attempt_status || "not_started";

            const isCompleted = [
              "submitted",
              "time_expired",
            ].includes(attemptStatus);

            const canStart =
              assessment.status === "sent" &&
              !isDeadlinePassed &&
              attemptStatus === "not_started";

            const canContinue =
              assessment.status === "sent" &&
              !isDeadlinePassed &&
              attemptStatus === "in_progress";

            return (
              <div className="wide-panel" key={assessment.id}>
                <div className="dashboard-panel assessment-card">
                  <div className="panel-heading">
                    <div>
                      <span className="eyebrow">
                        {assessment.title}
                      </span>

                      <h2>First Round – Technical Assessment</h2>
                    </div>
                  </div>

                  <div className="form-grid">
                    <div>
                      <strong>Instructions:</strong>
                      <p>
                        {assessment.instructions ||
                          "No specific instructions."}
                      </p>
                    </div>

                    <div>
                      <strong>Total Questions:</strong>{" "}
                      {assessment.total_questions}
                    </div>

                    <div>
                      <strong>Total Marks:</strong>{" "}
                      {assessment.total_marks}
                    </div>

                    <div>
                      <strong>Passing Marks:</strong>{" "}
                      {assessment.passing_marks}
                    </div>

                    <div>
                      <strong>Duration:</strong>{" "}
                      {assessment.duration_minutes} minutes
                    </div>

                    <div>
                      <strong>Deadline:</strong>{" "}
                      {deadline && !Number.isNaN(deadline.getTime())
                        ? deadline.toLocaleString()
                        : "Not specified"}
                    </div>

                    <div>
                      <strong>Invitation Status:</strong>{" "}
                      <span
                        className={`status-badge status-${assessment.status}`}
                      >
                        {assessment.status}
                      </span>
                    </div>

                    <div>
                      <strong>Attempt Status:</strong>{" "}
                      <span
                        className={`status-badge status-${attemptStatus}`}
                      >
                        {STATUS_LABELS[attemptStatus] || attemptStatus}
                      </span>
                    </div>
                  </div>

                  {isCompleted && (
                    <button
                      className="primary-button"
                      onClick={() => viewResults(assessment.id)}
                    >
                      View Results
                    </button>
                  )}

                  {canStart && (
                    <button
                      className="primary-button"
                      onClick={() => startAssessment(assessment.id)}
                    >
                      Start Test
                    </button>
                  )}

                  {canContinue && (
                    <button
                      className="primary-button"
                      onClick={() => startAssessment(assessment.id)}
                    >
                      Continue Test
                    </button>
                  )}

                  {isDeadlinePassed && !isCompleted && (
                    <div className="error-box">
                      This assessment deadline has passed.
                    </div>
                  )}

                  {!canStart &&
                    !canContinue &&
                    !isCompleted &&
                    !isDeadlinePassed && (
                      <button
                        className="secondary-button"
                        disabled
                      >
                        Assessment not yet available
                      </button>
                    )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <EmptyState
          title="No assessments"
          text="You haven't been invited to any assessments yet. Once shortlisted, your recruiter will send you an assessment."
        />
      )}
    </section>
  );
}
