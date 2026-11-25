import { useEffect, useState } from "react";
import { Jobs } from "./Jobs";

export function Landing({ onNavigate, onNavigateSection, onRequireLogin, user }) {
  const [backendStatus, setBackendStatus] = useState("Checking backend...");
  function exploreJobs() {
    if (onNavigateSection) onNavigateSection("explore-jobs");
    else onNavigate("jobs");
  }
  useEffect(() => {
    fetch(`${import.meta.env.VITE_API_URL || "http://127.0.0.1:8000"}/health`)
      .then((response) => response.ok ? response.json() : Promise.reject())
      .then((data) => setBackendStatus(data.status === "success" ? "Backend connected" : "Backend unavailable"))
      .catch(() => setBackendStatus("Backend unavailable"));
  }, []);
  return <>
    <section className="hero" id="home"><div className="hero-copy"><span className="pill">AI-powered career intelligence</span><h1>Your next opportunity <em>starts here.</em></h1><p>Discover opportunities, unlock your potential, and let AI connect your skills with the right career.</p><div className="hero-actions"><button className="primary-button" onClick={exploreJobs}>Explore Jobs <span>→</span></button><button className="secondary-button" onClick={() => onNavigate("register")}>Upload Resume</button></div><div className="trust-row"><span>{backendStatus}</span><span>Trusted by ambitious talent</span><b>2.4k+ matches made</b></div></div><div className="hero-visual"><div className="orbit orbit-one"/><div className="orbit orbit-two"/><div className="match-card"><div className="match-card-top"><span>Resume analysis</span><span className="live-dot">● Live</span></div><div className="score-ring"><strong>87</strong><small>% match</small></div><p>Senior Product Designer</p><span className="muted">Figma · Research · Strategy</span><div className="skill-bars"><i/><i/><i/></div></div><div className="float-card top-float">✦ <span>Perfect match found</span></div><div className="float-card bottom-float">↗ <span>12 new opportunities</span></div></div></section>
    <div className="home-explore-section" id="explore-jobs"><Jobs user={user} onNavigate={onNavigate} onRequireLogin={onRequireLogin} embedded/></div>
    <section className="section centered" id="how-it-works"><span className="eyebrow">How It Works</span><h2>Career growth, with <em>clarity.</em></h2><p className="section-lead">Everything you need to find work that fits who you are and where you want to go.</p><div className="feature-grid"><Feature icon="✦" title="Discover your fit" text="Explore published opportunities and see how your real skills align."/><Feature icon="◎" title="Build your profile" text="Tell your story once with your skills, education, projects, and resume."/><Feature icon="↗" title="Move forward" text="Apply, track progress, and take the next right step in your career."/></div></section>
    <section className="section landing-about-section" id="about"><div className="landing-about-copy"><span className="eyebrow">About SkillSphere</span><h2>Find work that feels like <em>you.</em></h2><p>SkillSphere connects people and possibilities through transparent, skill-based career discovery. Candidates can explore opportunities in public, then sign in when they are ready to save, analyze, or apply.</p>
    <button className="secondary-button" onClick={() => onNavigate("login")}>For Recruiters →</button>
    
    </div></section>
    <section className="cta-section"><div><span className="eyebrow">Your next chapter</span><h2>Make your skills<br/><em>impossible to miss.</em></h2></div><button className="primary-button" onClick={() => onNavigate("register")}>Create free profile →</button></section>
  </>;
}
function Feature({ icon, title, text }) { return <div className="feature-card"><div className="feature-icon">{icon}</div><h3>{title}</h3><p>{text}</p></div>; }
export function About() { return <section className="simple-page"><span className="eyebrow">About SkillSphere</span><h1>Find work that feels like <em>you.</em></h1><p>SkillSphere connects people and possibilities through transparent, skill-based career discovery.</p></section>; }
export function Recruiters() { return <section className="simple-page"><span className="eyebrow">For recruiters</span><h1>Meet the talent behind the <em>potential.</em></h1><p>Publish roles, understand applicants, and build stronger teams with practical matching intelligence.</p></section>; }


