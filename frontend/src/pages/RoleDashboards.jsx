import { useEffect, useMemo, useState } from "react";
import { api } from "../lib/api";
import { uploadWithProgress } from "../lib/upload";
import { EmptyState, StatCard } from "../components/Layout";
import { CandidateAssistant } from "./candidate/CandidateAssistant";

function Header({ eyebrow, title, subtitle, action, onAction }) { return <div className="role-dashboard-header"><div><span className="eyebrow">{eyebrow}</span><h1>{title}</h1><p className="muted dashboard-subtitle">{subtitle}</p></div>{action && <button className="primary-button" onClick={onAction}>{action}</button>}</div>; }
function Panel({ eyebrow, title, children, className = "" }) { return <section className={`dashboard-panel ${className}`}><div className="panel-heading"><div><span className="eyebrow">{eyebrow}</span><h2>{title}</h2></div></div>{children}</section>; }
function Badge({ value }) { return <span className={`status-badge status-${value}`}>{String(value || "unknown").replaceAll("_", " ")}</span>; }
function Progress({ label, value }) { return <div className="progress-block"><div className="progress-label"><span>{label}</span><strong>{value}%</strong></div><div className="progress-track"><span style={{ width: `${value}%` }} /></div></div>; }
function Loading() { return <div className="loading-skeleton"><span/><span/><span/></div>; }

export function CandidateDashboard({ user, onNavigate }) {
  const [applications, setApplications] = useState(null); const [profile, setProfile] = useState(null); const [error, setError] = useState(""); const [applicationsError, setApplicationsError] = useState(""); const [resumes, setResumes] = useState(null); const [analyses, setAnalyses] = useState(null); const [analysisError, setAnalysisError] = useState(""); const [resumeFile, setResumeFile] = useState(null); const [resumeError, setResumeError] = useState(""); const [resumeMessage, setResumeMessage] = useState(""); const [resumeBusy, setResumeBusy] = useState(false); const [resumeProgress, setResumeProgress] = useState(0);
  useEffect(() => {
    api("/api/candidates/me").then(setProfile).catch(e => setError(e.message));
    api("/api/applications").then(setApplications).catch(e => setApplicationsError(e.message));
    api("/api/resumes/me").then(setResumes).catch(e => setResumeError(e.message));
    api("/api/resume-analysis/me?limit=5").then(setAnalyses).catch(e => setAnalysisError(e.message));
  }, []);
  useEffect(() => {
    if (!resumes?.some(item => ["uploaded", "processing"].includes(item.status))) return undefined;
    const timer = window.setInterval(async () => {
      const updates = await Promise.all(resumes.filter(item => ["uploaded", "processing"].includes(item.status)).map(item => api(`/api/resumes/${item.id}/status`).catch(() => null)));
      setResumes(current => current?.map(item => { const updated = updates.find(value => value?.id === item.id); return updated ? { ...item, ...updated } : item; }));
    }, 2200);
    return () => window.clearInterval(timer);
  }, [resumes]);
  const counts = useMemo(() => { const list = applications || []; return { total: list.length, review: list.filter(x => x.status === "under_review").length, shortlisted: list.filter(x => x.status === "shortlisted").length, interviews: list.filter(x => x.status === "interview").length }; }, [applications]);
  const completion = profile?.completion?.percentage ?? null;
  const incomplete = Object.entries(profile?.completion?.sections || {}).filter(([, complete]) => !complete).map(([name]) => name);
  const givenName = user?.full_name?.trim().split(/\s+/)[0] || "there";
  async function uploadResume(event) {
    event.preventDefault();
    const form = event.currentTarget;
    if (!resumeFile) return;
    const body = new FormData(); body.append("file", resumeFile); setResumeBusy(true); setResumeError(""); setResumeMessage(""); setResumeProgress(0);
    try { const result = await uploadWithProgress("/api/resumes/upload", body, setResumeProgress); setResumeFile(null); form.reset(); setResumes(await api("/api/resumes/me")); setResumeMessage(`Resume uploaded. Processing status: ${result.status || "processing"}.`); }
    catch (e) { setResumeError(e.message); }
    finally { setResumeBusy(false); }
  }
  return <section className="role-dashboard"><Header eyebrow="Candidate workspace" title={<>Welcome back, <em>{givenName}.</em></>} subtitle="Your profile and career activity at a glance." action="Edit profile →" onAction={() => onNavigate("profile")}/>{error && <div className="error-box">{error}</div>}
    <div className="stats-grid role-stats"><StatCard label="Applications" value={applications ? counts.total : "—"} hint="Submitted applications"/><StatCard label="Under review" value={applications ? counts.review : "—"} hint="Current status" accent="purple"/><StatCard label="Shortlisted" value={applications ? counts.shortlisted : "—"} hint="Current status" accent="green"/><StatCard label="Interviews" value={applications ? counts.interviews : "—"} hint="Scheduled or active" accent="brown"/><StatCard label="Profile completion" value={completion === null ? "—" : `${completion}%`} hint="Based on saved sections" accent="cream"/><StatCard label="Resume analyses" value={analyses ? analyses.total : "—"} hint="Completed comparisons" accent="purple"/><StatCard label="Latest match" value={analyses?.items?.[0]?.percentage == null ? "—" : `${analyses.items[0].percentage}%`} hint="Most recent analysis" accent="green"/></div>
    <div className="dashboard-two-column"><Panel eyebrow="Your activity" title="Recent applications" className="wide-panel">{applicationsError ? <div className="error-box">Couldn’t load applications: {applicationsError}</div> : applications ? applications.length ? <div className="data-list">{applications.slice(0, 5).map(item => <div className="data-row" key={item.id}><div className="row-avatar">{item.job_id?.slice(-2) || "•"}</div><div className="row-main"><strong>{item.job_title || "Job application"}</strong><small>{item.created_at ? new Date(item.created_at).toLocaleDateString() : "Date unavailable"}</small></div><Badge value={item.status}/></div>)}</div> : <EmptyState title="No applications yet" text="Your application activity will appear here."/> : <Loading/>}</Panel>
      <Panel eyebrow="Profile strength" title="Complete your profile">{completion === null ? <Loading/> : <><Progress label="Saved profile sections" value={completion}/><p className="muted panel-copy">{incomplete.length ? `Still to add: ${incomplete.join(", ")}.` : "All profile sections are complete."}</p><button className="secondary-button" onClick={() => onNavigate("profile")}>Manage profile →</button></>}</Panel></div>
    <div className="dashboard-two-column"><Panel eyebrow="Quick actions" title="Keep moving"><div className="quick-actions"><button onClick={() => onNavigate("profile")}><span>＋</span><strong>Update your profile</strong><small>Add skills, education, and projects</small></button><button onClick={() => onNavigate("jobs")}><span>⌕</span><strong>Analyze a job</strong><small>Compare a completed resume against a role</small></button></div></Panel><Panel eyebrow="Resume" title="Resume status">{resumeError && <div className="error-box" role="alert">{resumeError}</div>}{resumeMessage && <div className="success-box" role="status">{resumeMessage}</div>}{resumes === null ? !resumeError && <Loading/> : resumes.length ? <div className="data-list"><div className="data-row"><div className="resume-icon">PDF</div><div className="row-main"><strong>{resumes[0].original_name}</strong><small>{(resumes[0].size / 1024 / 1024).toFixed(2)} MB · {new Date(resumes[0].upload_date || resumes[0].created_at).toLocaleDateString()}</small></div><Badge value={resumes[0].status}/></div></div> : !resumeError && <EmptyState title="No resume uploaded" text="Upload a PDF to see its processing status here."/>}<form className="dashboard-resume-upload" onSubmit={uploadResume}><label>Upload a PDF (max 5 MB)<input type="file" accept=".pdf,application/pdf" onChange={event => { const chosen = event.target.files?.[0]; setResumeError(""); setResumeMessage(""); if (chosen && (!/\.pdf$/i.test(chosen.name) || chosen.size > 5 * 1024 * 1024)) { setResumeFile(null); setResumeError("Choose a PDF file up to 5 MB."); event.target.value = ""; } else setResumeFile(chosen || null); }}/></label>{resumeFile && <small className="muted">{resumeFile.name} · {(resumeFile.size / 1024 / 1024).toFixed(2)} MB</small>}{resumeBusy && <Progress label={`Uploading (${resumeProgress}%)`} value={resumeProgress}/>}<button className="secondary-button" disabled={resumeBusy || !resumeFile}>{resumeBusy ? "Uploading…" : "Upload resume"}</button></form><button className="text-button" onClick={() => onNavigate("resume")}>Manage resumes →</button></Panel></div>
    <Panel eyebrow="Resume-to-job matching" title="Recent analysis results">{analysisError ? <div className="error-box">Couldn’t load analysis history: {analysisError}</div> : analyses === null ? <Loading/> : analyses.items.length ? <div className="data-list">{analyses.items.slice(0, 3).map(item => <div className="data-row" key={item.id}><div className="row-main"><strong>{item.job_snapshot?.title || "Job analysis"}</strong><small>{item.job_snapshot?.company_name || item.resume_name || "Saved comparison"} · {new Date(item.created_at).toLocaleDateString()}</small></div><strong>{item.percentage == null ? "—" : `${item.percentage}%`}</strong><button className="text-button" onClick={() => onNavigate(`analysis-result-${item.id}`)}>View result →</button></div>)}</div> : <EmptyState title="No analyses yet" text="Open a published job and compare it with your processed resume." action="Find a job" onAction={() => onNavigate("jobs")}/>}<button className="text-button" onClick={() => onNavigate("analysis")}>View analysis history →</button></Panel>
    <CandidateAssistant/>
  </section>;
}

export function RecruiterDashboard({ user, onNavigate }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    api("/api/recruiter/dashboard").then(setData).catch(e => setError(e.message));
  }, []);

  const jobs = data?.recent_jobs || [];
  const recentApplications = data?.recent_applications || [];
  const dateLabel = value => value ? new Date(value).toLocaleDateString() : "Date unavailable";

  return (
    <section className="role-dashboard recruiter-dashboard">
      <Header
        eyebrow="Recruiter workspace"
        title={<>Welcome back, <em>{user?.full_name?.trim().split(/\s+/)[0] || "there"}.</em></>}
        subtitle="Your hiring activity, talent pipeline, and technical assessments at a glance."
     
      />
      {error && <div className="error-box" role="alert">{error}</div>}

      <div className="stats-grid role-stats recruiter-dashboard-stats">
        <StatCard label="Total Jobs" value={data?.total_jobs ?? "—"} hint="All your postings" />
        <StatCard label="Active Jobs" value={data?.active_jobs ?? "—"} hint="Open and published" accent="purple" />
        <StatCard label="Total Applications" value={data?.total_applications ?? "—"} hint="Across your jobs" accent="green" />
        <StatCard label="Shortlisted" value={data?.shortlisted_candidates ?? "—"} hint="Ready for assessment" accent="cream" />
      </div>

      <Panel eyebrow="Quick actions" title="What would you like to do?" className="recruiter-quick-actions-panel">
          <div className="quick-actions">
            <button onClick={() => onNavigate("post-job")}>
              <span>＋</span>
              <strong>Post a job</strong>
            </button>
            <button onClick={() => onNavigate("applicants")}>
              <span>◎</span>
              <strong>View Applicants</strong>
            </button>
            <button onClick={() => onNavigate("create-assessment")}>
              <span>📝</span>
              <strong>Create Assessment</strong>
            </button>
            <button onClick={() => onNavigate("question-bank")}>
              <span>✦</span>
              <strong>Question Bank</strong>
            </button>
          </div>
      </Panel>

      <div className="recruiter-dashboard-lists">
        <Panel eyebrow="Recent job postings" title="Latest jobs" className="recruiter-dashboard-list-panel">
          {data ? (
            jobs.length ? (
              <div className="data-list">
                {jobs.slice(0, 3).map(job => (
                  <button className="data-row recruiter-dashboard-row" key={job.id} onClick={() => onNavigate(`recruiter-job-${job.id}`)}>
                    <div className="row-avatar">{job.title?.[0] || "J"}</div>
                    <div className="row-main">
                      <strong>{job.title}</strong>
                      <small>{[typeof job.location === "string" ? job.location : job.location?.city || job.city, job.job_type].filter(Boolean).join(" · ") || "Location and job type not provided"}</small>
                    </div>
                    <Badge value={job.status} />
                  </button>
                ))}
              </div>
            ) : (
              <EmptyState title="No job postings yet" text="Publish a job to start receiving applications." action="Post a job" onAction={() => onNavigate("post-job")} />
            )
          ) : (
            <Loading />
          )}
          <button className="text-button" onClick={() => onNavigate("jobs")}>Manage jobs →</button>
        </Panel>

      <Panel eyebrow="Recent applications" title="Latest applications" className="recruiter-dashboard-list-panel">
        {data ? (
          recentApplications.length ? (
            <div className="data-list">
              {recentApplications.slice(0, 3).map(app => (
                <button className="data-row recruiter-dashboard-row" key={app.id} onClick={() => onNavigate(`recruiter-app-${app.id}`)}>
                  <div className="row-avatar">{app.candidate_name?.[0] || "C"}</div>
                  <div className="row-main">
                    <strong>{app.candidate_name}</strong>
                    <small>{app.job_title} · {dateLabel(app.created_at)}</small>
                  </div>
                  <Badge value={app.status} />
                </button>
              ))}
            </div>
          ) : (
            <EmptyState title="No applications yet" text="Applications to your jobs will appear here." />
          )
        ) : (
          <Loading />
        )}
        <button className="text-button" onClick={() => onNavigate("applicants")}>View applicants →</button>
      </Panel>
      </div>
    </section>
  );
}

export function AdminDashboard({ user, onNavigate }) {
  const [data, setData] = useState(null); const [users, setUsers] = useState(null); const [jobs, setJobs] = useState(null); const [error, setError] = useState("");
  useEffect(() => { Promise.all([api("/api/admin/analytics"), api("/api/admin/users"), api("/api/admin/jobs")]).then(([d, u, j]) => { setData(d); setUsers(u); setJobs(j); }).catch(e => setError(e.message)); }, []);
  const chartValues = data ? [data.users, data.candidates, data.recruiters, data.jobs, data.active_jobs, data.applications] : [];
  const chartMax = Math.max(...chartValues, 1);
  const chartLabels = ["Users", "Candidates", "Recruiters", "Jobs", "Active", "Applications"];
  return <section className="role-dashboard"><Header eyebrow="Admin control center" title={<>See the whole <em>platform.</em></>} subtitle="Monitor growth, keep quality high, and protect the community." action="Manage users →" onAction={() => onNavigate("admin-users")}/>{error && <div className="error-box">{error}</div>}<div className="stats-grid role-stats"><StatCard label="Total users" value={data?.users ?? "—"} hint="All accounts"/><StatCard label="Candidates" value={data?.candidates ?? "—"} hint="Job seekers" accent="purple"/><StatCard label="Recruiters" value={data?.recruiters ?? "—"} hint="Hiring teams" accent="brown"/><StatCard label="Companies" value={data?.companies ?? "—"} hint="On platform" accent="cream"/><StatCard label="Active jobs" value={data?.active_jobs ?? "—"} hint="Published" accent="green"/><StatCard label="Applications" value={data?.applications ?? "—"} hint="All time"/></div><div className="dashboard-two-column"><Panel eyebrow="Platform activity" title="Live totals snapshot" className="wide-panel"><div className="bar-chart">{chartValues.length ? chartValues.map((value, index) => <div className="bar-column" key={chartLabels[index]}><span style={{ height: `${Math.max(8, value / chartMax * 100)}%` }}/><small>{chartLabels[index]}</small></div>) : <Loading/>}</div><p className="muted panel-copy">Bars are derived from the current admin totals. Historical trend charts can be added once platform history is available.</p></Panel><Panel eyebrow="Role distribution" title="Community mix"><Progress label="Candidates" value={data?.users ? Math.round(data.candidates / data.users * 100) : 0}/><Progress label="Recruiters" value={data?.users ? Math.round(data.recruiters / data.users * 100) : 0}/></Panel></div><Panel eyebrow="Moderation queue" title="Recent jobs"><div className="data-list">{jobs?.length ? jobs.slice(0, 5).map(job => <div className="data-row" key={job.id}><div className="row-avatar">{job.title[0]}</div><div className="row-main"><strong>{job.title}</strong><small>{job.location}</small></div><Badge value={job.status}/><button className="text-button" onClick={() => onNavigate("admin-jobs")}>Review →</button></div>) : jobs ? <EmptyState title="No jobs to review" text="New platform activity will appear here."/> : <Loading/>}</div></Panel><Panel eyebrow="Latest accounts" title="Recent users"><div className="data-list">{users?.slice(0, 4).map(account => <div className="data-row" key={account.id}><div className="row-avatar">{account.full_name?.[0]}</div><div className="row-main"><strong>{account.full_name}</strong><small>{account.email}</small></div><span className="role-label">{account.role}</span><Badge value={account.is_active ? "active" : "disabled"}/></div>)}</div></Panel></section>;
}
