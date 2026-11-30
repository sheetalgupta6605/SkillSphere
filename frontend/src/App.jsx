import { useEffect, useRef, useState } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate as useRouterNavigate, useNavigationType } from "react-router-dom";
import { useAuth } from "./context/AuthContext";
import { AdminLayout, CandidateLayout, Navbar, RecruiterLayout } from "./components/Layout";
import { PageChrome } from "./components/PageChrome";
import { Landing, About, Recruiters, HowItWorks } from "./pages/Public";
import { Login, Signup } from "./pages/auth/index.js";
import { ResetPassword } from "./pages/auth/ResetPassword.jsx";
import { AdminAnalytics } from "./pages/admin/Analytics";
import { AdminDashboard } from "./pages/admin/Dashboard";
import { AdminUsers } from "./pages/admin/Users";
import { AdminApplications, AdminCandidates, AdminCompanies, AdminJobs, AdminRecruiters, AdminReports } from "./pages/admin/Management";
import {
  Analysis, Applications, AssessmentDashboard, AssessmentTest, CandidateDashboard, CandidateInterviews, InterviewPrep, JobDetail, JobMatcher, Jobs,
  LearningCentre, Messages, Notifications, OCRResults, PersonalDetails, Profile,
  Resume, ResumeBuilder, SavedJobs, SettingsPage, RecentlyViewed, CandidateAssessmentResults,
} from "./pages/candidate";
import { ApplicantDetails, Applicants, Company, CreateAssessment, InterviewRecords, ManageJobPage, PostJob, Questions, RecruiterAnalysisDetails, RecruiterDashboard, RecruiterInterviews, RecruiterJobs, ResumeSearch, AssessmentResults } from "./pages/recruiter";
import { InterviewRoom } from "./pages/shared/InterviewRoom";
import { ApplyJobPage, ApplicationDetailPage } from "./pages/candidate/Applications";
import "./styles.css";

const rolePages = {
  candidate: ["profile", "resume", "ocr", "analysis", "job-matcher", "jobs", "saved", "recently-viewed", "applications", "assessment-dashboard", "assessment-test", "candidate-assessment-results", "interviews", "resume-builder", "learning", "interview-prep"],
  recruiter: ["post-job", "company", "jobs", "applicants", "question-bank", "create-assessment", "assessments", "assessment-results", "interviews", "interview-records", "recruiter-analytics", "resume-search"],
  admin: ["admin-users", "admin-jobs", "admin-analytics", "admin-candidates", "admin-recruiters", "admin-companies", "admin-applications", "admin-analyses", "admin-reports"],
};
const sharedPages = ["messages", "notifications", "settings", "personal-details"];
const knownPages = new Set([
  "home", "explore-jobs", "how-it-works", "about", "for-recruiters", "recruiters", "dashboard", "login", "register", "reset-password", "jobs",
  ...sharedPages, ...Object.values(rolePages).flat(),
]);
const comingSoonTitles = {
  "admin-analyses": "Resume Analyses",
};

function pageFromPath(pathname) {
  const path = pathname.replace(/^\/+|\/+$/g, "");
  if (!path) return "home";
  if (path === "home") return "home";
  if (path === "explore-jobs") return "explore-jobs";
  if (path === "how-it-works") return "how-it-works";
  if (path === "about") return "about";
  if (path === "for-recruiters" || path === "recruiters") return "for-recruiters";
  if (path === "login") return "login";
  if (path === "register") return "register";

  // Match /jobs/:jobId or /candidate/jobs/:jobId
  const jobMatch = path.match(/^(?:candidate\/)?jobs\/([a-zA-Z0-9_-]+)$/);
  if (jobMatch) return `job-${jobMatch[1]}`;

  const interviewMatch = path.match(/^interview\/([a-zA-Z0-9_-]+)$/);
  if (interviewMatch) return `interview-${interviewMatch[1]}`;

  const nested = path.match(/^(candidate|recruiter|admin)\/(.+)$/);
  if (nested) {
    const [, role, subpage] = nested;
    if (role === "candidate" && subpage === "assessments") return "assessment-dashboard";
    return subpage;
  }
  return path;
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

  const routerNavigate = useRouterNavigate();
  const location = useLocation();
  const navigationType = useNavigationType();

  const page = pageFromPath(location.pathname);
  const historyRef = useRef([]);
  const pageRef = useRef(page);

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
    if (typeof nextPage === "string" && nextPage.startsWith("/")) return nextPage;
    if (nextPage === "home") return "/home";
    if (nextPage === "explore-jobs") return "/explore-jobs";
    if (nextPage === "how-it-works") return "/how-it-works";
    if (nextPage === "about") return "/about";
    if (nextPage === "for-recruiters" || nextPage === "recruiters") return "/for-recruiters";
    if (nextPage === "login") return "/login";
    if (nextPage === "register") return "/register";
    if (nextPage === "dashboard" && ["candidate", "recruiter", "admin"].includes(role)) return `/${role}/dashboard`;
    if (nextPage === "jobs") {
      if (role === "recruiter") return "/recruiter/jobs";
      if (role === "candidate") return "/candidate/jobs";
      return "/explore-jobs";
    }
    if (nextPage.startsWith("job-")) return `/jobs/${nextPage.slice(4)}`;
    if (nextPage.startsWith("jobs/")) return `/jobs/${nextPage.slice(5)}`;
    if (nextPage.startsWith("interview-")) return `/interview/${nextPage.slice("interview-".length)}`;
    if (role === "candidate" && (nextPage.startsWith("analysis-result-") || nextPage.startsWith("apply-") || nextPage.startsWith("application-"))) return `/${role}/${nextPage}`;
    if (role === "recruiter" && (nextPage.startsWith("recruiter-job-") || nextPage.startsWith("recruiter-app-") || nextPage.startsWith("recruiter-analysis-") || nextPage.startsWith("recruiter-assessment-result-"))) return `/${role}/${nextPage}`;
    if (role && (rolePages[role]?.includes(nextPage) || sharedPages.includes(nextPage))) return `/${role}/${nextPage}`;
    return `/${nextPage}`;
  }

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
    if ((location.pathname === "/" || location.pathname === "/home") && page === "home") {
      if (section === "home") window.scrollTo({ top: 0, behavior: "smooth" });
      else document.getElementById(section)?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    routerNavigate({ pathname: "/home", search: "", hash: section === "home" ? "" : `#${section}` });
    if (section === "home") window.requestAnimationFrame(() => window.scrollTo({ top: 0, behavior: "smooth" }));
  }

  function requireLogin(intendedAction = "continue", returnSection = "") {
    const hash = returnSection && (location.pathname === "/" || location.pathname === "/home") ? `#${returnSection}` : location.hash;
    const returnTo = `${location.pathname}${location.search}${hash}`;
    routerNavigate("/login", { state: { returnTo, intendedAction } });
  }

  useEffect(() => {
    if ((location.pathname !== "/" && location.pathname !== "/home") || !location.hash) return;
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
    const publicPages = ["home", "jobs", "explore-jobs", "how-it-works", "about", "for-recruiters", "recruiters", "login", "register", "reset-password"];

    if (user) {
      // Authenticated users stay strictly inside their workspace
      while (historyRef.current.length > 0) {
        const prev = historyRef.current.pop();
        if (prev && !publicPages.includes(prev) && prev !== page && prev !== "dashboard") {
          navigate(prev, user.role, false, false);
          return;
        }
      }
      navigate("dashboard", user.role, false, false);
      return;
    }

    const previousPage = historyRef.current.pop();
    if (previousPage && !["login", "register"].includes(previousPage)) {
      navigate(previousPage, undefined, false, false);
      return;
    }
    navigate("home", undefined, false, false);
  }

  function loadSignedInUser(signedInUser, returnTo = "dashboard") {
    setUser(signedInUser);
    historyRef.current = [];
    const requestedPath = typeof returnTo === "string" && returnTo.startsWith("/") ? returnTo : `/${returnTo}`;
    const requestedRole = requestedPath.match(/^\/(candidate|recruiter|admin)(?:\/|$)/)?.[1];
    if (requestedRole && requestedRole !== signedInUser.role) {
      routerNavigate(`/${signedInUser.role}/dashboard`, { replace: true });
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

  async function logout() {
    await endSession();
    historyRef.current = [];
    pageRef.current = "home";
    routerNavigate("/home", { replace: true });
  }

  function content() {
    // Explicit clean root redirects
    if (location.pathname === "/") return <Navigate to="/home" replace />;
    if (location.pathname === "/recruiters") return <Navigate to="/for-recruiters" replace />;

    const pathRole = location.pathname.match(/^\/(candidate|recruiter|admin)(?:\/|$)/)?.[1];
    const isWorkspaceRoot = /^\/(candidate|recruiter|admin)\/?$/.test(location.pathname);
    const isAnalysisResult = page.startsWith("analysis-result-");
    const isApplyPage = page.startsWith("apply-");
    const isApplicationDetail = page.startsWith("application-");
    const isRecruiterJob = page.startsWith("recruiter-job-");
    const isRecruiterApplication = page.startsWith("recruiter-app-");
    const isRecruiterAnalysis = page.startsWith("recruiter-analysis-");
    const isRecruiterAssessmentResult = page.startsWith("recruiter-assessment-result-");
    const isInterviewRoom = page.startsWith("interview-");
    const publicPages = ["home", "jobs", "explore-jobs", "how-it-works", "about", "for-recruiters", "recruiters", "login", "register"];
    const requiredRole = pathRole || (publicPages.includes(page) ? undefined : isAnalysisResult || isApplyPage || isApplicationDetail ? "candidate" : isRecruiterJob || isRecruiterApplication || isRecruiterAnalysis || isRecruiterAssessmentResult ? "recruiter" : Object.entries(rolePages).find(([, pages]) => pages.includes(page))?.[0]);
    const protectedRoute = Boolean(pathRole || requiredRole || isInterviewRoom || sharedPages.includes(page) || page === "dashboard");

    if (location.pathname === "/jobs" && !pathRole) return <Navigate to="/explore-jobs" replace />;

    if (pathRole && ["login", "register"].includes(page)) return <Navigate to={`/${page}`} replace />;
    if (!user && protectedRoute && sessionError) return <SessionRecovery message={sessionError} onRetry={retrySession} />;
    if (isWorkspaceRoot) {
      if (!user) return <Navigate to="/login" replace state={{ returnTo: `${location.pathname}${location.search}${location.hash}` }} />;
      if (user.role !== pathRole) return <UnauthorizedPage onNavigate={navigate} />;
      return <Navigate to={`/${pathRole}/dashboard`} replace />;
    }
    if (!user && protectedRoute) return <Navigate to="/login" replace state={{ returnTo: `${location.pathname}${location.search}${location.hash}` }} />;
    if (user && pathRole && user.role !== pathRole) return <UnauthorizedPage onNavigate={navigate} />;
    if (!pathRole && page === "login") return <Login onSuccess={(signedInUser) => loadSignedInUser(signedInUser, location.state?.returnTo || "dashboard")} onNavigate={navigate} />;
    if (!pathRole && page === "register") return <Signup onSuccess={loadSignedInUser} onNavigate={navigate} />;
    if (!pathRole && page === "reset-password") return <ResetPassword onNavigate={navigate} />;
    if (!knownPages.has(page) && !page.startsWith("job-") && !isInterviewRoom && !isAnalysisResult && !isApplyPage && !isApplicationDetail && !isRecruiterJob && !isRecruiterApplication && !isRecruiterAnalysis && !isRecruiterAssessmentResult) return <NotFoundPage onNavigate={navigate} />;
    if (user && requiredRole && user.role !== requiredRole) return <UnauthorizedPage onNavigate={navigate} />;
    if (user?.role === "admin" && ["messages"].includes(page)) return <UnauthorizedPage onNavigate={navigate} />;
    if (comingSoonTitles[page]) return <ComingSoonPage page={page} onNavigate={navigate} />;

    if (page === "jobs" && pathRole === "recruiter" && user?.role === "recruiter") {
      return <RecruiterJobs onNavigate={navigate} />;
    }

    if (page === "jobs" || page === "explore-jobs") {
      return <Jobs user={user} onNavigate={navigate} onRequireLogin={requireLogin} />;
    }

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
    if (page === "how-it-works") return <HowItWorks onNavigate={navigate} />;
    if (page === "about") return <About onNavigate={navigate} />;
    if (page === "for-recruiters" || page === "recruiters") return <Recruiters onNavigate={navigate} />;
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
    if (isInterviewRoom && user && ["recruiter", "candidate"].includes(user.role)) return <InterviewRoom roomCode={page.slice("interview-".length)} user={user} onNavigate={navigate} />;
    if (page === "interviews" && user?.role === "recruiter") return <RecruiterInterviews onNavigate={navigate} />;
    if (page === "interview-records" && user?.role === "recruiter") return <InterviewRecords onNavigate={navigate} />;
    if (page === "interviews" && user?.role === "candidate") return <CandidateInterviews onNavigate={navigate} />;
    if (page === "assessment-results" && user?.role === "recruiter") return <AssessmentResults onNavigate={navigate} />;
    if (isRecruiterAssessmentResult && user?.role === "recruiter") return <AssessmentResults assessmentId={page.slice("recruiter-assessment-result-".length)} onNavigate={navigate} />;
    if (page === "resume-search" && user?.role === "recruiter") return <ResumeSearch />;

    if ((page === "assessment-dashboard" || page === "assessments") && user?.role === "candidate") return <AssessmentDashboard onNavigate={navigate} />;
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
    if (page === "admin-question-bank" && user?.role === "admin") return <Navigate to="/admin/dashboard" replace />;
    if (page === "admin-applications" && user?.role === "admin") return <AdminApplications />;
    if (page === "dashboard" && user?.role === "candidate") return <CandidateDashboard user={user} onNavigate={navigate} />;
    if (page === "dashboard" && user?.role === "recruiter") return <RecruiterDashboard user={user} onNavigate={navigate} />;
    if (page === "dashboard" && user?.role === "admin") return <AdminDashboard user={user} onNavigate={navigate} />;
    return <Landing onNavigate={navigate} onNavigateSection={navigateToSection} onRequireLogin={requireLogin} user={user} />;
  }

  if (authLoading) return <section className="auth-page"><div className="auth-panel" role="status" aria-live="polite">Checking your session…</div></section>;

  const workspaceRoute = /^\/(candidate|recruiter|admin)(?:\/|$)/.test(location.pathname);
  const publicPages = ["home", "jobs", "explore-jobs", "how-it-works", "about", "for-recruiters", "recruiters", "login", "register", "reset-password"];
  const isJobDetail = page.startsWith("job-");
  const dashboard = user && !publicPages.includes(page) && !isJobDetail || (user && workspaceRoute);
  const RoleLayout = user?.role === "candidate" ? CandidateLayout : user?.role === "recruiter" ? RecruiterLayout : AdminLayout;
  const isDashboardRoot = page === "dashboard" || page === "recruiter-analytics";
  const recruiterNoBackPages = [
    "dashboard",
    "recruiter-analytics",
    "jobs",
    "post-job",
    "applicants",
    "question-bank",
    "assessments",
    "create-assessment",
    "assessment-results",
    "interviews",
    "interview-records",
    "notifications",
    "company",
    "settings",
    "personal-details",
    "resume-search",
  ];
  const isRecruiterNoBack = user?.role === "recruiter" && (recruiterNoBackPages.includes(page) || page.startsWith("recruiter-app-"));
  const showPageChrome = Boolean(dashboard && !publicPages.includes(page) && !isJobDetail && !isDashboardRoot && !isRecruiterNoBack && page !== "notifications");
  const renderedContent = (
    <div key={page} className="route-view">
      {showPageChrome && (
        <PageChrome page={page} user={user} onBack={goBack} onNavigate={navigate} />
      )}
      {content()}
    </div>
  );

  return dashboard
    ? <RoleLayout user={user} activePage={page} theme={theme} setTheme={setTheme} onNavigate={navigate} onLogout={logout}>{renderedContent}</RoleLayout>
    : <><Navbar user={user} theme={theme} setTheme={setTheme} onNavigate={navigate} onNavigateSection={navigateToSection} onLogout={logout} />{renderedContent}<footer><span className="brand"><span className="brand-mark">S</span> SkillSphere</span><span>Discover. Match. Apply. Grow.</span></footer></>;
}

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<AppContent />} />
        <Route path="/home" element={<AppContent />} />
        <Route path="/explore-jobs" element={<AppContent />} />
        <Route path="/how-it-works" element={<AppContent />} />
        <Route path="/about" element={<AppContent />} />
        <Route path="/for-recruiters" element={<AppContent />} />
        <Route path="/jobs" element={<AppContent />} />
        <Route path="/jobs/:jobId" element={<AppContent />} />
        <Route path="/login" element={<AppContent />} />
        <Route path="/register" element={<AppContent />} />
        <Route path="/candidate/*" element={<AppContent />} />
        <Route path="/recruiter/*" element={<AppContent />} />
        <Route path="/admin/*" element={<AppContent />} />
        <Route path="/:page" element={<AppContent />} />
        <Route path="*" element={<AppContent />} />
      </Routes>
    </BrowserRouter>
  );
}
