import { useEffect, useState } from "react";
import { API_URL, api } from "../../lib/api";
import { EmptyState } from "../../components/Layout";
import { StatusMessage } from "../../components/ui";

const TABS = [
  ["upcoming", "Upcoming"],
  ["completed", "Completed"],
  ["cancelled", "Cancelled"],
  ["all", "All"],
];

const INTERVIEW_TYPES = ["Technical", "HR", "General"];
const SCHEDULE_RETURN_KEY = "skillsphere_interview_schedule_return";
const ACTION_RESTORE_KEY = "skillsphere_recruiter_action_restore";

function readScheduleReturn() {
  try {
    return JSON.parse(sessionStorage.getItem(SCHEDULE_RETURN_KEY) || "null");
  } catch {
    return null;
  }
}

function formatDateTime(value) {
  if (!value) return "—";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString();
}

function toLocalDateTimeInput(value) {
  const d = value ? new Date(value) : new Date(Date.now() + 3600000);
  if (Number.isNaN(d.getTime())) return "";
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export function RecruiterInterviews({ onNavigate }) {
  const [scheduleContext] = useState(readScheduleReturn);
  const [interviews, setInterviews] = useState([]);
  const [candidates, setCandidates] = useState([]);
  const [tab, setTab] = useState("upcoming");
  const [loading, setLoading] = useState(true);
  const [clockNow, setClockNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [showSchedule, setShowSchedule] = useState(Boolean(scheduleContext?.applicationId));
  const [reportOpen, setReportOpen] = useState({});
  const [recordingUrls, setRecordingUrls] = useState({});

  async function loadRecording(interviewId, recordingId) {
    const key = `${interviewId}:${recordingId}`;
    if (recordingUrls[key]) return;
    try {
      const token = localStorage.getItem("skillsphere_token") || sessionStorage.getItem("skillsphere_token");
      const resp = await fetch(`${API_URL}/api/interviews/${interviewId}/recording/${recordingId}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!resp.ok) throw new Error("Unable to load recording");
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      setRecordingUrls((prev) => ({ ...prev, [key]: url }));
    } catch (err) {
      setError(err.message);
    }
  }

  const [form, setForm] = useState({
    application_id: scheduleContext?.applicationId || "",
    scheduled_at: toLocalDateTimeInput(),
    duration_minutes: 30,
    interview_type: "Technical",
    instructions: "",
  });

  const [rescheduleTarget, setRescheduleTarget] = useState(null);
  const [rescheduleForm, setRescheduleForm] = useState({
    scheduled_at: "",
    duration_minutes: 30,
    interview_type: "Technical",
    instructions: "",
  });

  const [historyOpen, setHistoryOpen] = useState({});

  async function loadAll(activeTab = tab, showLoading = true) {
    if (showLoading) setLoading(true);
    if (showLoading) setError("");
    try {
      const [list, eligible] = await Promise.all([
        api(`/api/interviews?status=${encodeURIComponent(activeTab)}`),
        api("/api/interviews/eligible-candidates"),
      ]);
      setInterviews(list || []);
      setCandidates(eligible || []);
    } catch (err) {
      setError(err.message);
    } finally {
      if (showLoading) setLoading(false);
    }
  }

  useEffect(() => {
    loadAll(tab);
    const refreshTimer = window.setInterval(() => loadAll(tab, false), 15000);
    return () => window.clearInterval(refreshTimer);
  }, [tab]);

  useEffect(() => {
    const timer = window.setInterval(() => setClockNow(Date.now()), 15000);
    return () => window.clearInterval(timer);
  }, []);

  async function handleSchedule(e) {
    e.preventDefault();
    if (!form.application_id) {
      setError("Please select a shortlisted candidate and job.");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const payload = {
        application_id: form.application_id,
        scheduled_at: new Date(form.scheduled_at).toISOString(),
        duration_minutes: Number(form.duration_minutes),
        interview_type: form.interview_type,
        instructions: form.instructions,
      };
      await api("/api/interviews", { method: "POST", body: JSON.stringify(payload) });
      if (scheduleContext?.applicationId === form.application_id) {
        sessionStorage.removeItem(SCHEDULE_RETURN_KEY);
        sessionStorage.setItem(ACTION_RESTORE_KEY, JSON.stringify({
          applicationId: scheduleContext.applicationId,
          showInterviewForm: true,
          message: "Interview scheduled and invitation sent to the candidate.",
        }));
        onNavigate(scheduleContext.returnPage || `recruiter-app-${scheduleContext.applicationId}`);
        return;
      }
      setNotice("In-app interview scheduled and invitation sent to candidate.");
      setShowSchedule(false);
      setForm({
        application_id: "",
        scheduled_at: toLocalDateTimeInput(),
        duration_minutes: 30,
        interview_type: "Technical",
        instructions: "",
      });
      await loadAll(tab);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function closeScheduler() {
    if (scheduleContext?.applicationId) {
      sessionStorage.removeItem(SCHEDULE_RETURN_KEY);
      onNavigate(scheduleContext.returnPage || `recruiter-app-${scheduleContext.applicationId}`);
      return;
    }
    setShowSchedule(false);
  }

  function openReschedule(item) {
    setRescheduleTarget(item.id);
    setRescheduleForm({
      scheduled_at: toLocalDateTimeInput(item.scheduled_at),
      duration_minutes: item.duration_minutes || 30,
      interview_type: item.interview_type || "Technical",
      instructions: item.instructions || "",
    });
  }

  async function handleReschedule(e) {
    e.preventDefault();
    if (!rescheduleTarget) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api(`/api/interviews/${rescheduleTarget}/reschedule`, {
        method: "PATCH",
        body: JSON.stringify({
          scheduled_at: new Date(rescheduleForm.scheduled_at).toISOString(),
          duration_minutes: Number(rescheduleForm.duration_minutes),
          interview_type: rescheduleForm.interview_type,
          instructions: rescheduleForm.instructions,
        }),
      });
      setNotice("Interview rescheduled and candidate notified.");
      setRescheduleTarget(null);
      await loadAll(tab);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleCancel(item) {
    const reason = window.prompt(`Cancel interview with ${item.candidate_name}? Optional reason:`, "");
    if (reason === null) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api(`/api/interviews/${item.id}/cancel`, {
        method: "PATCH",
        body: JSON.stringify({ reason }),
      });
      setNotice("Interview cancelled.");
      await loadAll(tab);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="dashboard-page recruiter-form-page">
      <div className="page-heading">
        <div>
          <span className="eyebrow">Recruiter Workspace</span>
          <h1>In-App <em>Interviews</em></h1>
          <p className="muted page-intro">
            Schedule, host, and manage live audio/video interviews directly inside SkillSphere.
          </p>
        </div>
        <button
          className="primary-button"
          onClick={() => showSchedule ? closeScheduler() : setShowSchedule(true)}
        >
          {showSchedule ? "Close Scheduler" : "+ Schedule Interview"}
        </button>
      </div>

      <StatusMessage tone="error">{error}</StatusMessage>
      <StatusMessage tone="success">{notice}</StatusMessage>

      {showSchedule && (
        <form className="dashboard-panel profile-form" onSubmit={handleSchedule}>
          <div className="panel-heading">
            <div>
              <span className="eyebrow">New Session</span>
              <h2>Schedule In-App Interview</h2>
            </div>
          </div>
          <div className="form-grid">
            <label>
              Shortlisted Candidate & Job
              <select
                required
                value={form.application_id}
                onChange={(e) => setForm((c) => ({ ...c, application_id: e.target.value }))}
              >
                <option value="">Select candidate & application</option>
                {candidates.map((c) => (
                  <option key={c.application_id} value={c.application_id}>
                    {c.candidate_name} ({c.candidate_email}) · {c.job_title} [{c.application_status.replaceAll("_", " ")}]
                  </option>
                ))}
              </select>
            </label>
            <label>
              Interview Type
              <select
                value={form.interview_type}
                onChange={(e) => setForm((c) => ({ ...c, interview_type: e.target.value }))}
              >
                {INTERVIEW_TYPES.map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </label>
            <label>
              Date & Time
              <input
                type="datetime-local"
                required
                value={form.scheduled_at}
                onChange={(e) => setForm((c) => ({ ...c, scheduled_at: e.target.value }))}
              />
            </label>
            <label>
              Duration (minutes)
              <input
                type="number"
                min="10"
                max="240"
                required
                value={form.duration_minutes}
                onChange={(e) => setForm((c) => ({ ...c, duration_minutes: Number(e.target.value) }))}
              />
            </label>
          </div>
          <label>
            Interview Instructions (visible to candidate)
            <textarea
              rows="3"
              placeholder="Topics to prepare, coding environment notes, or agenda…"
              value={form.instructions}
              onChange={(e) => setForm((c) => ({ ...c, instructions: e.target.value }))}
            />
          </label>
          <div className="row-actions" style={{ marginTop: 12 }}>
            <button type="submit" className="primary-button" disabled={busy}>
              {busy ? "Scheduling…" : "Schedule & Send Invite"}
            </button>
            <button type="button" className="secondary-button" onClick={closeScheduler}>
              Cancel
            </button>
          </div>
        </form>
      )}

      <div className="inbox-filters" role="tablist" style={{ marginBottom: 18 }}>
        {TABS.map(([key, label]) => (
          <button
            key={key}
            className={tab === key ? "active" : ""}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="loading">Loading interviews…</div>
      ) : interviews.length === 0 ? (
        <EmptyState
          title={`No ${tab === "all" ? "" : tab + " "}interviews`}
          text="Schedule an in-app interview with a shortlisted candidate using the button above."
        />
      ) : (
        <div className="management-list">
          {interviews.map((item) => {
            const scheduledAt = item.scheduled_at ? new Date(item.scheduled_at).getTime() : 0;
            const expiresAt = item.expires_at ? new Date(item.expires_at).getTime() : 0;
            const linkExpired = Boolean(item.link_expired) || (expiresAt > 0 && expiresAt <= clockNow);
            const stillUpcoming = scheduledAt > clockNow;
            const canReschedule = item.can_reschedule == null
              ? !linkExpired && stillUpcoming && ["scheduled", "rescheduled"].includes(item.status)
              : Boolean(item.can_reschedule) && !linkExpired && stillUpcoming;
            const canJoin = ["scheduled", "rescheduled", "in_progress"].includes(item.status) && !linkExpired;
            const isActive = ["scheduled", "rescheduled", "in_progress"].includes(item.status);
            const displayStatus = linkExpired && isActive ? "Link Expired" : item.status.replaceAll("_", " ");
            return (
              <article className="management-card" key={item.id}>
                <div className="management-card-top">
                  <div>
                    <span className="eyebrow">{item.interview_type} Interview</span>
                    <h3>{item.candidate_name} · {item.job_title}</h3>
                    <p className="muted">
                      {item.candidate_email ? `${item.candidate_email} · ` : ""}
                      {formatDateTime(item.scheduled_at)} · {item.duration_minutes} min
                    </p>
                  </div>
                  <span className={`status-badge status-${linkExpired && isActive ? "expired" : item.status}`}>
                    {displayStatus}
                  </span>
                </div>

                {item.instructions && (
                  <p style={{ marginTop: 8 }}><strong>Instructions:</strong> {item.instructions}</p>
                )}

                {canJoin && (
                  <p className="muted" style={{ fontSize: "0.88rem", marginTop: 6 }}>
                    Internal Room: <code>/interview/{item.room_code}</code>
                  </p>
                )}
                {linkExpired && isActive && (
                  <p className="muted" style={{ fontSize: "0.88rem", marginTop: 6 }}>
                    This interview link is no longer available.
                  </p>
                )}

                {item.status === "completed" && (item.rating || item.private_feedback || item.recruiter_notes) && (
                  <div className="dashboard-panel" style={{ marginTop: 12, padding: 12 }}>
                    <span className="eyebrow">Private Evaluation (Recruiter Only)</span>
                    {item.rating && <p><strong>Rating:</strong> {item.rating} / 5</p>}
                    {item.private_feedback && <p><strong>Feedback:</strong> {item.private_feedback}</p>}
                    {item.recruiter_notes && <p><strong>Notes:</strong> {item.recruiter_notes}</p>}
                  </div>
                )}

                <div className="row-actions" style={{ marginTop: 14 }}>
                  {canJoin && (
                    <>
                      <button
                        className="primary-button"
                        onClick={() => onNavigate(`interview-${item.room_code}`)}
                      >
                        Join Interview Room
                      </button>
                      {canReschedule && <button
                        className="secondary-button"
                        onClick={() => openReschedule(item)}
                      >
                        Reschedule
                      </button>}
                      <button
                        className="text-button danger-text"
                        onClick={() => handleCancel(item)}
                      >
                        Cancel
                      </button>
                    </>
                  )}
                </div>

                {rescheduleTarget === item.id && (
                  <form className="dashboard-panel profile-form" style={{ marginTop: 14 }} onSubmit={handleReschedule}>
                    <h4>Reschedule Interview</h4>
                    <div className="form-grid">
                      <label>
                        New Date & Time
                        <input
                          type="datetime-local"
                          required
                          value={rescheduleForm.scheduled_at}
                          onChange={(e) => setRescheduleForm((c) => ({ ...c, scheduled_at: e.target.value }))}
                        />
                      </label>
                      <label>
                        Duration (minutes)
                        <input
                          type="number"
                          min="10"
                          max="240"
                          required
                          value={rescheduleForm.duration_minutes}
                          onChange={(e) => setRescheduleForm((c) => ({ ...c, duration_minutes: Number(e.target.value) }))}
                        />
                      </label>
                      <label>
                        Type
                        <select
                          value={rescheduleForm.interview_type}
                          onChange={(e) => setRescheduleForm((c) => ({ ...c, interview_type: e.target.value }))}
                        >
                          {INTERVIEW_TYPES.map((t) => (
                            <option key={t} value={t}>{t}</option>
                          ))}
                        </select>
                      </label>
                    </div>
                    <label>
                      Instructions
                      <textarea
                        rows="2"
                        value={rescheduleForm.instructions}
                        onChange={(e) => setRescheduleForm((c) => ({ ...c, instructions: e.target.value }))}
                      />
                    </label>
                    <div className="row-actions" style={{ marginTop: 10 }}>
                      <button type="submit" className="primary-button" disabled={busy}>Save Reschedule</button>
                      <button type="button" className="secondary-button" onClick={() => setRescheduleTarget(null)}>Cancel</button>
                    </div>
                  </form>
                )}

              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

export default RecruiterInterviews;
