import { useEffect, useMemo, useState } from "react";
import { API_URL, api } from "../../lib/api";
import { EmptyState } from "../../components/Layout";

const STATUS_LABELS = { draft: "Draft", published: "Published", paused: "Paused", closed: "Closed", submitted: "Submitted", applied: "Submitted", under_review: "Under review", shortlisted: "Shortlisted for assessment", round_1_cleared: "Assessment cleared", round_1_not_cleared: "Assessment not cleared", interview: "Interview scheduled", interview_scheduled: "Interview scheduled", accepted: "Accepted", selected: "Selected", rejected: "Declined", withdrawn: "Withdrawn" };
const jobFilters = [["all", "All jobs"], ["draft", "Draft"], ["published", "Published / active"], ["paused", "Paused"], ["closed", "Closed"]];
const applicantFilters = [["all", "All applicants"], ["submitted", "Submitted"], ["accepted", "Accepted"], ["shortlisted", "Shortlisted"], ["interview_scheduled", "Interview scheduled"], ["rejected", "Declined / rejected"], ["withdrawn", "Withdrawn"]];
const statusLabel = value => STATUS_LABELS[value] || String(value || "Unknown").replaceAll("_", " ");
const date = value => value ? new Date(value).toLocaleDateString() : "—";
const dateTime = value => value ? new Date(value).toLocaleString() : "—";
const parseList = value => value.split(/[,\n]/).map(part => part.trim()).filter(Boolean);
const listText = value => Array.isArray(value) ? value.join(", ") : "";

const emptyJob = { title: "", description: "", category: "", required_skills: [], preferred_skills: [], location: "", job_type: "full-time", work_mode: "", experience_range: "", education_requirements: [], requirements: [], additional_requirements: [], salary_range: "", number_of_openings: 1, application_deadline: "" };

export function JobForm({ job, onSubmit, busy, error, submitText }) {
  const [form, setForm] = useState({ ...emptyJob, ...(job || {}) });
  const [required, setRequired] = useState(listText(job?.required_skills)); const [preferred, setPreferred] = useState(listText(job?.preferred_skills)); const [education, setEducation] = useState(listText(job?.education_requirements)); const [requirements, setRequirements] = useState(listText(job?.requirements)); const [additional, setAdditional] = useState(listText(job?.additional_requirements));
  useEffect(() => { if (job) { setForm({ ...emptyJob, ...job, application_deadline: job.application_deadline ? new Date(job.application_deadline).toISOString().slice(0, 16) : "" }); setRequired(listText(job.required_skills)); setPreferred(listText(job.preferred_skills)); setEducation(listText(job.education_requirements)); setRequirements(listText(job.requirements)); setAdditional(listText(job.additional_requirements)); } }, [job]);
  function update(key, value) { setForm(current => ({ ...current, [key]: value })); }
  function submit(event) { event.preventDefault(); onSubmit({ ...form, screening_questions: job?.screening_questions || [], required_skills: parseList(required), preferred_skills: parseList(preferred), education_requirements: parseList(education), requirements: parseList(requirements), additional_requirements: parseList(additional), application_deadline: form.application_deadline ? new Date(form.application_deadline).toISOString() : null, work_mode: form.work_mode || null, salary_range: form.salary_range || null, experience_range: form.experience_range || null }); }
  return <form className="profile-form recruiter-job-form" onSubmit={submit}>
    <div className="form-grid"><label>Job title *<input required minLength="2" maxLength="160" value={form.title} onChange={e => update("title", e.target.value)}/></label><label>Job category<input maxLength="100" value={form.category || ""} onChange={e => update("category", e.target.value)}/></label><label>Job location *<input required minLength="2" maxLength="160" value={form.location} onChange={e => update("location", e.target.value)}/></label><label>Employment type<select value={form.job_type} onChange={e => update("job_type", e.target.value)}><option value="full-time">Full-time</option><option value="part-time">Part-time</option><option value="internship">Internship</option><option value="contract">Contract</option></select></label><label>Work mode<select value={form.work_mode || ""} onChange={e => update("work_mode", e.target.value)}><option value="">Choose work mode</option><option value="remote">Remote</option><option value="hybrid">Hybrid</option><option value="on-site">On-site</option></select></label><label>Experience required<input maxLength="80" placeholder="e.g. 3+ years" value={form.experience_range || ""} onChange={e => update("experience_range", e.target.value)}/></label><label>Number of openings<input type="number" min="1" max="10000" required value={form.number_of_openings ?? 1} onChange={e => update("number_of_openings", Number(e.target.value))}/></label><label>Application deadline<input type="datetime-local" min={new Date(Date.now() + 60000).toISOString().slice(0, 16)} value={form.application_deadline || ""} onChange={e => update("application_deadline", e.target.value)}/></label><label>Salary range (optional)<input maxLength="80" placeholder="e.g. $80,000–$100,000" value={form.salary_range || ""} onChange={e => update("salary_range", e.target.value)}/></label></div>
    <label>Job description *<textarea required minLength="20" maxLength="10000" rows="8" value={form.description} onChange={e => update("description", e.target.value)}/></label>
    <div className="form-grid"><label>Required skills <small>Separate with commas</small><textarea rows="3" value={required} onChange={e => setRequired(e.target.value)}/></label><label>Preferred skills <small>Separate with commas</small><textarea rows="3" value={preferred} onChange={e => setPreferred(e.target.value)}/></label><label>Education requirements <small>Separate with commas</small><textarea rows="3" value={education} onChange={e => setEducation(e.target.value)}/></label><label>Additional requirements <small>Separate with commas</small><textarea rows="3" value={additional} onChange={e => setAdditional(e.target.value)}/></label></div>
    <label>Responsibilities / requirements <small>Separate with commas</small><textarea rows="4" value={requirements} onChange={e => setRequirements(e.target.value)}/></label>
    {error && <div className="error-box" role="alert">{error}</div>}<button className="primary-button" disabled={busy}>{busy ? "Saving…" : submitText}</button>
  </form>;
}

export function PostJob({ onNavigate }) {
  const [company, setCompany] = useState(null); const [error, setError] = useState(""); const [assessmentMessage, setAssessmentMessage] = useState(""); const [busy, setBusy] = useState(false); const [created, setCreated] = useState(null);
  useEffect(() => { api("/api/companies/me").then(setCompany).catch(err => setError(err.message)); }, []);
  async function submit(payload) {
    setBusy(true); setError("");
    let jobWasCreated = false;
    try {
      const job = await api("/api/recruiter/jobs", { method: "POST", body: JSON.stringify(payload) });
      jobWasCreated = true;
      setCreated(job); setAssessmentMessage("Generating a first-round assessment draft with AI…");
      const generated = await api("/api/assessment/questions/generate", { method: "POST", body: JSON.stringify({ job_id: job.id, count: 10 }) });
      await api("/api/assessment/templates", { method: "POST", body: JSON.stringify({ job_id: job.id, title: `${job.title} First Round Assessment`, question_count: generated.questions.length, duration_minutes: 30, marks_per_question: 1, passing_marks: 6, technology: (job.required_skills || [])[0] || job.category || "", topic: job.category || "", randomize: true, question_data: generated.questions }) });
      setAssessmentMessage("AI generated a draft assessment. Review and approve the questions before assigning candidates.");
    } catch (err) {
      if (jobWasCreated) setAssessmentMessage(`The job was saved, but AI question generation failed: ${err.message}. You can generate questions from Assessments.`);
      else setError(err.message);
    } finally { setBusy(false); }
  }
  return <section className="dashboard-page recruiter-form-page"><span className="eyebrow">Recruiter workspace</span><h1>Post a <em>job.</em></h1><p className="muted page-intro">New postings start as drafts. Review the details and publish when ready.</p>{company?.company_name && <p className="linked-company">Posting for <strong>{company.company_name}</strong></p>}{created ? <div className="success-box" role="status">Draft saved successfully. {assessmentMessage && <p>{assessmentMessage}</p>}<button className="primary-button" onClick={() => onNavigate("assessments")}>Review assessment questions →</button> <button className="text-button" onClick={() => onNavigate("jobs")}>Manage this job →</button></div> : <JobForm onSubmit={submit} busy={busy} error={error} submitText="Save draft →"/>}</section>;
}

export function RecruiterJobs({ onNavigate }) {
  const [jobs, setJobs] = useState(null); const [error, setError] = useState(""); const [filter, setFilter] = useState("all"); const [query, setQuery] = useState(""); const [busy, setBusy] = useState("");
  async function load() { try { setJobs(await api("/api/recruiter/jobs")); setError(""); } catch (err) { setError(err.message); setJobs([]); } }
  useEffect(() => { load(); }, []);
  const visible = useMemo(() => (jobs || []).filter(job => (filter === "all" || (filter === "published" ? job.status === "published" : job.status === filter)) && `${job.title} ${job.company_name || ""}`.toLowerCase().includes(query.toLowerCase())), [jobs, filter, query]);
  async function changeStatus(job, status) { if (status === "closed" && !window.confirm(`Close “${job.title}”? Candidates will no longer be able to apply.`)) return; setBusy(job.id); setError(""); try { await api(`/api/recruiter/jobs/${job.id}/status`, { method: "PATCH", body: JSON.stringify({ status }) }); await load(); } catch (err) { setError(err.message); } finally { setBusy(""); } }
  async function remove(job) { if (!window.confirm(`Delete draft “${job.title}”? This cannot be undone.`)) return; setBusy(job.id); try { await api(`/api/recruiter/jobs/${job.id}`, { method: "DELETE" }); await load(); } catch (err) { setError(err.message); } finally { setBusy(""); } }
  return <section className="dashboard-page recruiter-form-page"><span className="eyebrow">Recruiter workspace</span><h1>Manage your <em>jobs.</em></h1><div className="management-toolbar"><label>Search jobs<input value={query} onChange={e => setQuery(e.target.value)} placeholder="Title or company"/></label><label>Status<select value={filter} onChange={e => setFilter(e.target.value)}>{jobFilters.map(([key, text]) => <option key={key} value={key}>{text}</option>)}</select></label><button className="primary-button" onClick={() => onNavigate("post-job")}>Post a job →</button></div>{error && <div className="error-box" role="alert">{error}</div>}
    {jobs === null ? <p className="loading">Loading your job postings…</p> : visible.length ? <div className="management-list">{visible.map(job => <article className="management-card" key={job.id}><div className="management-card-top"><div><span className="eyebrow">{job.company_name || "Your company"}</span><h2>{job.title}</h2><p className="muted">{[job.location, job.job_type, date(job.created_at)].filter(Boolean).join(" · ")}</p><p className="muted">{job.applicant_count || 0} applicants · Deadline {date(job.application_deadline)}</p></div><span className={`status-badge status-${job.status}`}>{statusLabel(job.status)}</span></div><div className="row-actions">

      {/* <button className="secondary-button" onClick={() => onNavigate(`recruiter-job-${job.id}`)}>View / edit</button> */}
      <button
  className="secondary-button"
  onClick={() => {
    const jobId = job.id || job._id;

    if (!jobId) {
      console.error("Job ID is missing:", job);
      return;
    }

    onNavigate(`recruiter-job-${jobId}`);
  }}
>
  View / edit
</button>

      {job.status === "draft" && <><button className="text-button danger-text" disabled={busy === job.id} onClick={() => remove(job)}>Delete draft</button><button className="text-button" disabled={busy === job.id} onClick={() => changeStatus(job, "published")}>Publish job</button></>}{job.status === "paused" && <button className="text-button" disabled={busy === job.id} onClick={() => changeStatus(job, "published")}>Publish</button>}{job.status === "published" && <button className="text-button" disabled={busy === job.id} onClick={() => changeStatus(job, "paused")}>Pause</button>}{["published", "paused"].includes(job.status) && <button className="text-button danger-text" disabled={busy === job.id} onClick={() => changeStatus(job, "closed")}>Close</button>}</div></article>)}</div> : <EmptyState title={jobs.length ? "No matching jobs" : "No jobs posted yet"} text={jobs.length ? "Try another status or search." : "Create your first job posting. It will be saved as a draft."} action="Post a job" onAction={() => onNavigate("post-job")}/>}
  </section>;
}

export function ManageJobPage({ jobId, onNavigate }) {
  const [job, setJob] = useState(null); const [error, setError] = useState(""); const [busy, setBusy] = useState(false); const [message, setMessage] = useState("");
  useEffect(() => { api(`/api/recruiter/jobs/${jobId}`).then(setJob).catch(err => setError(err.message)); }, [jobId]);
  async function save(payload) { setBusy(true); setError(""); try { setJob(await api(`/api/recruiter/jobs/${jobId}`, { method: "PUT", body: JSON.stringify(payload) })); setMessage("Job updated successfully."); } catch (err) { setError(err.message); } finally { setBusy(false); } }
  if (error && !job) return <section className="dashboard-page"><div className="error-box">{error}</div><button className="secondary-button" onClick={() => onNavigate("jobs")}>Back to jobs</button></section>;
  return <section className="dashboard-page recruiter-form-page">
    {/* <button className="back-link" onClick={() => onNavigate("jobs")}>← Back to manage jobs</button> */}
    <span className="eyebrow">{job?.company_name || "Job posting"} · {statusLabel(job?.status)}</span><h1>Edit your <em>job.</em></h1>{message && <div className="success-box" role="status">{message}</div>}{job ? <JobForm key={job.updated_at || job.id} job={job} onSubmit={save} busy={busy} error={error} submitText="Save changes →"/> : <p className="loading">Loading job details…</p>}</section>;
}

export function Applicants({ onNavigate }) {
  const [items, setItems] = useState(null); const [error, setError] = useState(""); const [filter, setFilter] = useState("all"); const [query, setQuery] = useState(""); const [busyId, setBusyId] = useState("");
  async function load() { try { setItems(await api("/api/recruiter/applicants")); setError(""); } catch (err) { setError(err.message); setItems([]); } }
  useEffect(() => { load(); }, []);
  const visible = useMemo(() => (items || []).filter(item => (filter === "all" || (filter === "submitted" ? ["submitted", "applied", "under_review"].includes(item.status) : filter === "accepted" ? ["accepted", "selected"].includes(item.status) : filter === "interview_scheduled" ? ["interview", "interview_scheduled"].includes(item.status) : item.status === filter)) && `${item.candidate?.full_name || ""} ${item.candidate?.email || ""} ${item.job_title || ""}`.toLowerCase().includes(query.toLowerCase())), [items, filter, query]);
  async function setStatus(item, status) { if (["accepted", "rejected"].includes(status) && !window.confirm(`${status === "accepted" ? "Accept" : "Decline"} ${item.candidate?.full_name || "this applicant"} for ${item.job_title}?`)) return; setBusyId(item.id); setError(""); try { const result = await api(`/api/recruiter/applicants/${item.id}/status`, { method: "PATCH", body: JSON.stringify({ status }) }); setItems(current => current.map(value => value.id === item.id ? { ...value, status: result.status, email_delivery: result.email_delivery || value.email_delivery } : value)); } catch (err) { setError(err.message); } finally { setBusyId(""); } }
  const optionsFor = status => ({ submitted: [["accepted", "Accept application"], ["rejected", "Decline application"]], applied: [["accepted", "Accept application"], ["rejected", "Decline application"]], under_review: [["accepted", "Accept application"], ["rejected", "Decline application"]], accepted: [["shortlisted", "Shortlist for assessment"]], selected: [["shortlisted", "Shortlist for assessment"]] }[status] || []);
  async function resumeActionFor(item, preview) { setBusyId(item.id); setError(""); try { await openResume(item.id, preview); } catch (err) { setError(err.message); } finally { setBusyId(""); } }
  return <section className="dashboard-page recruiter-form-page"><span className="eyebrow">Talent pipeline</span><h1>Your <em>applicants.</em></h1><div className="management-toolbar"><label>Search name, email, or job<input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search applicants"/></label><label>Status<select value={filter} onChange={e => setFilter(e.target.value)}>{applicantFilters.map(([key, text]) => <option key={key} value={key}>{text}</option>)}</select></label></div>{error && <div className="error-box" role="alert">{error}</div>}{items === null ? <p className="loading">Loading applicants…</p> : visible.length ? <div className="management-list applicant-card-list">{visible.map(item => { const options = optionsFor(item.status); return <article className="management-card applicant-card" key={item.id}><div className="management-card-top"><div><span className="eyebrow">{item.job_title || "Job application"}</span><h2>{item.candidate?.full_name || "Candidate"}</h2><p>{item.candidate?.email || "Email unavailable"}</p><p className="muted">Applied {date(item.created_at)} · Resume: {item.resume?.available ? item.resume.name : "Unavailable"}</p></div><div className="applicant-badges"><span className={`status-badge status-${item.status}`}>{statusLabel(item.status)}</span>{item.email_delivery?.status && <span className={`status-badge ${item.email_delivery.status === "sent" ? "status-active" : "status-disabled"}`}>Email {item.email_delivery.status === "sent" ? "delivered" : "failed"}</span>}{item.resume?.available && item.analysis?.percentage != null && <strong className="match-score-badge">{item.analysis.percentage}% match</strong>}</div></div><div className="applicant-card-controls"><label>Application status<select value={item.status} disabled={busyId === item.id || !options.length} onChange={event => { const next = event.target.value; if (next) setStatus(item, next); }}><option value={item.status}>{statusLabel(item.status)}</option>{options.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label><div className="applicant-card-actions"><button className="secondary-button" disabled={!item.resume?.available || busyId === item.id} onClick={() => resumeActionFor(item, true)}>Preview resume</button>
  

  
  <button className="primary-button" onClick={() => onNavigate(`recruiter-app-${item.id}`)}>View profile →</button></div></div></article>; })}</div> : <EmptyState title={items.length ? "No matching applicants" : "No applicants yet"} text={items.length ? "Adjust your search or status filter." : "Applications for your jobs will appear here."}/>}
  </section>;
}

async function openResume(applicationId, preview) {
  const previewWindow = preview ? window.open("about:blank", "_blank") : null;
  if (preview && !previewWindow) throw new Error("Allow pop-ups to preview the resume.");
  const token = localStorage.getItem("skillsphere_token") || sessionStorage.getItem("skillsphere_token");
  try {
    const response = await fetch(`${API_URL}/api/recruiter/applicants/${applicationId}/resume?preview=${preview}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!response.ok) { const body = await response.json().catch(() => ({})); throw new Error(body.detail || "Could not retrieve resume"); }
    const url = URL.createObjectURL(await response.blob());
    if (preview) previewWindow.location.href = url;
    else { const a = document.createElement("a"); a.href = url; a.download = "candidate-resume.pdf"; a.click(); }
    window.setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (error) {
    previewWindow?.close();
    throw error;
  }
}

const profileText = value => typeof value === "string" ? value.trim() : "";
const profileList = value => Array.isArray(value) ? value : value ? [value] : [];
const skillLabel = value => typeof value === "string" ? value.trim() : profileText(value?.name || value?.skill || value?.technology || value?.title);
const uniqueProfileEntries = entries => { const seen = new Set(); return entries.filter(value => { const key = String(value || "").normalize("NFKC").replace(/\s+/g, " ").trim().toLocaleLowerCase(); if (!key || seen.has(key)) return false; seen.add(key); return true; }); };
function educationDetails(value) {
  if (typeof value === "string") return value.trim();
  if (!value || typeof value !== "object") return "";
  const credential = [value.degree || value.qualification || value.level, value.field_of_study || value.field || value.major].filter(Boolean).join(" · ");
  const institution = value.institution || value.college || value.school || value.university;
  const years = [value.start_year || value.start_date, value.end_year || value.end_date || (value.currently_studying ? "Present" : "")].filter(Boolean).join(" – ");
  return [institution, credential, years].map(profileText).filter(Boolean).join(" | ");
}
function experienceDetails(value) {
  if (typeof value === "string") return value.trim();
  if (!value || typeof value !== "object") return "";
  const role = value.job_title || value.title || value.role || value.position;
  const company = value.company || value.company_name || value.employer;
  const dates = [value.start_date || value.start_year, value.end_date || value.end_year || (value.currently_working ? "Present" : "")].filter(Boolean).join(" – ");
  return [role, company, dates, value.description].map(profileText).filter(Boolean).join(" · ");
}
const certificationDetails = value => typeof value === "string" ? value.trim() : [value?.name || value?.title || value?.certificate, value?.issuer || value?.provider || value?.institution, value?.issue_date || value?.year].filter(Boolean).join(" · ");
const projectDetails = value => typeof value === "string" ? value.trim() : [value?.name || value?.title || value?.project_name, value?.role, Array.isArray(value?.technologies || value?.tech_stack) ? (value.technologies || value.tech_stack).join(", ") : value?.technologies || value?.tech_stack, value?.description, Array.isArray(value?.responsibilities) ? value.responsibilities.join("; ") : value?.responsibilities].filter(Boolean).join(" · ");

function CandidateInformationCard({ candidate = {} }) {
  const technicalSource = candidate.technical_skills?.length ? candidate.technical_skills : candidate.skills;
  const technicalSkills = uniqueProfileEntries(profileList(technicalSource).map(skillLabel).filter(Boolean));
  const technicalKeys = new Set(technicalSkills.map(value => value.normalize("NFKC").replace(/\s+/g, " ").trim().toLocaleLowerCase()));
  const softSkills = uniqueProfileEntries(profileList(candidate.soft_skills).map(skillLabel).filter(Boolean)).filter(value => !technicalKeys.has(value.normalize("NFKC").replace(/\s+/g, " ").trim().toLocaleLowerCase()));
  const certifications = uniqueProfileEntries(profileList(candidate.certifications).map(certificationDetails).filter(Boolean));
  const certificationKeys = new Set(certifications.map(value => value.normalize("NFKC").replace(/\s+/g, " ").trim().toLocaleLowerCase()));
  const education = uniqueProfileEntries(profileList(candidate.education).map(educationDetails).filter(Boolean)).filter(value => !certificationKeys.has(value.normalize("NFKC").replace(/\s+/g, " ").trim().toLocaleLowerCase()) && !/^certifications?\b/i.test(value));
  const sections = [
    ["Technical skills", technicalSkills, skillLabel],
    ["Soft skills", softSkills, skillLabel],
    ["Education", education, educationDetails],
    ["Certifications", certifications, certificationDetails],
    ["Experience", candidate.experience, experienceDetails],
    ["Internships", candidate.internships, experienceDetails],
    ["Projects", candidate.projects, projectDetails],
  ];
  return <section className="dashboard-panel applicant-info-card"><span className="eyebrow">Candidate profile</span><h2>Candidate details</h2>
    <div className="applicant-info-grid candidate-profile-sections">{sections.map(([title, values, format]) => { const entries = uniqueProfileEntries(profileList(values).map(format).filter(Boolean)); return <section key={title}><h3>{title}</h3>{entries.length ? <ul>{entries.map((entry, index) => <li key={`${title}-${index}`}>{entry}</li>)}</ul> : <p>Not provided</p>}</section>; })}</div>
  </section>;
}

function ResumeInformationCard({ item, resumeBusy, onResumeAction }) {
  return <section className="dashboard-panel resume-information-card"><div className="resume-information-heading"><div><span className="eyebrow">Candidate document</span><h2>Resume</h2><p className="muted">{item.resume?.name || "Submitted resume"}</p></div><div className="row-actions"><button className="secondary-button" disabled={!item.resume?.available || resumeBusy} onClick={() => onResumeAction(true)}>Preview PDF</button><button className="secondary-button" disabled={!item.resume?.available || resumeBusy} onClick={() => onResumeAction(false)}>Download PDF</button></div></div>{!item.resume?.available && <p className="muted">The resume attached to this application is unavailable. No other candidate resume is substituted.</p>}
  </section>;
}

export function ApplicantDetails({ applicationId, onNavigate }) {
  const [item, setItem] = useState(null); const [error, setError] = useState(""); const [message, setMessage] = useState(""); const [busy, setBusy] = useState(false); const [resumeBusy, setResumeBusy] = useState(false); const [showInterviewForm, setShowInterviewForm] = useState(false); const [showAssignSelect, setShowAssignSelect] = useState(false); const [selectedTemplate, setSelectedTemplate] = useState(""); const [interview, setInterview] = useState({ scheduled_at: "", interview_type: "online", meeting_link: "", location: "", instructions: "" });
  async function load() { try { const value = await api(`/api/recruiter/applicants/${applicationId}`); setItem(value); if (value.interview) { const scheduled = new Date(value.interview.scheduled_at); const localTime = new Date(scheduled.getTime() - scheduled.getTimezoneOffset() * 60000).toISOString().slice(0, 16); setInterview({ scheduled_at: localTime, interview_type: value.interview.interview_type || "online", meeting_link: value.interview.meeting_link || "", location: value.interview.location || "", instructions: value.interview.instructions || "" }); } setError(""); } catch (err) { setError(err.message); } }
  useEffect(() => { load(); }, [applicationId]);
  async function updateStatus(status) { const action = status === "rejected" ? "Decline" : status === "accepted" ? "Accept" : status === "selected" ? "Select" : "Shortlist"; if (!window.confirm(`${action} ${candidateName}? The candidate will be notified by email.`)) return; setBusy(true); setError(""); try { const result = await api(`/api/recruiter/applicants/${item.id}/status`, { method: "PATCH", body: JSON.stringify({ status }) }); setMessage(`Application ${statusLabel(result.status).toLowerCase()}.`); await load(); } catch (err) { setError(err.message); } finally { setBusy(false); } }
  async function createAssessment() {
    onNavigate("create-assessment");
  }
  async function assignAssessment() { if (!selectedTemplate) { setError("Select a published assessment first."); return; } setBusy(true); setError(""); try { const result = await api(`/api/assessment/templates/${selectedTemplate}/assign`, { method: "POST", body: JSON.stringify({ application_ids: [applicationId] }) }); if (!result.assigned_application_ids?.includes(applicationId)) throw new Error("This candidate could not be assigned. Confirm they are shortlisted and the assessment is published."); setMessage("Assessment assigned. The candidate has been notified."); setShowAssignSelect(false); await load(); } catch (err) { setError(err.message); } finally { setBusy(false); } }
  async function schedule(event) { event.preventDefault(); if (!window.confirm("Schedule this interview and notify the candidate?")) return; setBusy(true); setError(""); try { const payload = { ...interview, scheduled_at: new Date(interview.scheduled_at).toISOString(), meeting_link: interview.meeting_link || null, location: interview.location || null }; await api(`/api/recruiter/applicants/${applicationId}/interview`, { method: "POST", body: JSON.stringify(payload) }); setMessage("Interview scheduled and candidate notified."); setShowInterviewForm(false); await load(); } catch (err) { setError(err.message); } finally { setBusy(false); } }
  async function resumeAction(preview) { setResumeBusy(true); setError(""); try { await openResume(applicationId, preview); } catch (err) { setError(err.message); } finally { setResumeBusy(false); } }
  if (error && !item) return <section className="dashboard-page"><div className="error-box">{error}</div><button className="secondary-button" onClick={() => onNavigate("applicants")}>Back to applicants</button></section>;
  if (!item) return <section className="dashboard-page"><p className="loading">Loading application details…</p></section>;
  const candidate = item.candidate || {};
  const candidateName = candidate.full_name || "this applicant";
  const isNew = ["submitted", "applied", "under_review"].includes(item.status);
  const assessmentComplete = ["round_1_cleared", "round_1_not_cleared"].includes(item.status) || ["submitted", "time_expired"].includes(item.assessment?.attempt_status);
  const statusOf = event => String(event.new_status || event.status || "").trim().toLowerCase().replaceAll(" ", "_");
  const history = item.status_history || [];
  const submittedEvent = history.filter(event => ["submitted", "applied"].includes(statusOf(event))).sort((a, b) => new Date(a.at || 0) - new Date(b.at || 0))[0] || { status: "submitted", at: item.created_at, actor_name: "Candidate" };
  const timelineEvents = [{ ...submittedEvent, status: "submitted", actor_name: submittedEvent.actor_name || "Candidate" }, ...history.filter(event => !["submitted", "applied"].includes(statusOf(event)))].sort((a, b) => new Date(a.at || 0) - new Date(b.at || 0));
  const seenTimeline = new Set();
  const timeline = timelineEvents.filter(event => { const key = `${statusOf(event)}|${event.at || ""}`; if (seenTimeline.has(key)) return false; seenTimeline.add(key); return true; });
  return <section className="dashboard-page recruiter-form-page applicant-detail-page"><header className="applicant-profile-header"><div><span className="eyebrow">Recruiter workspace · Applicant profile</span><h1>{candidate.full_name || "Candidate"}</h1></div><button className="secondary-button" onClick={() => onNavigate("applicants")}>Back to applicants</button></header>{error && <div className="error-box" role="alert">{error}</div>}{message && <div className="success-box" role="status">{message}</div>}
    <div className="applicant-detail-stack">
      <section className="dashboard-panel applicant-overview-card"><div className="panel-heading"><div><span className="eyebrow">Candidate overview</span><h2>{item.job_title}</h2></div><span className={`status-badge status-${item.status}`}>{statusLabel(item.status)}</span></div><div className="application-summary-grid"><section><h3>Contact</h3><p>{candidate.email || "Email unavailable"}</p><p>{candidate.phone || "Phone unavailable"}</p></section><section><h3>Assessment</h3><p>{item.assessment ? `${item.assessment.title} · ${item.assessment.attempt_status.replaceAll("_", " ")}` : "Not assigned"}</p></section></div>
        {isNew && <div className="application-decision-actions"><span className="muted">Review this application</span><button className="primary-button" disabled={busy} onClick={() => updateStatus("accepted")}>{busy ? "Saving…" : "Accept"}</button><button className="secondary-button decline-button" disabled={busy} onClick={() => updateStatus("rejected")}>Decline</button></div>}
        {item.status === "rejected" && <p className="declined-note">Declined. The candidate profile, resume, application, and history remain stored.</p>}{item.status === "withdrawn" && <p className="muted">Withdrawn by the candidate.</p>}
      </section>
      <CandidateInformationCard candidate={candidate}/>
      <ResumeInformationCard item={item} resumeBusy={resumeBusy} onResumeAction={resumeAction}/>
      <section className="dashboard-panel application-timeline-card"><span className="eyebrow">Hiring process</span><h2>Application timeline</h2>{timeline.length ? <ol className="applicant-timeline">{timeline.map((event, index) => <li key={`${event.at || index}-${statusOf(event)}`}><span className="timeline-dot"/><div><strong>{statusLabel(event.new_status || event.status)}</strong><p>{dateTime(event.at)}{event.actor_name ? ` · ${event.actor_name}` : event.actor_role ? ` · ${event.actor_role}` : ""}</p></div></li>)}</ol> : <p className="muted">No timeline events recorded.</p>}</section>
      {(isNew || ["accepted", "selected", "shortlisted", "round_1_cleared", "round_1_not_cleared", "interview_scheduled"].includes(item.status)) && <section className="dashboard-panel recruiter-actions-card"><div className="recruiter-actions-heading"><div><span className="eyebrow">Recruiter actions</span><h2>Next step</h2></div>{item.interview && <span className="status-badge">{item.interview.status === "cancelled" ? "Interview cancelled" : "Interview scheduled"}</span>}</div><div className="recruiter-action-buttons">
        {item.status === "accepted" && <button className="primary-button" disabled={busy} onClick={() => updateStatus("shortlisted")}>Shortlist for Assessment</button>}
        {item.status === "shortlisted" && !item.assessment && <><button className="primary-button" onClick={createAssessment}>Create Assessment</button><button className="secondary-button" onClick={() => setShowAssignSelect(value => !value)}>Assign Assessment</button></>}
        {assessmentComplete && item.assessment?.id && <button className="secondary-button" onClick={() => onNavigate(`recruiter-assessment-result-${item.assessment.id}`)}>View Results</button>}
        {assessmentComplete && ["cleared", "not_cleared"].includes(item.assessment?.result) && item.status !== "selected" && <button className="primary-button" disabled={busy} onClick={() => updateStatus("selected")}>Continue Hiring · Select Candidate</button>}
        {!isNew && ["accepted", "selected", "shortlisted", "round_1_cleared", "round_1_not_cleared", "interview_scheduled"].includes(item.status) && <button className="secondary-button decline-button" disabled={busy} onClick={() => updateStatus("rejected")}>Decline</button>}
        {["accepted", "shortlisted", "round_1_cleared", "interview_scheduled"].includes(item.status) && <button className="secondary-button" onClick={() => setShowInterviewForm(value => !value)}>{showInterviewForm ? "Close interview form" : item.interview ? "Update interview" : "Schedule Interview"}</button>}
      </div>
      {item.status === "shortlisted" && showAssignSelect && <div className="assign-assessment-row">{item.available_assessments?.length ? <><label>Published assessment<select value={selectedTemplate} onChange={e => setSelectedTemplate(e.target.value)}><option value="">Select assessment</option>{item.available_assessments.map(template => <option key={template.id} value={template.id}>{template.title} · {template.question_count} questions</option>)}</select></label><button className="primary-button" disabled={busy || !selectedTemplate} onClick={assignAssessment}>{busy ? "Assigning…" : "Assign to candidate"}</button></> : <div><strong>No published assessments for this job yet.</strong><p className="muted">Create and publish one before assigning a candidate.</p></div>}</div>}
      {item.interview && <div className="interview-saved"><p><strong>When:</strong> {dateTime(item.interview.scheduled_at)}</p><p><strong>Type:</strong> {item.interview.interview_type === "in_person" ? "In person" : "Online"}</p>{item.interview.meeting_link && <p><a href={item.interview.meeting_link} target="_blank" rel="noreferrer">Join meeting ↗</a></p>}{item.interview.location && <p><strong>Location:</strong> {item.interview.location}</p>}{item.interview.instructions && <p>{item.interview.instructions}</p>}</div>}
      {showInterviewForm && <form className="profile-form interview-form" onSubmit={schedule}><div className="form-grid"><label>Date and time<input type="datetime-local" required min={new Date(Date.now() + 60000).toISOString().slice(0, 16)} value={interview.scheduled_at} onChange={e => setInterview(current => ({ ...current, scheduled_at: e.target.value }))}/></label><label>Interview type<select value={interview.interview_type} onChange={e => setInterview(current => ({ ...current, interview_type: e.target.value }))}><option value="online">Online</option><option value="in_person">In person</option></select></label>{interview.interview_type === "online" ? <label>Meeting link<input required type="url" placeholder="https://" value={interview.meeting_link} onChange={e => setInterview(current => ({ ...current, meeting_link: e.target.value }))}/></label> : <label>Interview location<input required value={interview.location} onChange={e => setInterview(current => ({ ...current, location: e.target.value }))}/></label>}</div><label>Instructions<textarea rows="3" maxLength="3000" value={interview.instructions} onChange={e => setInterview(current => ({ ...current, instructions: e.target.value }))}/></label><button className="primary-button" disabled={busy}>{busy ? "Saving…" : item.interview ? "Update interview" : "Schedule interview"}</button></form>}
      </section>}
    </div>
  </section>;
}

export function RecruiterAnalysisDetails({ analysisId, onNavigate }) {
  const [analysis, setAnalysis] = useState(null); const [error, setError] = useState("");
  useEffect(() => { api(`/api/recruiter/analyses/${analysisId}`).then(setAnalysis).catch(err => setError(err.message)); }, [analysisId]);
  if (error) return <section className="dashboard-page"><div className="error-box">{error}</div><button className="secondary-button" onClick={() => onNavigate("applicants")}>Back to applicants</button></section>;
  if (!analysis) return <section className="dashboard-page"><p className="loading">Loading saved analysis…</p></section>;
  return <section className="dashboard-page recruiter-form-page"><button className="back-link" onClick={() => onNavigate("applicants")}>← Back to applicants</button><span className="eyebrow">Saved resume analysis</span><h1>{analysis.job_title || "Job match"}</h1><div className="analysis-score-line"><strong>{analysis.percentage == null ? "—" : `${analysis.percentage}%`}</strong><span>Saved {dateTime(analysis.created_at)} · This result is read from the existing analysis record.</span></div><p>{analysis.explanation}</p><div className="form-grid">{(analysis.components || []).map(component => <section className="dashboard-panel" key={component.key}><h2>{component.key.replaceAll("_", " ")} · {component.weight}% weight</h2><p>Recorded score: {component.score}%</p><p>Matched: {component.matched?.join(", ") || "None recorded"}</p><p>Missing: {component.missing?.join(", ") || "None recorded"}</p>{component.status && <p>Status: {statusLabel(component.status)}</p>}</section>)}</div><div className="dashboard-panel"><h2>Experience comparison</h2><p>Requirement: {analysis.experience_comparison?.requirement || "Not specified"}</p><p>Resume evidence: {analysis.experience_comparison?.candidate_years_found == null ? "No explicit years recorded" : `${analysis.experience_comparison.candidate_years_found} years mentioned`}</p><p>Status: {statusLabel(analysis.experience_comparison?.status)}</p></div><div className="dashboard-panel"><h2>Education comparison</h2><p>Requirements: {analysis.education_comparison?.requirements?.join(", ") || "Not specified"}</p><p>Resume evidence: {analysis.education_comparison?.evidence?.join(", ") || "No evidence recorded"}</p><p>Status: {statusLabel(analysis.education_comparison?.status)}</p></div>{analysis.improvement_suggestions?.length > 0 && <div className="dashboard-panel"><h2>Saved recommendations</h2><ul>{analysis.improvement_suggestions.map((value, index) => <li key={index}>{value}</li>)}</ul></div>}<p className="muted">{analysis.disclaimer}</p></section>;
}
