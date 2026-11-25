import { useEffect, useMemo, useState } from "react";
import { api, API_URL } from "../../lib/api";
import { EmptyState } from "../../components/Layout";

const STATUS_LABELS = {
  not_started: "Not Started",
  in_progress: "In Progress",
  submitted: "Submitted",
  time_expired: "Time Expired",
};

function durationLabel(startedAt, submittedAt) {
  if (!startedAt) return "Not started";
  const start = new Date(startedAt).getTime();
  const end = submittedAt ? new Date(submittedAt).getTime() : NaN;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return "In progress";
  const seconds = Math.max(0, Math.floor((end - start) / 1000));
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function readable(value) {
  if (Array.isArray(value)) return value.map(readable).filter(Boolean).join(", ") || "Not provided";
  if (value && typeof value === "object") {
    const label = value.name || value.title || value.degree || value.qualification || value.job_title || value.role || "";
    const org = value.institution || value.school || value.company || value.organization || "";
    const detail = value.description || value.field_of_study || value.end_year || value.year || "";
    return [label, org, detail].filter(Boolean).join(" · ") || "Not provided";
  }
  return String(value || "").trim() || "Not provided";
}

function groupPerformance(questions = [], answers = [], key) {
  const answerById = new Map(answers.map((answer) => [answer.question_id, answer]));
  const groups = new Map();
  questions.forEach((question) => {
    const label = question[key] || (key === "topic" ? question.subtopic : "Unspecified");
    const group = groups.get(label) || { label, score: 0, totalMarks: 0, pending: false };
    const answer = answerById.get(question.id);
    const marks = Number(question.marks || 1);
    group.totalMarks += marks;
    if (question.question_type === "subjective" && !answer?.manually_graded) group.pending = true;
    else group.score += answer?.manually_graded ? Number(answer.marks || 0) : answer?.is_correct ? marks : 0;
    groups.set(label, group);
  });
  return [...groups.values()].map((group) => ({
    ...group,
    percentage: group.totalMarks ? Math.round((group.score / group.totalMarks) * 100) : 0,
  }));
}

export function AssessmentResults({ onNavigate, assessmentId }) {
  const [results, setResults] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selectedResult, setSelectedResult] = useState(null);
  const [selectedSummary, setSelectedSummary] = useState(null);
  const [candidateProfile, setCandidateProfile] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [activeTab, setActiveTab] = useState("overview");
  const [gradeDrafts, setGradeDrafts] = useState({});
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [proctoringReport, setProctoringReport] = useState(null);
  const [recordingUrl, setRecordingUrl] = useState("");
  const [proctoringError, setProctoringError] = useState("");
  const [reviewNotes, setReviewNotes] = useState("");
  const [reviewBusy, setReviewBusy] = useState(false);

  useEffect(() => { fetchResults(); }, []);
  useEffect(() => {
    if (!assessmentId || !results?.length) return;
    const match = results.find((item) => item.id === assessmentId);
    if (match) viewDetail(match);
  }, [assessmentId, results]);

  useEffect(() => {
    if (!selectedResult) return undefined;
    const onKeyDown = (event) => { if (event.key === "Escape") closeDetail(); };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedResult, recordingUrl]);

  async function fetchResults() {
    setLoading(true);
    setError("");
    try { setResults(await api("/api/assessment/recruiter/results")); }
    catch (err) { setError(err.message); setResults([]); }
    finally { setLoading(false); }
  }

  async function viewDetail(summary) {
    setSelectedSummary(summary);
    setSelectedResult(null);
    setCandidateProfile(null);
    setProctoringReport(null); setRecordingUrl(""); setProctoringError(""); setReviewNotes("");
    setActiveTab("overview");
    setDetailLoading(true);
    try {
      const [detail, profile] = await Promise.all([
        api(`/api/assessment/recruiter/results/${summary.id}`),
        api(`/api/recruiter/applicants/${summary.application_id}`).catch(() => null),
      ]);
      setSelectedResult(detail);
      setCandidateProfile(profile);
    } catch (err) { setError(err.message); setSelectedSummary(null); }
    finally { setDetailLoading(false); }
  }

  function closeDetail() {
    setSelectedResult(null);
    setSelectedSummary(null);
    setCandidateProfile(null);
    if (recordingUrl) URL.revokeObjectURL(recordingUrl);
    setRecordingUrl(""); setProctoringReport(null);
  }

  async function loadProctoring() {
    setProctoringError("");
    try {
      const report = await api(`/api/assessment/recruiter/results/${selectedSummary.id}/proctoring`);
      setProctoringReport(report);
      setReviewNotes(report.review_notes || "");
      if (report.recording_bytes > 0 && !recordingUrl) {
        const token = localStorage.getItem("skillsphere_token") || sessionStorage.getItem("skillsphere_token");
        const response = await fetch(`${API_URL}/api/assessment/recruiter/results/${selectedSummary.id}/proctoring/recording`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
        if (!response.ok) throw new Error("Recording could not be loaded. Check that you are authorized to view it.");
        setRecordingUrl(URL.createObjectURL(await response.blob()));
      }
    } catch (err) { setProctoringError(err.message || "Proctoring report is unavailable."); }
  }

  async function saveProctorReview(review_status) {
    if (!selectedSummary) return;
    setReviewBusy(true); setProctoringError("");
    try {
      await api(`/api/assessment/recruiter/results/${selectedSummary.id}/proctoring/review`, { method: "PATCH", body: JSON.stringify({ review_status, review_notes: reviewNotes }) });
      await loadProctoring();
    } catch (err) { setProctoringError(err.message); }
    finally { setReviewBusy(false); }
  }

  async function gradeSubjective(resultId, questionId) {
    const draft = gradeDrafts[questionId] || {};
    try {
      await api(`/api/assessment/recruiter/results/${resultId}/grade`, {
        method: "POST",
        body: JSON.stringify({ grades: [{ question_id: questionId, score: Number(draft.score || 0), feedback: draft.feedback || "" }] }),
      });
      if (selectedSummary) {
        const refreshed = await api(`/api/assessment/recruiter/results/${selectedSummary.id}`);
        setSelectedResult(refreshed);
      }
      await fetchResults();
    } catch (err) { setError(err.message); }
  }

  const clearedCount = (results || []).filter((result) => result.result === "cleared").length;
  const notClearedCount = (results || []).filter((result) => result.result === "not_cleared").length;
  const pendingCount = (results || []).filter((result) => result.result === "pending").length;
  const filteredResults = useMemo(() => (results || []).filter((result) => {
    const matchesStatus = statusFilter === "all" || result.result === statusFilter;
    const haystack = `${result.candidate_name || ""} ${result.job_title || ""} ${result.company_name || ""} ${result.assessment_title || ""}`.toLowerCase();
    return matchesStatus && haystack.includes(query.trim().toLowerCase());
  }), [results, statusFilter, query]);

  const topicPerformance = selectedResult ? groupPerformance(selectedResult.question_details, selectedResult.candidate_answers, "topic") : [];
  const strengthAreas = topicPerformance.filter((item) => item.percentage >= 70);
  const weakAreas = topicPerformance.filter((item) => item.percentage < 50);
  const candidate = candidateProfile?.candidate || {};
  const canContinueRound2 = selectedSummary?.result === "cleared"
    && Number(selectedSummary?.obtained_marks) >= Number(selectedSummary?.passing_marks);

  return (
    <section className="dashboard-page recruiter-form-page recruiter-assessment-results-page">
      {error && <div className="error-box" role="alert">{error}<button className="text-button" onClick={() => setError("")}>Dismiss</button></div>}
      <header className="results-page-heading">
        <div><span className="eyebrow">Recruiter Workspace · Assessments</span><h1>First Round <em>Assessment Results</em></h1>
          <p className="muted page-intro">Review candidate performance, inspect answers, and move qualifying candidates to Round 2.</p></div>
      </header>

      <div className="stat-grid results-summary-grid">
        <div className="stat-card"><span>Total Assessments</span><strong>{results?.length ?? "—"}</strong><small>Assigned to candidates</small></div>
        <div className="stat-card results-cleared"><span>Round 1 Cleared</span><strong>{clearedCount}</strong><small>Meet passing criteria</small></div>
        <div className="stat-card results-not-cleared"><span>Not Cleared</span><strong>{notClearedCount}</strong><small>Below passing marks</small></div>
        <div className="stat-card results-pending"><span>Pending</span><strong>{pendingCount}</strong><small>Awaiting completion or review</small></div>
      </div>

      <section className="dashboard-panel outcomes-panel">
        <div className="panel-heading outcomes-heading"><div><span className="eyebrow">Candidate Results</span><h2>Assessment Outcomes</h2></div><span className="results-count">{filteredResults.length} candidate{filteredResults.length === 1 ? "" : "s"}</span></div>
        <div className="results-filters">
          <label className="results-search-label">Search candidates
            <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Name, job title, company…" />
          </label>
          <label>Status
            <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
              <option value="all">All statuses</option><option value="cleared">Round 1 cleared</option><option value="not_cleared">Not cleared</option><option value="pending">Pending</option>
            </select>
          </label>
        </div>

        {loading ? <div className="loading">Loading assessment outcomes…</div> : filteredResults.length ? <div className="results-candidate-list">
          {filteredResults.map((result) => {
            const passed = result.result === "cleared" && Number(result.obtained_marks) >= Number(result.passing_marks);
            const submittedCount = Number(result.correct_count || 0) + Number(result.incorrect_count || 0) + Number(result.unanswered_count || 0);
            return <article className="results-candidate-card" key={result.id}>
              <div className="results-candidate-heading"><div className="results-candidate-identity"><span className="results-avatar">{(result.candidate_name || "C").trim().charAt(0).toUpperCase()}</span><div><h3>{result.candidate_name || "Candidate"}</h3><p>{result.job_title || "Job not available"} <span>·</span> {result.company_name || "Company not available"}</p><small>{result.assessment_title}</small></div></div>
                <span className={`status-badge status-${result.result}`}>{result.result === "cleared" ? "Round 1 Cleared" : result.result === "not_cleared" ? "Not Cleared" : STATUS_LABELS[result.attempt_status] || "Pending"}</span>
              </div>
              <div className="results-metrics-grid">
                <div><span>Marks</span><strong>{result.obtained_marks ?? "—"}<small> / {result.total_marks}</small></strong></div>
                <div><span>Percentage</span><strong>{result.percentage == null ? "—" : `${result.percentage}%`}</strong></div>
                <div><span>Time taken</span><strong>{durationLabel(result.started_at, result.submitted_at)}</strong></div>
                <div><span>Correct</span><strong>{result.correct_count ?? "—"}</strong></div>
                <div><span>Incorrect</span><strong>{result.incorrect_count ?? "—"}</strong></div>
                <div><span>Unanswered</span><strong>{result.unanswered_count ?? (submittedCount ? 0 : "—")}</strong></div>
              </div>
              <div className="results-card-actions"><button className="secondary-button" onClick={() => viewDetail(result)}>View Details</button><button className="primary-button" disabled={!passed} title={passed ? "Open candidate profile to continue with Round 2" : "Round 2 is available after the candidate meets the passing marks"} onClick={() => onNavigate(`recruiter-app-${result.application_id}`)}>Round 2</button></div>
            </article>;
          })}
        </div> : <EmptyState title={results?.length ? "No matching results" : "No assessment outcomes yet"} text={results?.length ? "Try another name, job, company, or status filter." : "Candidate outcomes appear here after assessments are assigned."} />}
      </section>

      {selectedSummary && <div className="results-drawer-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) closeDetail(); }}>
        <aside className="results-detail-drawer" role="dialog" aria-modal="true" aria-label="Assessment result details">
          <div className="results-drawer-header"><div><span className="eyebrow">Candidate Assessment</span><h2>{selectedSummary.candidate_name || "Candidate"}</h2><p>{selectedSummary.job_title} · {selectedSummary.company_name}</p></div><button className="icon-button results-drawer-close" aria-label="Close details" onClick={closeDetail}>×</button></div>
          <div className="results-drawer-tabs" role="tablist" aria-label="Candidate result detail sections">
            {[["overview", "Overview"], ["questions", "Question-wise Results"], ["profile", "Candidate Profile"], ["proctoring", "Proctoring"]].map(([tab, label]) => <button key={tab} role="tab" aria-selected={activeTab === tab} className={activeTab === tab ? "active" : ""} onClick={() => { setActiveTab(tab); if (tab === "proctoring" && !proctoringReport) loadProctoring(); }}>{label}</button>)}
          </div>
          {detailLoading ? <div className="loading drawer-loading">Loading candidate details…</div> : selectedResult && <div className="results-drawer-content">
            {activeTab === "overview" && <>
              <section className="drawer-section"><span className="eyebrow">Assessment Summary</span><h3>{selectedResult.assessment_title || selectedSummary.assessment_title}</h3><div className="drawer-summary-grid">
                <div><span>Status</span><strong>{STATUS_LABELS[selectedResult.status] || selectedResult.status}</strong></div>
                <div><span>Result</span><strong className={`result-text result-${selectedResult.result}`}>{selectedResult.result === "cleared" ? "Round 1 Cleared" : selectedResult.result === "not_cleared" ? "Not Cleared" : "Pending review"}</strong></div>
                <div><span>Marks</span><strong>{selectedResult.obtained_marks ?? "—"} / {selectedResult.total_marks}</strong></div>
                <div><span>Passing marks</span><strong>{selectedResult.passing_marks}</strong></div>
                <div><span>Percentage</span><strong>{selectedResult.percentage == null ? "—" : `${selectedResult.percentage}%`}</strong></div>
                <div><span>Time taken</span><strong>{durationLabel(selectedResult.started_at, selectedResult.submitted_at)}</strong></div>
                <div><span>Correct</span><strong>{selectedResult.correct_count ?? "—"}</strong></div>
                <div><span>Incorrect</span><strong>{selectedResult.incorrect_count ?? "—"}</strong></div>
                <div><span>Unanswered</span><strong>{selectedResult.unanswered_count ?? "—"}</strong></div>
              </div></section>
              <section className="drawer-section"><span className="eyebrow">Performance by topic</span><h3>Strengths and growth areas</h3><div className="topic-performance-list">{topicPerformance.length ? topicPerformance.map((item) => <div key={item.label}><span>{item.label}{item.pending ? " · Review pending" : ""}</span><strong>{item.score}/{item.totalMarks} · {item.percentage}%</strong><div className="topic-progress"><span style={{ width: `${item.percentage}%` }} /></div></div>) : <p className="muted">Topic data is not available for this assessment.</p>}</div>
                <div className="drawer-strengths"><div><strong>Strengths</strong><p>{strengthAreas.map((item) => item.label).join(", ") || "Not available yet"}</p></div><div><strong>Needs review</strong><p>{weakAreas.map((item) => item.label).join(", ") || "Not available yet"}</p></div></div>
              </section>
            </>}

            {activeTab === "questions" && <section className="drawer-section"><span className="eyebrow">Assessment Review</span><h3>Question-wise Results</h3>
              {selectedResult.question_details?.length ? <div className="question-result-list">{selectedResult.question_details.map((question, index) => {
                const answer = (selectedResult.candidate_answers || []).find((item) => item.question_id === question.id);
                const subjective = question.question_type === "subjective";
                const pending = subjective && !answer?.manually_graded;
                const correct = subjective ? answer?.manually_graded && Number(answer.marks || 0) >= Number(question.marks || 0) : Boolean(answer?.is_correct);
                const status = pending ? "Review pending" : correct ? "Correct" : answer ? "Incorrect" : "Unanswered";
                return <article className="question-result-card" key={question.id || index}>
                  <div className="question-result-top"><strong>Question {index + 1}</strong><span className={`question-result-status ${pending ? "pending" : correct ? "correct" : answer ? "incorrect" : "unanswered"}`}>{status}</span></div>
                  <p className="question-result-text">{question.question_text}</p>
                  <div className="question-answer-detail"><span>Submitted answer</span><p>{subjective ? answer?.answer_text || "No answer recorded" : answer?.selected_option ? `${answer.selected_option}${question.options?.find((option) => option.label === answer.selected_option)?.text ? ` · ${question.options.find((option) => option.label === answer.selected_option).text}` : ""}` : "No answer recorded"}</p></div>
                  <div className="question-answer-detail"><span>Correct answer</span><p>{subjective ? question.expected_answer || "Manual review" : `${question.correct_answer || "Not provided"}${question.options?.find((option) => option.label === question.correct_answer)?.text ? ` · ${question.options.find((option) => option.label === question.correct_answer).text}` : ""}`}</p></div>
                  {subjective && <>{answer?.manually_graded ? <div className="question-manual-score">Manual score: {answer.marks}/{question.marks} · {answer.feedback || "No feedback"}</div> : <div className="question-grade-form"><label>Score (out of {question.marks})<input type="number" min="0" max={question.marks} step="0.5" value={gradeDrafts[question.id]?.score ?? ""} onChange={(event) => setGradeDrafts((current) => ({ ...current, [question.id]: { ...current[question.id], score: event.target.value } }))} /></label><label>Feedback<textarea value={gradeDrafts[question.id]?.feedback || ""} onChange={(event) => setGradeDrafts((current) => ({ ...current, [question.id]: { ...current[question.id], feedback: event.target.value } }))} /></label><button className="primary-button" onClick={() => gradeSubjective(selectedResult.assessment_id, question.id)}>Save score</button></div>}</>}
                </article>;
              })}</div> : <p className="muted">Question details are not available yet.</p>}
            </section>}

            {activeTab === "profile" && <section className="drawer-section"><span className="eyebrow">Candidate Profile</span><h3>{candidate.full_name || selectedResult.candidate_name}</h3>
              <div className="candidate-profile-fields"><div><span>Email</span><p>{candidate.email || "Not provided"}</p></div><div><span>Phone</span><p>{candidate.phone || "Not provided"}</p></div><div><span>Headline</span><p>{candidate.headline || "Not provided"}</p></div><div><span>Location</span><p>{candidate.location || "Not provided"}</p></div><div><span>Technical skills</span><p>{readable(candidate.technical_skills || candidate.skills)}</p></div><div><span>Soft skills</span><p>{readable(candidate.soft_skills)}</p></div><div><span>Education</span><p>{readable(candidate.education)}</p></div><div><span>Certifications</span><p>{readable(candidate.certifications)}</p></div><div><span>Experience</span><p>{readable(candidate.experience)}</p></div><div><span>Internships</span><p>{readable(candidate.internships)}</p></div><div><span>Projects</span><p>{readable(candidate.projects)}</p></div></div>
              {candidateProfile?.resume?.available && <button className="secondary-button" onClick={() => onNavigate(`recruiter-app-${selectedSummary.application_id}`)}>Open full candidate profile</button>}
            </section>}
            {activeTab === "proctoring" && <section className="drawer-section"><span className="eyebrow">Session review</span><h3>Proctoring report</h3>
              {proctoringError && <div className="error-box" role="alert">{proctoringError}</div>}
              {!proctoringReport && !proctoringError && <p className="muted">Loading proctoring details…</p>}
              {proctoringReport && <>
                <div className="drawer-summary-grid"><div><span>Recording</span><strong>{proctoringReport.recording_status || "Unavailable"}</strong></div><div><span>Consent time</span><strong>{proctoringReport.consented_at ? new Date(proctoringReport.consented_at).toLocaleString() : "Not recorded"}</strong></div><div><span>Review status</span><strong>{(proctoringReport.review_status || "clear").replaceAll("_", " ")}</strong></div><div><span>Events</span><strong>{proctoringReport.events?.length || 0}</strong></div></div>
                {recordingUrl ? <video className="proctoring-review-video" controls preload="metadata" src={recordingUrl}/> : <p className="muted">{proctoringReport.recording_bytes ? "Recording is not available to load." : "No recording segments were saved."}</p>}
                <h4>Timestamped events</h4>{proctoringReport.events?.length ? <ol className="proctoring-event-list">{[...proctoringReport.events].reverse().map((event, index) => <li key={`${event.event_type}-${index}`}><strong>{event.event_type.replaceAll("_", " ")}</strong><time>{new Date(event.occurred_at || event.client_timestamp).toLocaleString()}</time>{event.details && <p>{event.details}</p>}</li>)}</ol> : <p className="muted">No proctoring events were recorded.</p>}
                {proctoringReport.review_required && <div className="proctoring-human-review"><p>One or more signals need human review. These signals do not automatically determine cheating.</p><label>Private reviewer notes<textarea rows="3" value={reviewNotes} onChange={event => setReviewNotes(event.target.value)}/></label><div className="row-actions"><button className="secondary-button" disabled={reviewBusy} onClick={() => saveProctorReview("reviewed_no_issue")}>No issue</button><button className="secondary-button" disabled={reviewBusy} onClick={() => saveProctorReview("needs_follow_up")}>Follow up</button><button className="primary-button" disabled={reviewBusy} onClick={() => saveProctorReview("confirmed_issue")}>Confirm issue</button></div></div>}
              </>}
            </section>}
          </div>}
          {selectedResult && canContinueRound2 && <div className="results-drawer-footer"><button className="primary-button" onClick={() => onNavigate(`recruiter-app-${selectedSummary.application_id}`)}>Continue to Round 2</button></div>}
        </aside>
      </div>}
    </section>
  );
}
