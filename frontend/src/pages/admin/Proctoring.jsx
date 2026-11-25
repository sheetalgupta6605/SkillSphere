import { useEffect, useState } from "react";
import { api, API_URL } from "../../lib/api";
import { EmptyState } from "../../components/Layout";

export function AdminProctoring() {
  const [reports, setReports] = useState(null);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState(null);
  const [recordingUrl, setRecordingUrl] = useState("");
  useEffect(() => { api("/api/assessment/admin/proctoring").then(setReports).catch(err => { setError(err.message); setReports([]); }); }, []);
  useEffect(() => () => { if (recordingUrl) URL.revokeObjectURL(recordingUrl); }, [recordingUrl]);

  async function openRecording(report) {
    setSelected(report); setError(""); setRecordingUrl("");
    if (!report.recording_bytes) return;
    try {
      const token = localStorage.getItem("skillsphere_token") || sessionStorage.getItem("skillsphere_token");
      const response = await fetch(`${API_URL}/api/assessment/recruiter/results/${report.assessment_id}/proctoring/recording`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!response.ok) throw new Error("Recording is unavailable or access was denied.");
      setRecordingUrl(URL.createObjectURL(await response.blob()));
    } catch (err) { setError(err.message); }
  }

  return <section className="dashboard-page admin-proctoring-page"><span className="eyebrow">Admin · Read only</span><h1>Proctoring <em>reports</em></h1><p className="muted page-intro">Review assessment recordings and event history. Signals are not automatic misconduct decisions.</p>{error && <div className="error-box" role="alert">{error}</div>}
    {reports === null ? <p className="loading">Loading proctoring reports…</p> : reports.length ? <div className="admin-proctoring-list">{reports.map(report => <article className="dashboard-panel admin-proctoring-card" key={`${report.assessment_id}-${report.candidate_id}`}><div className="panel-heading"><div><span className="eyebrow">{report.assessment_title}</span><h2>{report.candidate_name}</h2><p className="muted">Started {report.started_at ? new Date(report.started_at).toLocaleString() : "Not available"}</p></div><span className={`status-badge ${report.review_required ? "status-review" : "status-active"}`}>{report.review_required ? report.review_status?.replaceAll("_", " ") || "Review required" : "No flags"}</span></div><div className="admin-proctoring-meta"><span>{report.events?.length || 0} events</span><span>{report.recording_bytes ? `${(report.recording_bytes / 1024 / 1024).toFixed(1)} MB recording` : "No recording"}</span><span>Consent {report.consented_at ? new Date(report.consented_at).toLocaleString() : "not recorded"}</span></div><button className="secondary-button" onClick={() => openRecording(report)}>View report</button>{selected?.assessment_id === report.assessment_id && <div className="admin-proctoring-detail">{recordingUrl && <video className="proctoring-review-video" controls preload="metadata" src={recordingUrl}/>}<h3>Timestamped events</h3>{report.events?.length ? <ol className="proctoring-event-list">{[...report.events].reverse().map((event, index) => <li key={`${event.event_type}-${index}`}><strong>{event.event_type.replaceAll("_", " ")}</strong><time>{new Date(event.occurred_at || event.client_timestamp).toLocaleString()}</time>{event.details && <p>{event.details}</p>}</li>)}</ol> : <p className="muted">No events recorded.</p>}</div>}</article>)}</div> : <EmptyState title="No proctoring sessions" text="Candidate sessions will appear here after assessments are started."/>}
  </section>;
}
