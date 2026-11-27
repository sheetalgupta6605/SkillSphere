import { useEffect, useState } from "react";
import { Jobs } from "./Jobs";

export function Landing({ onNavigate, onNavigateSection, onRequireLogin, user }) {
  const [backendStatus, setBackendStatus] = useState("Checking backend...");

  function exploreJobs() {
    onNavigate("/explore-jobs");
  }

  useEffect(() => {
    fetch(`${import.meta.env.VITE_API_URL || "http://127.0.0.1:8000"}/health`)
      .then((response) => (response.ok ? response.json() : Promise.reject()))
      .then((data) =>
        setBackendStatus(data.status === "success" ? "Backend connected" : "Backend unavailable")
      )
      .catch(() => setBackendStatus("Backend unavailable"));
  }, []);

  return (
    <>
      <section className="hero" id="home">
        <div className="hero-copy">
          <span className="pill">AI-powered career intelligence</span>
          <h1>
            Your next opportunity <em>starts here.</em>
          </h1>
          <p>
            Discover opportunities, unlock your potential, and let AI connect your skills with the
            right career.
          </p>
          <div className="hero-actions">
            <button className="primary-button" onClick={exploreJobs}>
              Explore Jobs <span>→</span>
            </button>
            <button className="secondary-button" onClick={() => onNavigate("/register")}>
              Upload Resume
            </button>
          </div>
          <div className="trust-row">
            <span>{backendStatus}</span>
            <span>Trusted by ambitious talent</span>
            <b>2.4k+ matches made</b>
          </div>
        </div>
        <div className="hero-visual">
          <div className="orbit orbit-one" />
          <div className="orbit orbit-two" />
          <div className="match-card">
            <div className="match-card-top">
              <span>Resume analysis</span>
              <span className="live-dot">● Live</span>
            </div>
            <div className="score-ring">
              <strong>87</strong>
              <small>% match</small>
            </div>
            <p>Senior Product Designer</p>
            <span className="muted">Figma · Research · Strategy</span>
            <div className="skill-bars">
              <i />
              <i />
              <i />
            </div>
          </div>
          <div className="float-card top-float">
            ✦ <span>Perfect match found</span>
          </div>
          <div className="float-card bottom-float">
            ↗ <span>12 new opportunities</span>
          </div>
        </div>
      </section>

      <div className="home-explore-section" id="explore-jobs">
        <Jobs user={user} onNavigate={onNavigate} onRequireLogin={onRequireLogin} embedded />
      </div>

      <section className="section centered" id="how-it-works">
        <span className="eyebrow">How It Works</span>
        <h2>
          Career growth, with <em>clarity.</em>
        </h2>
        <p className="section-lead">
          Everything you need to find work that fits who you are and where you want to go.
        </p>
        <div className="feature-grid">
          <Feature
            icon="✦"
            title="Discover your fit"
            text="Explore published opportunities and see how your real skills align."
          />
          <Feature
            icon="◎"
            title="Build your profile"
            text="Tell your story once with your skills, education, projects, and resume."
          />
          <Feature
            icon="↗"
            title="Move forward"
            text="Apply, track progress, and take the next right step in your career."
          />
        </div>
        <div style={{ marginTop: "32px" }}>
          <button className="secondary-button" onClick={() => onNavigate("/how-it-works")}>
            Learn more about how it works →
          </button>
        </div>
      </section>

      <section className="section landing-about-section" id="about">
        <div className="landing-about-copy">
          <span className="eyebrow">About SkillSphere</span>
          <h2>
            Find work that feels like <em>you.</em>
          </h2>
          <p>
            SkillSphere connects people and possibilities through transparent, skill-based career
            discovery. Candidates can explore opportunities in public, then sign in when they are
            ready to save, analyze, or apply.
          </p>
          <div className="hero-actions" style={{ marginTop: "24px" }}>
            <button className="secondary-button" onClick={() => onNavigate("/about")}>
              About Us →
            </button>
            <button className="primary-button" onClick={() => onNavigate("/for-recruiters")}>
              For Recruiters →
            </button>
          </div>
        </div>
      </section>

      <section className="cta-section">
        <div>
          <span className="eyebrow">Your next chapter</span>
          <h2>
            Make your skills
            <br />
            <em>impossible to miss.</em>
          </h2>
        </div>
        <button className="primary-button" onClick={() => onNavigate("/register")}>
          Create free profile →
        </button>
      </section>
    </>
  );
}

function Feature({ icon, title, text }) {
  return (
    <div className="feature-card">
      <div className="feature-icon">{icon}</div>
      <h3>{title}</h3>
      <p>{text}</p>
    </div>
  );
}

export function HowItWorks({ onNavigate }) {
  return (
    <section className="simple-page how-it-works-page">
      <span className="eyebrow">How It Works</span>
      <h1>
        Career growth, with <em>clarity.</em>
      </h1>
      <p className="section-lead" style={{ margin: "16px 0 36px 0" }}>
        SkillSphere is an intelligent career discovery and skill assessment platform bridging the
        gap between candidates and modern recruiters.
      </p>

      <div className="feature-grid">
        <Feature
          icon="✦"
          title="1. Discover Your Fit"
          text="Browse verified technical jobs with clear salary brackets, remote/hybrid flexibility, and explicit tech stack requirements."
        />
        <Feature
          icon="◎"
          title="2. Automated Resume Intelligence"
          text="Our OCR and ATS parser analyzes your resume against target roles to give you an objective score before you apply."
        />
        <Feature
          icon="✎"
          title="3. Objective Skill Assessments"
          text="Take standardized, timed technical assessments generated dynamically from our centralized question bank."
        />
      </div>

      <div style={{ marginTop: "56px" }}>
        <span className="eyebrow">Two-Way Transparency</span>
        <h2 style={{ fontSize: "28px", margin: "12px 0 24px" }}>Built for Both Talent and Teams</h2>
        <div className="feature-grid">
          <div className="feature-card">
            <div className="feature-icon">▣</div>
            <h3>For Job Seekers</h3>
            <p>
              No ghosting or guesswork. See exactly why a job matches your background, take your
              assessment in a clean proctored environment, and receive immediate results.
            </p>
          </div>
          <div className="feature-card">
            <div className="feature-icon">◎</div>
            <h3>For Hiring Teams</h3>
            <p>
              Publish roles, auto-generate 20-question randomized tests across customizable topics,
              and review candidate scores automatically without manual grading.
            </p>
          </div>
          <div className="feature-card">
            <div className="feature-icon">↗</div>
            <h3>Data-Driven Decisions</h3>
            <p>
              Candidates advance based on verified technical merit, fostering fair and fast hiring
              pipelines.
            </p>
          </div>
        </div>
      </div>

      <div className="cta-section" style={{ marginTop: "56px", marginInline: 0 }}>
        <div>
          <span className="eyebrow">Get Started</span>
          <h2>Explore roles or recruit today.</h2>
        </div>
        <div className="hero-actions">
          <button className="primary-button" onClick={() => onNavigate("/explore-jobs")}>
            Explore Jobs →
          </button>
          <button className="secondary-button" onClick={() => onNavigate("/for-recruiters")}>
            For Recruiters →
          </button>
        </div>
      </div>
    </section>
  );
}

export function About({ onNavigate }) {
  return (
    <section className="simple-page">
      <span className="eyebrow">About SkillSphere</span>
      <h1>
        Find work that feels like <em>you.</em>
      </h1>
      <p>
        SkillSphere connects people and possibilities through transparent, skill-based career
        discovery. Candidates can explore opportunities in public, then sign in when they are ready
        to save, analyze, or apply.
      </p>

      <div className="feature-grid" style={{ marginTop: "40px" }}>
        <div className="feature-card">
          <div className="feature-icon">✦</div>
          <h3>Our Mission</h3>
          <p>
            Democratize career opportunities through skill-centric matching, objective assessment,
            and honest hiring standards.
          </p>
        </div>
        <div className="feature-card">
          <div className="feature-icon">▤</div>
          <h3>Centralized Quality</h3>
          <p>
            Curated question banks and automated evaluation ensure candidates are tested on real
            engineering competencies.
          </p>
        </div>
        <div className="feature-card">
          <div className="feature-icon">✓</div>
          <h3>Verified Merit</h3>
          <p>
            Candidates showcase actual domain ability through verifiable MCQ rounds, building
            confidence for both applicants and employers.
          </p>
        </div>
      </div>

      <div style={{ marginTop: "48px" }}>
        <button className="primary-button" onClick={() => onNavigate("/explore-jobs")}>
          Explore All Opportunities →
        </button>
      </div>
    </section>
  );
}

export function Recruiters({ onNavigate }) {
  return (
    <section className="simple-page">
      <span className="eyebrow">For Recruiters</span>
      <h1>
        Meet the talent behind the <em>potential.</em>
      </h1>
      <p>
        Publish roles, understand applicants, and build stronger teams with practical matching
        intelligence and automated Round-1 assessments.
      </p>

      <div className="feature-grid" style={{ marginTop: "40px" }}>
        <div className="feature-card">
          <div className="feature-icon">＋</div>
          <h3>Targeted Job Publishing</h3>
          <p>
            Define compensation ranges, work modes, required tech stacks, and deadline dates in
            minutes.
          </p>
        </div>
        <div className="feature-card">
          <div className="feature-icon">✎</div>
          <h3>Dynamic Assessment Creation</h3>
          <p>
            Select from Python, Java, React, SQL, Algorithms, and more. Generate 20 randomized MCQs
            with customized difficulty distributions.
          </p>
        </div>
        <div className="feature-card">
          <div className="feature-icon">✓</div>
          <h3>Automated Grading & Shortlisting</h3>
          <p>
            Attempts are scored instantaneously on submission. Shortlist cleared candidates with
            one-click workflow updates.
          </p>
        </div>
      </div>

      <div className="cta-section" style={{ marginTop: "56px", marginInline: 0 }}>
        <div>
          <span className="eyebrow">Join SkillSphere as an Employer</span>
          <h2>Ready to streamline your hiring pipeline?</h2>
        </div>
        <div className="hero-actions">
          <button className="primary-button" onClick={() => onNavigate("/register")}>
            Register as Recruiter →
          </button>
          <button className="secondary-button" onClick={() => onNavigate("/login")}>
            Sign In →
          </button>
        </div>
      </div>
    </section>
  );
}
