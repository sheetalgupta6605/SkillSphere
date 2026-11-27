import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { EmptyState } from "../../components/Layout";
import { StatusMessage } from "../../components/ui";

function formatDateTime(value) {
  if (!value) return "—";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString();
}

export function CandidateInterviews({ onNavigate }) {
  const [interviews, setInterviews] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    setLoading(true);
    api("/api/interviews")
      .then((data) => {
        if (alive) setInterviews(data || []);
      })
      .catch((err) => {
        if (alive) setError(err.message);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  return (
    <section className="dashboard-page candidate-form-page">
      <div className="page-heading">
        <div>
          <span className="eyebrow">Candidate Workspace</span>
          <h1>My <em>Interviews</em></h1>
          <p className="muted page-intro">
            View your scheduled SkillSphere interviews and join the live in-app room directly.
          </p>
        </div>
      </div>

      <StatusMessage tone="error">{error}</StatusMessage>

      {loading ? (
        <div className="loading">Loading your interviews…</div>
      ) : interviews.length === 0 ? (
        <EmptyState
          title="No interviews scheduled yet"
          text="When a recruiter invites you to an in-app interview, it will appear here."
        />
      ) : (
        <div className="management-list">
          {interviews.map((item) => {
            const isActive = ["scheduled", "rescheduled", "in_progress"].includes(item.status);
            return (
              <article className="management-card" key={item.id}>
                <div className="management-card-top">
                  <div>
                    <span className="eyebrow">{item.interview_type} Interview</span>
                    <h3>{item.job_title}{item.company_name ? ` · ${item.company_name}` : ""}</h3>
                    <p className="muted">
                      With {item.recruiter_name || "Recruiter"} · {formatDateTime(item.scheduled_at)} · {item.duration_minutes} min
                    </p>
                  </div>
                  <span className={`status-badge status-${item.status}`}>
                    {item.status.replaceAll("_", " ")}
                  </span>
                </div>

                {item.instructions && (
                  <p style={{ marginTop: 8 }}><strong>Instructions:</strong> {item.instructions}</p>
                )}

                {isActive && (
                  <div className="row-actions" style={{ marginTop: 14 }}>
                    <button
                      className="primary-button"
                      onClick={() => onNavigate(`interview-${item.room_code}`)}
                    >
                      Join Interview Room
                    </button>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

export default CandidateInterviews;
