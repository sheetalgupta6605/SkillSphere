import { useEffect, useRef, useState } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate as useRouterNavigate, useNavigationType } from "react-router-dom";
import { useAuth } from "./context/AuthContext";
import { AdminLayout, CandidateLayout, Navbar, RecruiterLayout } from "./components/Layout";
import { PageChrome } from "./components/PageChrome";
import { Landing, About, Recruiters } from "./pages/Public";
import { Login, Signup } from "./pages/auth/index.js";
import { AdminAnalytics } from "./pages/admin/Analytics";
import { AdminDashboard } from "./pages/admin/Dashboard";
import { AdminUsers } from "./pages/admin/Users";
import { AdminQuestionBank } from "./pages/admin/QuestionBank";
import { AdminProctoring } from "./pages/admin/Proctoring";
import { AdminApplications, AdminCandidates, AdminCompanies, AdminJobs, AdminRecruiters, AdminReports } from "./pages/admin/Management";
import {
  Analysis, Applications, AssessmentDashboard, AssessmentTest, CandidateDashboard, InterviewPrep, JobDetail, JobMatcher, Jobs,
  LearningCentre, Messages, Notifications, OCRResults, PersonalDetails, Profile,
  Resume, ResumeBuilder, SavedJobs, SettingsPage, RecentlyViewed, CandidateAssessmentResults,
} from "./pages/candidate";
import { ApplicantDetails, Applicants, Company, CreateAssessment, ManageJobPage, PostJob, Questions, RecruiterAnalysisDetails, RecruiterDashboard, RecruiterJobs, ResumeSearch, AssessmentResults } from "./pages/recruiter";
import { ApplyJobPage, ApplicationDetailPage } from "./pages/candidate/Applications";
import "./styles.css";

const rolePages = {
  candidate: ["profile", "resume", "ocr", "analysis", "job-matcher", "jobs", "saved", "recently-viewed", "applications", "assessment-dashboard", "assessment-test", "candidate-assessment-results", "resume-builder", "learning", "interview-prep"],
  recruiter: ["post-job", "company", "jobs", "applicants", "question-bank", "create-assessment", "assessments", "assessment-results", "recruiter-analytics", "resume-search"],
  admin: ["admin-users", "admin-jobs", "admin-analytics", "admin-candidates", "admin-recruiters", "admin-companies", "admin-applications", "admin-analyses", "admin-reports", "admin-question-bank", "admin-proctoring"],
};
const sharedPages = ["messages", "notifications", "settings", "personal-details"];
const knownPages = new Set([
  "home", "dashboard", "login", "register", "jobs", "about", "recruiters",
  ...sharedPages, ...Object.values(rolePages).flat(),
]);
const comingSoonTitles = {
  "admin-analyses": "Resume Analyses",
};

function pageFromPath(pathname) {
  const path = pathname.replace(/^\/+|\/+$/g, "");
  const nested = path.match(/^(candidate|recruiter|admin)\/(.+)$/);
  return nested ? nested[2] : path || "home";
}

function UnauthorizedPage({ onNavigate }) {
  return <section className="not-found-page"><span className="eyebrow">Unauthorized access</span><h1>You don’t have access to this page.</h1><p>Your account role does not include this area.</p><button className="primary-button" onClick={() => onNavigate("dashboard")}>Go to your dashboard</button></section>;
}

function NotFoundPage({ onNavigate }) {
  return <section className="not-found-page"><span className="not-found-code">404</span><h1>We couldn’t find that page.</h1><p>Check the address or return to a page available to your account.</p><button className="primary-button" onClick={() => onNavigate("dashboard")}>Go to dashboard</button></section>;
}

function ComingSoonPage({ page, onNavigate }) {
  return <section className="not-found-page"><span className="eyebrow">Planned for a later phase</span><h1>{comingSoonTitles[page]}</h1><p>This area is not available yet. No placeholder records or actions are shown here.</p><button className="secondary-button" onClick={() => onNavigate("dashboard")}>Back to dashboard</button></section>;
}

function SessionRecovery({ message, onRetry }) {
  return <section className="auth-page"><div className="auth-panel"><span className="eyebrow">Session check</span><h1>We couldn’t verify your session.</h1><p className="muted">{message || "Your saved sign-in is being kept. Check your connection and try again."}</p><button className="primary-button" onClick={onRetry}>Retry session check</button></div></section>;
}

function AppContent() {
  const { user, setUser, loading: authLoading, sessionError, retrySession, logout: endSession } = useAuth();
  const [theme, setTheme] = useState(() => localStorage.getItem("skillsphere_theme") || "light");
  // const [page, setPage] = useState(() => pageFromPath(window.location.pathname));
  // const historyRef = useRef([]);
  // const pageRef = useRef(page);
  // const routerNavigate = useRouterNavigate();
  // const location = useLocation();
  // const navigationType = useNavigationType();

  const routerNavigate = useRouterNavigate();
const location = useLocation();
const navigationType = useNavigationType();

const page = pageFromPath(location.pathname);
const historyRef = useRef([]);
const pageRef = useRef(page);

  // useEffect(() => {
  //   const nextPage = pageFromPath(location.pathname);
  //   if (navigationType === "POP") {
  //     if (historyRef.current.at(-1) === nextPage) historyRef.current.pop();
  //     else if (pageRef.current !== nextPage) historyRef.current.push(pageRef.current);
  //   }
  //   pageRef.current = nextPage;
  //   setPage(nextPage);
  // }, [location.pathname, location.key, navigationType]);

  useEffect(() => {
  const nextPage = pageFromPath(location.pathname);

  if (navigationType === "POP") {
    if (historyRef.current.at(-1) === nextPage) {
      historyRef.current.pop();
    } else if (pageRef.current !== nextPage) {
      historyRef.current.push(pageRef.current);
    }
  }

  pageRef.current = nextPage;
}, [location.pathname, location.key, navigationType]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("skillsphere_theme", theme);
  }, [theme]);

  function pathForPage(nextPage, role = user?.role) {
    if (nextPage === "home") return "/";
    if (nextPage === "dashboard" && ["candidate", "recruiter", "admin"].includes(role)) return `/${role}/dashboard`;
    if (nextPage === "jobs" && ["candidate", "recruiter"].includes(role)) return `/${role}/jobs`;
    if (role === "candidate" && nextPage.startsWith("job-")) return `/${role}/${nextPage}`;
    if (role === "candidate" && (nextPage.startsWith("analysis-result-") || nextPage.startsWith("apply-") || nextPage.startsWith("application-"))) return `/${role}/${nextPage}`;
    if (role === "recruiter" && (nextPage.startsWith("recruiter-job-") || nextPage.startsWith("recruiter-app-") || nextPage.startsWith("recruiter-analysis-") || nextPage.startsWith("recruiter-assessment-result-"))) return `/${role}/${nextPage}`;
    if (role && (rolePages[role]?.includes(nextPage) || sharedPages.includes(nextPage))) return `/${role}/${nextPage}`;
    return `/${nextPage}`;
  }

  // function navigate(nextPage, role = user?.role, replace = false, recordHistory = true) {
  //   const target = pathForPage(nextPage, role);
  //   if (nextPage === page && location.pathname === target) return;
  //   if (!replace && recordHistory && pageRef.current !== nextPage) historyRef.current.push(pageRef.current);
  //   pageRef.current = nextPage;
  //   setPage(nextPage);
  //   routerNavigate(target, { replace });
  //   window.scrollTo({ top: 0, behavior: "smooth" });
  // }

  function navigate(nextPage, role = user?.role, replace = false, recordHistory = true) {
  const target = pathForPage(nextPage, role);

  if (nextPage === page && location.pathname === target) return;

  if (!replace && recordHistory && pageRef.current !== nextPage) {
    historyRef.current.push(pageRef.current);
  }

  pageRef.current = nextPage;

  routerNavigate(target, { replace });

  window.scrollTo({ top: 0, behavior: "smooth" });
}

  function navigateToSection(section) {
    if (location.pathname === "/" && page === "home") {
      if (section === "home") window.scrollTo({ top: 0, behavior: "smooth" });
      else document.getElementById(section)?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    routerNavigate({ pathname: "/", search: "", hash: section === "home" ? "" : `#${section}` });
    if (section === "home") window.requestAnimationFrame(() => window.scrollTo({ top: 0, behavior: "smooth" }));
  }

  function requireLogin(intendedAction = "continue", returnSection = "") {
    const hash = returnSection && location.pathname === "/" ? `#${returnSection}` : location.hash;
    const returnTo = `${location.pathname}${location.search}${hash}`;
    routerNavigate("/login", { state: { returnTo, intendedAction } });
  }

  useEffect(() => {
    if (location.pathname !== "/" || !location.hash) return;
    const section = decodeURIComponent(location.hash.slice(1));
    const frame = window.requestAnimationFrame(() => document.getElementById(section)?.scrollIntoView({ behavior: "smooth", block: "start" }));
    return () => window.cancelAnimationFrame(frame);
  }, [location.pathname, location.hash]);

  useEffect(() => {
    if (authLoading || !user) return;
    if (["login", "register"].includes(page) && !location.state?.returnTo) {
      navigate("dashboard", user.role, true, false);
      return;
    }
    if (page === "dashboard" && !/^\/(candidate|recruiter|admin)(?:\/|$)/.test(location.pathname) && location.pathname !== `/${user.role}/dashboard`) {
      routerNavigate(`/${user.role}/dashboard`, { replace: true });
    }
  }, [authLoading, user, page, location.pathname]);

  function goBack() {
    const previousPage = historyRef.current.pop();
    if (previousPage) {
      navigate(previousPage, user?.role, false, false);
      return;
    }
    if (window.history.state?.idx > 0) {
      routerNavigate(-1);
      return;
    }
    navigate(user ? "dashboard" : "home", user?.role, false, false);
  }

  function loadSignedInUser(signedInUser, returnTo = "dashboard") {
    setUser(signedInUser);
    const requestedPath = typeof returnTo === "string" && returnTo.startsWith("/") ? returnTo : `/${returnTo}`;
    const requestedRole = requestedPath.match(/^\/(candidate|recruiter|admin)(?:\/|$)/)?.[1];
    if (requestedRole && requestedRole !== signedInUser.role) {
      routerNavigate(requestedPath, { replace: true });
      return;
    }
    if (requestedRole) {
      routerNavigate(requestedPath, { replace: true });
      return;
    }
    const requestedUrl = new URL(requestedPath, window.location.origin);
    let returnPage = pageFromPath(requestedUrl.pathname);
    if (["candidate", "recruiter", "admin"].includes(returnPage)) returnPage = "dashboard";
    const target = pathForPage(returnPage || "dashboard", signedInUser.role);
    pageRef.current = returnPage || "dashboard";
    routerNavigate(`${target}${requestedUrl.search}${requestedUrl.hash}`, { replace: true });
  }

  // async function logout() {
  //   await endSession();
  //   historyRef.current = [];
  //   pageRef.current = "home";
  //   setPage("home");
  //   routerNavigate("/", { replace: true });
  // }
async function logout() {
  await endSession();

  historyRef.current = [];
  pageRef.current = "home";

  routerNavigate("/", { replace: true });
}

  function content() {
    const pathRole = location.pathname.match(/^\/(candidate|recruiter|admin)(?:\/|$)/)?.[1];
    const isWorkspaceRoot = /^\/(candidate|recruiter|admin)\/?$/.test(location.pathname);
    const isAnalysisResult = page.startsWith("analysis-result-");
    const isApplyPage = page.startsWith("apply-");
    const isApplicationDetail = page.startsWith("application-");
    const isRecruiterJob = page.startsWith("recruiter-job-");
    const isRecruiterApplication = page.startsWith("recruiter-app-");
    const isRecruiterAnalysis = page.startsWith("recruiter-analysis-");
    const isRecruiterAssessmentResult = page.startsWith("recruiter-assessment-result-");
    const publicPages = ["home", "jobs", "about", "recruiters", "login", "register"];
    const requiredRole = pathRole || (publicPages.includes(page) ? undefined : isAnalysisResult || isApplyPage || isApplicationDetail ? "candidate" : isRecruiterJob || isRecruiterApplication || isRecruiterAnalysis || isRecruiterAssessmentResult ? "recruiter" : Object.entries(rolePages).find(([, pages]) => pages.includes(page))?.[0]);
    const protectedRoute = Boolean(pathRole || requiredRole || sharedPages.includes(page) || page === "dashboard");

    if (pathRole && ["login", "register"].includes(page)) return <Navigate to={`/${page}`} replace />;
    if (!user && protectedRoute && sessionError) return <SessionRecovery message={sessionError} onRetry={retrySession} />;
    if (isWorkspaceRoot) {
      if (!user) return <Navigate to="/login" replace state={{ returnTo: location.pathname }} />;
      if (user.role !== pathRole) return <UnauthorizedPage onNavigate={navigate} />;
      return <Navigate to={`/${pathRole}/dashboard`} replace />;
    }
    if (!user && protectedRoute) return <Navigate to="/login" replace state={{ returnTo: location.pathname }} />;
    if (user && pathRole && user.role !== pathRole) return <UnauthorizedPage onNavigate={navigate} />;
    if (!pathRole && page === "login") return <Login onSuccess={(signedInUser) => loadSignedInUser(signedInUser, location.state?.returnTo || "dashboard")} onNavigate={navigate} />;
    if (!pathRole && page === "register") return <Signup onSuccess={loadSignedInUser} onNavigate={navigate} />;
    if (!knownPages.has(page) && !page.startsWith("job-") && !isAnalysisResult && !isApplyPage && !isApplicationDetail && !isRecruiterJob && !isRecruiterApplication && !isRecruiterAnalysis && !isRecruiterAssessmentResult) return <NotFoundPage onNavigate={navigate} />;
    if (user && requiredRole && user.role !== requiredRole) return <UnauthorizedPage onNavigate={navigate} />;
    if (user?.role === "admin" && ["messages", "notifications"].includes(page)) return <UnauthorizedPage onNavigate={navigate} />;
    if (comingSoonTitles[page]) return <ComingSoonPage page={page} onNavigate={navigate} />;
  if (page === "jobs" && pathRole === "recruiter" && user?.role === "recruiter") {
  return <RecruiterJobs onNavigate={navigate} />;
}

    if (page === "jobs") return <Jobs user={user} onNavigate={navigate} onRequireLogin={requireLogin} />;

    // if (page.startsWith("job-")) return <JobDetail jobId={page.slice(4)} user={user} onNavigate={navigate} />;

    if (page === "job-matcher") {
  return <JobMatcher onNavigate={navigate} />;
}

if (page.startsWith("job-")) {
  return <JobDetail
    jobId={page.slice(4)}
    user={user}
    onNavigate={navigate}
    onNavigateSection={navigateToSection}
    onRequireLogin={requireLogin}
  />;
}

    if (isApplyPage && user?.role === "candidate") return <ApplyJobPage jobId={page.slice("apply-".length)} onNavigate={navigate} />;
    if (isApplicationDetail && user?.role === "candidate") return <ApplicationDetailPage applicationId={page.slice("application-".length)} onNavigate={navigate} />;
    if (page === "about") return <About />;
    if (page === "recruiters") return <Recruiters />;
    if (page === "personal-details" && user) return <PersonalDetails user={user} />;
    if (page === "profile" && user?.role === "candidate") return <Profile user={user} />;
    if (page === "resume" && user?.role === "candidate") return <Resume />;
    if (page === "ocr" && user?.role === "candidate") return <OCRResults />;
    if (page === "analysis" && user?.role === "candidate") return <Analysis onNavigate={navigate} />;
    if (page === "job-matcher" && user?.role === "candidate") return <JobMatcher onNavigate={navigate} />;
    if (isAnalysisResult && user?.role === "candidate") return <Analysis analysisId={page.slice("analysis-result-".length)} onNavigate={navigate} />;
    if (page === "saved" && user?.role === "candidate") return <SavedJobs onNavigate={navigate} />;
    if (page === "recently-viewed" && user?.role === "candidate") return <RecentlyViewed onNavigate={navigate} />;
    if (page === "applications" && user?.role === "candidate") return <Applications onNavigate={navigate} />;
    if (page === "messages" && user) return <Messages />;
    if (page === "notifications" && user) return <Notifications onNavigate={navigate} />;
    if (page === "resume-builder" && user?.role === "candidate") return <ResumeBuilder onNavigate={navigate} />;
    if (page === "learning" && user?.role === "candidate") return <LearningCentre onNavigate={navigate} />;
    if (page === "interview-prep" && user?.role === "candidate") return <InterviewPrep onNavigate={navigate} />;
    if (page === "settings" && user) return <SettingsPage user={user} theme={theme} setTheme={setTheme} onLogout={logout} onNavigate={navigate} />;
    if (page === "post-job" && user?.role === "recruiter") return <PostJob onNavigate={navigate} />;
    if (page === "company" && user?.role === "recruiter") return <Company />;
    if (page === "applicants" && user?.role === "recruiter") return <Applicants onNavigate={navigate} />;
    if (page === "question-bank" && user?.role === "recruiter") return <Questions onNavigate={navigate} />;
    if (page === "create-assessment" && user?.role === "recruiter") return <CreateAssessment onNavigate={navigate} />;
    if (page === "assessments" && user?.role === "recruiter") return <CreateAssessment onNavigate={navigate} />;
    if (page === "assessment-results" && user?.role === "recruiter") return <AssessmentResults onNavigate={navigate} />;
    if (isRecruiterAssessmentResult && user?.role === "recruiter") return <AssessmentResults assessmentId={page.slice("recruiter-assessment-result-".length)} onNavigate={navigate} />;
    if (page === "resume-search" && user?.role === "recruiter") return <ResumeSearch />;

    if (page === "assessment-dashboard" && user?.role === "candidate") return <AssessmentDashboard onNavigate={navigate} />;
    if (page === "assessment-test" && user?.role === "candidate") return <AssessmentTest onNavigate={navigate} />;
    if (page === "candidate-assessment-results" && user?.role === "candidate") return <CandidateAssessmentResults onNavigate={navigate} />;

    if (isRecruiterJob && user?.role === "recruiter") return <ManageJobPage jobId={page.slice("recruiter-job-".length)} onNavigate={navigate} />;
    
    if (isRecruiterApplication && user?.role === "recruiter") return <ApplicantDetails applicationId={page.slice("recruiter-app-".length)} onNavigate={navigate} />;
    if (isRecruiterAnalysis && user?.role === "recruiter") return <RecruiterAnalysisDetails analysisId={page.slice("recruiter-analysis-".length)} onNavigate={navigate} />;
    if (page === "recruiter-analytics" && user?.role === "recruiter") return <RecruiterDashboard user={user} onNavigate={navigate} />;
    if (page === "admin-users" && user?.role === "admin") return <AdminUsers user={user} />;
    if (["admin-analytics", "admin-reports"].includes(page) && user?.role === "admin") return <AdminReports />;
    if (page === "admin-candidates" && user?.role === "admin") return <AdminCandidates />;
    if (page === "admin-recruiters" && user?.role === "admin") return <AdminRecruiters />;
    if (page === "admin-companies" && user?.role === "admin") return <AdminCompanies />;
    if (page === "admin-jobs" && user?.role === "admin") return <AdminJobs />;
    if (page === "admin-question-bank" && user?.role === "admin") return <AdminQuestionBank user={user} onNavigate={navigate} />;
    if (page === "admin-proctoring" && user?.role === "admin") return <AdminProctoring />;
    if (page === "admin-applications" && user?.role === "admin") return <AdminApplications />;
    if (page === "dashboard" && user?.role === "candidate") return <CandidateDashboard user={user} onNavigate={navigate} />;
    if (page === "dashboard" && user?.role === "recruiter") return <RecruiterDashboard user={user} onNavigate={navigate} />;
    if (page === "dashboard" && user?.role === "admin") return <AdminDashboard user={user} onNavigate={navigate} />;
    return <Landing onNavigate={navigate} onNavigateSection={navigateToSection} onRequireLogin={requireLogin} user={user} />;
  }

  if (authLoading) return <section className="auth-page"><div className="auth-panel" role="status" aria-live="polite">Checking your session…</div></section>;

  const workspaceRoute = /^\/(candidate|recruiter|admin)(?:\/|$)/.test(location.pathname);
  const dashboard = user && page !== "home" && (! ["jobs", "about", "recruiters", "login", "register"].includes(page) || workspaceRoute);
  const RoleLayout = user?.role === "candidate" ? CandidateLayout : user?.role === "recruiter" ? RecruiterLayout : AdminLayout;
  const hidePublicJobsChrome = page === "jobs" && !user;
  const renderedContent = <div key={page} className="route-view">{page !== "home" && !page.startsWith("job-") && !hidePublicJobsChrome && <PageChrome page={page} user={user} onBack={goBack} onNavigate={navigate} />}{content()}</div>;

  return dashboard
    ? <RoleLayout user={user} activePage={page} theme={theme} setTheme={setTheme} onNavigate={navigate} onLogout={logout}>{renderedContent}</RoleLayout>
    : <><Navbar user={user} theme={theme} setTheme={setTheme} onNavigate={navigate} onNavigateSection={navigateToSection} onLogout={logout} />{renderedContent}<footer><span className="brand"><span className="brand-mark">S</span> SkillSphere</span><span>Discover. Match. Apply. Grow.</span></footer></>;
}

export default function App() {
  return <BrowserRouter><Routes>
    <Route path="/" element={<AppContent />} />
    <Route path="/candidate/*" element={<AppContent />} />
    <Route path="/recruiter/*" element={<AppContent />} />
    <Route path="/admin/*" element={<AppContent />} />
    <Route path="/:page" element={<AppContent />} />
    <Route path="*" element={<AppContent />} />
  </Routes></BrowserRouter>;
}
