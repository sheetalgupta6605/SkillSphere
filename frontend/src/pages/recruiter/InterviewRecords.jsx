import { useEffect, useState } from "react";
import { API_URL, api } from "../../lib/api";
import { EmptyState } from "../../components/Layout";
import { StatusMessage } from "../../components/ui";

const RECORD_TABS = [
  ["all", "All Records"],
  ["video", "Interview Video Records"],
  ["coding", "Coding Records"],
  ["proctoring", "Proctoring Logs"],
];

function formatDateTime(value) {
  if (!value) return "—";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString();
}

export function InterviewRecords() {
  const [records, setRecords] = useState([]);
  const [activeTab, setActiveTab] = useState("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [videoUrls, setVideoUrls] = useState({});
  const [loadingRec, setLoadingRec] = useState({});
  const [refreshVersion, setRefreshVersion] = useState(0);

  useEffect(() => {
    let alive = true;
    const refresh = (initial = false) => {
      if (initial) setLoading(true);
      api("/api/interviews/records")
        .then((data) => {
          if (alive) setRecords(data || []);
        })
        .catch((err) => {
          if (alive) setError(err.message);
        })
        .finally(() => {
          if (alive && initial) setLoading(false);
        });
    };
    const refreshOnFocus = () => refresh();
    refresh(true);
    const refreshTimer = window.setInterval(() => refresh(), 15000);
    window.addEventListener("focus", refreshOnFocus);
    return () => {
      alive = false;
      window.clearInterval(refreshTimer);
      window.removeEventListener("focus", refreshOnFocus);
    };
  }, [refreshVersion]);

  async function playRecording(interviewId, recordingId) {
    const key = `${interviewId}:${recordingId}`;
    if (videoUrls[key]) return;
    setLoadingRec((prev) => ({ ...prev, [key]: true }));
    setError("");
    try {
      const token = localStorage.getItem("skillsphere_token") || sessionStorage.getItem("skillsphere_token");
      const resp = await fetch(`${API_URL}/api/interviews/${interviewId}/recording/${recordingId}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!resp.ok) throw new Error("Failed to load interview recording.");
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      setVideoUrls((prev) => ({ ...prev, [key]: url }));
    } catch (err) {
      setError(err.message);
    } finally {
      setLoadingRec((prev) => ({ ...prev, [key]: false }));
    }
  }

  const filtered = records.filter((item) => {
    const hasVideo = (item.recordings || []).length > 0;
    const hasCoding = Boolean(
      item.final_coding_record ||
      (item.code_submissions || []).length > 0 ||
      (item.ai_evaluations || []).length > 0
    );
    const hasProctoring = (item.proctoring_logs || []).length > 0;
    if (activeTab === "video") return hasVideo;
    if (activeTab === "coding") return hasCoding;
    if (activeTab === "proctoring") return hasProctoring;
    return hasVideo || hasCoding || hasProctoring || item.status === "completed";
  });

  return (
    <section className="dashboard-page recruiter-form-page">
      <div className="page-heading">
        <div>
          <span className="eyebrow">Recruiter Workspace</span>
          <h1>Interview <em>Records</em></h1>
          <p className="muted page-intro">
            View saved interview video recordings and final coding evaluation records.
          </p>
        </div>
        <button type="button" className="secondary-button" onClick={() => setRefreshVersion((version) => version + 1)}>
          Refresh records
        </button>
      </div>

      <StatusMessage tone="error">{error}</StatusMessage>

      <div className="inbox-filters" role="tablist" style={{ marginBottom: 18 }}>
        {RECORD_TABS.map(([key, label]) => (
          <button
            key={key}
            className={activeTab === key ? "active" : ""}
            onClick={() => setActiveTab(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="loading">Loading interview records…</div>
      ) : filtered.length === 0 ? (
        <EmptyState
          title={activeTab === "coding" ? "No coding records available" : activeTab === "proctoring" ? "No proctoring logs available" : "No interview records available"}
          text={activeTab === "coding" ? "Final coding solutions and evaluations will appear here when they are saved." : activeTab === "video" ? "Interview videos will appear here when recording is enabled and saved." : activeTab === "proctoring" ? "Camera and other proctoring events will appear here when detected." : "Completed interviews, saved videos, coding evaluations, and proctoring events will appear here."}
        />
      ) : (
        <div className="management-list">
          {filtered.map((item) => {
            const recordings = item.recordings || [];
            const finalCoding =
              item.final_coding_record ||
              (item.code_submissions?.length ? item.code_submissions[item.code_submissions.length - 1] : null);
            const finalEval =
              finalCoding?.evaluation ||
              (item.ai_evaluations?.length ? item.ai_evaluations[item.ai_evaluations.length - 1] : null);

            return (
              <article className="management-card" key={item.id}>
                <div className="management-card-top">
                  <div>
                    <span className="eyebrow">{item.interview_type} Interview</span>
                    <h3>{item.candidate_name} · {item.job_title}</h3>
                    <p className="muted">
                      {item.candidate_email ? `${item.candidate_email} · ` : ""}
                      Date: {formatDateTime(item.scheduled_at)} · Duration: {item.duration_minutes} min
                    </p>
                  </div>
                  <span className={`status-badge status-${item.status}`}>
                    {item.status.replaceAll("_", " ")}
                  </span>
                </div>

                {/* INTERVIEW VIDEO RECORDS */}
                {(activeTab === "all" || activeTab === "video") && recordings.length > 0 && (
                  <div style={{ marginTop: 14 }}>
                    <span className="eyebrow">Interview Video Records ({recordings.length})</span>
                    <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 10 }}>
                      {recordings.map((rec, idx) => {
                        const key = `${item.id}:${rec.id}`;
                        return (
                          <div key={rec.id} className="dashboard-panel" style={{ padding: 12, margin: 0 }}>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
                              <div>
                                <strong>Video Recording #{idx + 1}</strong>
                                <p className="muted" style={{ margin: "2px 0 0", fontSize: "0.84rem" }}>
                                  Saved {formatDateTime(rec.created_at)} · {(rec.size_bytes / (1024 * 1024)).toFixed(2)} MB
                                </p>
                              </div>
                              {!videoUrls[key] && (
                                <button
                                  type="button"
                                  className="primary-button"
                                  disabled={Boolean(loadingRec[key])}
                                  onClick={() => playRecording(item.id, rec.id)}
                                >
                                  {loadingRec[key] ? "Loading Video…" : "Play Recording"}
                                </button>
                              )}
                            </div>
                            {videoUrls[key] && (
                              <video
                                controls
                                autoPlay
                                src={videoUrls[key]}
                                style={{ width: "100%", maxWidth: 640, marginTop: 12, borderRadius: 8, background: "#000" }}
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
                {(activeTab === "all" || activeTab === "video") && recordings.length === 0 && (
                  <p className="muted" style={{ marginTop: 12 }}>No interview video available for this session.</p>
                )}

                {/* CODING RECORDS */}
                {(activeTab === "all" || activeTab === "coding") && finalCoding && (
                  <div style={{ marginTop: 16 }}>
                    <span className="eyebrow">Coding Records</span>
                    <div className="dashboard-panel" style={{ padding: 12, marginTop: 8 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                        <div>
                          <strong>{finalCoding.problem_title || "Live Coding Problem"}</strong>{" "}
                          <span className="muted">({finalCoding.language})</span>
                        </div>
                        {finalEval && (
                          <span className="status-badge status-published">
                            Score: {finalEval.overall_score} / 100
                          </span>
                        )}
                      </div>

                      {finalCoding.test_summary && finalCoding.test_summary.total > 0 && (
                        <p className="muted" style={{ margin: "6px 0 0", fontSize: "0.84rem" }}>
                          Test Cases: {finalCoding.test_summary.passed} / {finalCoding.test_summary.total} passed · Time: {finalCoding.test_summary.total_time}s
                        </p>
                      )}

                      {finalCoding.evaluation_error && (
                        <p className="muted" style={{ margin: "8px 0 0" }}>
                          The final solution was saved, but automatic evaluation could not finish: {finalCoding.evaluation_error}
                        </p>
                      )}

                      {finalEval && (
                        <div style={{ marginTop: 8, fontSize: "0.84rem" }}>
                          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(115px, 1fr))", gap: 6 }}>
                            <div>Correctness: <strong>{finalEval.scores?.correctness}%</strong></div>
                            <div>Logic: <strong>{finalEval.scores?.logic}%</strong></div>
                          </div>
                          {finalEval.feedback && <p style={{ margin: "6px 0 0" }}>{finalEval.feedback}</p>}
                        </div>
                      )}

                      <details style={{ marginTop: 10 }}>
                        <summary style={{ cursor: "pointer", fontWeight: 600, fontSize: "0.85rem" }}>
                          View Final Submitted Code
                        </summary>
                        <pre style={{ marginTop: 8, padding: 10, background: "#0f172a", color: "#f8fafc", borderRadius: 6, overflowX: "auto", fontSize: "0.8rem" }}>
                          {finalCoding.code}
                        </pre>
                      </details>
                    </div>
                  </div>
                )}
                {(activeTab === "all" || activeTab === "coding") && !finalCoding && (
                  <p className="muted" style={{ marginTop: 12 }}>No coding records available for this interview.</p>
                )}

                {/* RECRUITER FEEDBACK & RATING */}
                {(item.rating || item.private_feedback || item.recruiter_notes) && (
                  <div style={{ marginTop: 16 }}>
                    <span className="eyebrow">Recruiter Feedback &amp; Performance Notes</span>
                    <div className="dashboard-panel" style={{ padding: 12, marginTop: 8, fontSize: "0.86rem" }}>
                      {item.rating && <p style={{ margin: "0 0 4px" }}><strong>Rating:</strong> {item.rating} / 5</p>}
                      {item.private_feedback && <p style={{ margin: "0 0 4px" }}><strong>Feedback:</strong> {item.private_feedback}</p>}
                      {item.recruiter_notes && <p style={{ margin: 0 }}><strong>Notes:</strong> {item.recruiter_notes}</p>}
                    </div>
                  </div>
                )}

                {/* PROCTORING LOGS */}
                {(activeTab === "all" || activeTab === "proctoring") && (item.proctoring_warning_count > 0 || (item.proctoring_logs || []).length > 0) && (
                  <div style={{ marginTop: 16 }}>
                    <span className="eyebrow">Proctoring Logs ({item.proctoring_warning_count || 0} detections)</span>
                    <div className="dashboard-panel" style={{ padding: 12, marginTop: 8, fontSize: "0.84rem" }}>
                      {(item.proctoring_logs || []).length === 0 ? (
                        <p className="muted" style={{ margin: 0 }}>No suspicious activity logged.</p>
                      ) : (
                        <ul style={{ margin: 0, paddingLeft: 18 }}>
                          {item.proctoring_logs.map((log, i) => (
                            <li key={log.id || i} style={{ marginBottom: 4 }}>
                              <strong>{formatDateTime(log.timestamp)}</strong> — {String(log.event_type || "activity").replaceAll("_", " ")}: {log.label}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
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

export default InterviewRecords;
