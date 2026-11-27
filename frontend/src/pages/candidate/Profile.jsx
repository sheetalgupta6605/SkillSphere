import { useEffect, useMemo, useState } from "react";
import { api } from "../../lib/api";
import { ConfirmDialog, LoadingIndicator, StatusMessage } from "../../components/ui";
import { formatEducationItem, formatEducationBulletLine } from "../../lib/education";

function normalizeSkill(s) {
  if (s == null) return "";
  if (typeof s === "string") return s.trim();
  if (typeof s === "object") return (s.name || s.skill || s.title || s.label || "").trim();
  return String(s).trim();
}

function normalizeUrl(val) {
  if (!val || typeof val !== "string") return null;
  const trimmed = val.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

const blankEducation = { degree: "", institution: "", field_of_study: "", start_year: null, end_year: null, currently_studying: false, score: "" };
const blankExperience = { job_title: "", company: "", employment_type: "Full-time", location: "", start_date: "", end_date: "", currently_working: false, description: "" };
const blankProject = { name: "", role: "", description: "", technologies: [], responsibilities: [], project_link: "", github_link: "" };
const profileListText = values => (Array.isArray(values) ? values : []).map(value => typeof value === "string" ? value : value?.name || value?.title || value?.certificate || value?.skill || JSON.stringify(value)).join("\n");

function parseCandidateEducation(rawList) {
  const cleanEdu = [];
  const leakedCerts = [];
  const leakedSoft = [];

  const items = Array.isArray(rawList) ? rawList : rawList ? [rawList] : [];
  for (const item of items) {
    if (typeof item === "object" && item !== null && !String(item.degree || "").includes("CERTIF") && !String(item.degree || "").includes("SOFT SKILL")) {
      cleanEdu.push(item);
      continue;
    }
    const text = typeof item === "string" ? item : (item.degree || item.institution || "");
    if (!text) continue;

    const markerPattern = /(?:^|[,;|•▪◦‣\n])\s*(CERTIFICATIONS?|LICENSES?|SOFT\s+SKILLS?|PROJECTS?)\s*([,:|–—-]\s*|$)/i;
    const parts = text.split(markerPattern);
    const eduPart = (parts[0] || "").trim().replace(/^[,;|–—-\s]+|[,;|–—-\s]+$/g, "");
    if (eduPart) {
      const qualifications = eduPart.split(/,\s*(?=[A-Z0-9][^,|]{2,80}\s*\|)/);
      for (const q of qualifications) {
        if (!q.trim()) continue;
        const pipeParts = q.split(/\s*\|\s*/);
        if (pipeParts.length >= 2) {
          const institution = pipeParts[0].trim();
          const degree = pipeParts[1].trim();
          const yearsStr = pipeParts[2] || "";
          const score = pipeParts[3] || "";
          const yearMatch = yearsStr.match(/(\d{4})\s*[–—\-]\s*(\d{4}|Present)/i);
          cleanEdu.push({
            ...blankEducation,
            institution,
            degree,
            start_year: yearMatch ? parseInt(yearMatch[1], 10) : null,
            end_year: yearMatch && yearMatch[2].toLowerCase() !== "present" ? parseInt(yearMatch[2], 10) : null,
            currently_studying: Boolean(yearsStr.toLowerCase().includes("present") || yearsStr.toLowerCase().includes("current")),
            score: score.trim(),
          });
        } else {
          cleanEdu.push({ ...blankEducation, degree: q.trim(), institution: "Not provided" });
        }
      }
    }

    let i = 1;
    while (i < parts.length) {
      const header = (parts[i] || "").toUpperCase();
      const content = (parts[i + 2] || "").trim().replace(/^[,;|–—-\s]+|[,;|–—-\s]+$/g, "");
      if (header.includes("CERTIF") || header.includes("LICEN")) {
        const certItems = content.split(/,\s*(?=[A-Z0-9][^,–—|-]{2,80}\s*[–—|])|\n+/);
        for (const c of certItems) {
          const cClean = c.trim().replace(/^[,;|–—-\s]+|[,;|–—-\s]+$/g, "");
          if (cClean) {
            if (cClean.includes(" | ") && !cClean.split(" | ")[0].includes("–")) {
              for (const sub of cClean.split(" | ")) {
                if (sub.trim()) leakedCerts.push(sub.trim());
              }
            } else {
              leakedCerts.push(cClean);
            }
          }
        }
      } else if (header.includes("SOFT")) {
        const softParts = content.split(/[,;|•▪◦‣\n]+/);
        for (const s of softParts) {
          const sClean = s.trim();
          if (sClean && sClean.length > 1) {
            leakedSoft.push(sClean);
          }
        }
      }
      i += 3;
    }
  }

  return { cleanEdu, leakedCerts, leakedSoft };
}

export function Profile() {
  const [profile, setProfile] = useState(null);
  const [skillsInput, setSkillsInput] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [pendingDelete, setPendingDelete] = useState(null);

  useEffect(() => {
    api("/api/candidates/me")
      .then((data) => {
        if (!data) return;
        const { cleanEdu, leakedCerts, leakedSoft } = parseCandidateEducation(data.education);
        const allCerts = Array.isArray(data.certifications) ? [...data.certifications] : [];
        for (const c of leakedCerts) { if (!allCerts.includes(c)) allCerts.push(c); }
        const allSoft = Array.isArray(data.soft_skills) ? [...data.soft_skills] : [];
        for (const s of leakedSoft) { if (!allSoft.includes(s)) allSoft.push(s); }
        setProfile({
          ...data,
          recruiter_discoverable: Boolean(data.recruiter_discoverable),
          resume_discoverable: data.resume_discoverable == null ? Boolean(data.recruiter_discoverable) : Boolean(data.resume_discoverable),
          skills: Array.isArray(data.skills)
            ? data.skills.map(normalizeSkill).filter(Boolean)
            : [],
          technical_skills: Array.isArray(data.technical_skills) ? data.technical_skills : [],
          soft_skills: allSoft,
          certifications: allCerts,
          internships: Array.isArray(data.internships) ? data.internships : [],
          education: cleanEdu,
          experience: Array.isArray(data.experience) ? data.experience.map(value => typeof value === "string" ? { ...blankExperience, job_title: value, company: "Not provided" } : value) : [],
          projects: Array.isArray(data.projects)
            ? data.projects.map((p) => ({
                ...(typeof p === "string" ? { ...blankProject, name: p } : p),
                technologies: Array.isArray(p?.technologies)
                  ? p.technologies.map(normalizeSkill).filter(Boolean)
                  : [],
                responsibilities: Array.isArray(p?.responsibilities) ? p.responsibilities : [],
              }))
            : [],
        });
      })
      .catch((err) => setError(err?.message || "Failed to load candidate profile."));
  }, []);

  const completion = useMemo(() => profile?.completion || null, [profile]);

  if (!profile) {
    return (
      <section className="dashboard-page">
        <LoadingIndicator label="Loading your profile…" />
        <StatusMessage>{error}</StatusMessage>
      </section>
    );
  }

  function update(key, value) {
    setProfile((current) => ({ ...current, [key]: value }));
    setMessage("");
  }

  function updateList(key, index, field, value) {
    setProfile((current) => ({
      ...current,
      [key]: (current[key] || []).map((entry, i) =>
        i === index ? { ...entry, [field]: value } : entry
      ),
    }));
    setMessage("");
  }

  function addList(key, blank) {
    update(key, [...(profile[key] || []), { ...blank }]);
  }

  function removeList() {
    const { key, index } = pendingDelete;
    update(key, (profile[key] || []).filter((_, i) => i !== index));
    setPendingDelete(null);
  }

  function addSkill(event) {
    if (event.key !== "Enter" && event.key !== ",") return;
    event.preventDefault();
    const skill = skillsInput.trim();
    if (!skill) return;
    const currentSkills = (profile.skills || []).map(normalizeSkill).filter(Boolean);
    if (!currentSkills.some((item) => item.toLowerCase() === skill.toLowerCase())) {
      update("skills", [...currentSkills, skill]);
    }
    setSkillsInput("");
  }

  function addProjectTechnology(index, event) {
    if (event.key !== "Enter" && event.key !== ",") return;
    event.preventDefault();
    const value = event.currentTarget.value.trim();
    if (!value) return;
    const current = (profile.projects?.[index]?.technologies || []).map(normalizeSkill).filter(Boolean);
    if (!current.some((item) => item.toLowerCase() === value.toLowerCase())) {
      updateList("projects", index, "technologies", [...current, value]);
    }
    event.currentTarget.value = "";
  }

  async function save(event) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const cleanEducation = (profile.education || [])
        .filter((entry) => entry && ((entry.degree || entry.qualification)?.trim() || (entry.institution || entry.college)?.trim()))
        .map((entry) => ({
          ...entry,
          degree: (entry.degree || entry.qualification || "").trim(),
          institution: (entry.institution || entry.college || "").trim(),
          field_of_study: (entry.field_of_study || "").trim(),
          start_year: entry.start_year ? Number(entry.start_year) : null,
          end_year: entry.end_year ? Number(entry.end_year) : (entry.graduation_year ? Number(entry.graduation_year) : null),
          score: (entry.score || "").trim(),
        }));

      const cleanExperience = (profile.experience || [])
        .filter((entry) => entry && ((entry.job_title || "")?.trim() || (entry.company || entry.company_name || "")?.trim()))
        .map((entry) => ({
          ...entry,
          job_title: (entry.job_title || "").trim(),
          company: (entry.company || entry.company_name || "").trim(),
          employment_type: entry.employment_type || "Full-time",
          location: (entry.location || "").trim(),
          start_date: (entry.start_date || "").trim(),
          end_date: entry.currently_working ? "" : (entry.end_date || "").trim(),
          description: (entry.description || "").trim(),
        }));

      const cleanProjects = (profile.projects || [])
        .filter((entry) => entry && (entry.name || entry.project_name)?.trim())
        .map((entry) => ({
          ...entry,
          name: (entry.name || entry.project_name || "").trim(),
          role: (entry.role || "").trim(),
          description: (entry.description || "").trim(),
          technologies: (entry.technologies || []).map(normalizeSkill).filter(Boolean),
          responsibilities: (entry.responsibilities || []).map(value => String(value || "").trim()).filter(Boolean),
          project_link: normalizeUrl(entry.project_link),
          github_link: normalizeUrl(entry.github_link),
        }));

      const cleanSkills = (profile.skills || []).map(normalizeSkill).filter(Boolean);
      const cleanTextList = key => (profile[key] || []).map(value => typeof value === "string" ? value.trim() : value).filter(value => typeof value !== "string" || value);

      const payload = {
        ...profile,
        email: undefined,
        completion: undefined,
        id: undefined,
        education: cleanEducation,
        experience: cleanExperience,
        projects: cleanProjects,
        skills: cleanSkills,
        technical_skills: cleanTextList("technical_skills"),
        soft_skills: cleanTextList("soft_skills"),
        certifications: cleanTextList("certifications"),
        internships: cleanTextList("internships"),
        linkedin: normalizeUrl(profile.linkedin),
        github: normalizeUrl(profile.github),
        portfolio: normalizeUrl(profile.portfolio),
        profile_photo: normalizeUrl(profile.profile_photo),
        recruiter_discoverable: true,
        resume_discoverable: true,
      };

      const saved = await api("/api/candidates/me", {
        method: "PUT",
        body: JSON.stringify(payload),
      });

      setProfile(saved);
      setMessage("Your profile was saved.");
    } catch (err) {
      setError(err?.message || (typeof err === "string" ? err : "Failed to save profile."));
    } finally {
      setSaving(false);
    }
  }

  const fields = completion?.sections || {};

  return (
    <section className="dashboard-page candidate-form-page">
      <span className="eyebrow">Candidate profile</span>
      <h1>Tell your <em>story.</em></h1>
      <p className="muted page-intro">
        Manage your details, experience, skills, and projects. Your updates are saved to your candidate profile.
      </p>

      <section className="editor-block" aria-label="Profile completion">
        <div className="section-heading">
          <div>
            <span className="eyebrow">Profile completion</span>
            <h2>{completion?.percentage ?? 0}% complete</h2>
          </div>
        </div>
        <div className="progress-track" role="progressbar" aria-valuenow={completion?.percentage ?? 0} aria-valuemin="0" aria-valuemax="100">
          <span style={{ width: `${completion?.percentage ?? 0}%` }} />
        </div>
        <p className="muted panel-copy">Complete the marked sections to strengthen your profile.</p>
        <div className="chip-list">
          {Object.entries(fields)
            .filter(([, complete]) => !complete)
            .map(([label]) => (
              <span className="skill-chip" key={label}>{label} needed</span>
            ))}
          {!Object.values(fields).some((value) => !value) && (
            <span className="muted">All required sections are complete.</span>
          )}
        </div>
      </section>

      {/* Side-by-Side Skills and Education Reference Summary */}
      {Boolean((profile.technical_skills?.length || profile.skills?.length) || profile.education?.length) && (
        <section className="dashboard-panel profile-overview-card" aria-label="Profile and experience overview">
          <div className="profile-info-header">
            <span className="eyebrow candidate-info-eyebrow">CANDIDATE INFORMATION</span>
            <h3 className="profile-experience-heading">Profile and experience</h3>
          </div>
          <div className="profile-side-by-side-grid">
            <div className="profile-side-col skills-col">
              <h4 className="compact-side-heading">Skills</h4>
              <p className="skills-inline-text">
                {(profile.technical_skills?.length ? profile.technical_skills : profile.skills || []).map(normalizeSkill).filter(Boolean).join(", ") || "Not provided"}
              </p>
            </div>
            <div className="profile-side-col education-col">
              <h4 className="compact-side-heading">Education</h4>
              {profile.education?.length > 0 ? (
                <ul className="education-bullet-list">
                  {profile.education.map((edu, index) => {
                    const bulletText = formatEducationBulletLine(edu);
                    if (!bulletText) return null;
                    return (
                      <li key={`edu-sum-${index}`} className="education-bullet-item">
                        <span className="bullet-dot">•</span>
                        <span className="bullet-text">{bulletText}</span>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="muted">Not provided</p>
              )}
            </div>
          </div>
        </section>
      )}

      <form className="profile-form" onSubmit={save}>
        <section className="editor-block">
          <div className="section-heading">
            <div>
              <span className="eyebrow">Personal information</span>
              <h2>How to reach you</h2>
            </div>
          </div>
          <div className="form-grid">
            <label>
              Full name
              <input
                required
                maxLength="120"
                value={profile.full_name || ""}
                onChange={(e) => update("full_name", e.target.value)}
              />
            </label>
            <label>
              Email address
              <input type="email" value={profile.email || ""} disabled />
            </label>
            <label>
              Phone number
              <input
                type="tel"
                maxLength="30"
                value={profile.phone || ""}
                onChange={(e) => update("phone", e.target.value)}
              />
            </label>
            <label>
              Date of birth (optional)
              <input
                type="date"
                value={profile.date_of_birth || ""}
                onChange={(e) => update("date_of_birth", e.target.value)}
              />
            </label>
            <label>
              Gender (optional)
              <select
                value={profile.gender || ""}
                onChange={(e) => update("gender", e.target.value)}
              >
                <option value="">Prefer not to say</option>
                <option>Female</option>
                <option>Male</option>
                <option>Non-binary</option>
                <option>Other</option>
              </select>
            </label>
            <label>
              Location
              <input
                maxLength="120"
                value={profile.location || ""}
                onChange={(e) => update("location", e.target.value)}
                placeholder="e.g. Bengaluru"
              />
            </label>
            <label>
              City
              <input
                maxLength="100"
                value={profile.city || ""}
                onChange={(e) => update("city", e.target.value)}
              />
            </label>
            <label>
              State
              <input
                maxLength="100"
                value={profile.state || ""}
                onChange={(e) => update("state", e.target.value)}
              />
            </label>
            <label>
              Country
              <input
                maxLength="100"
                value={profile.country || ""}
                onChange={(e) => update("country", e.target.value)}
              />
            </label>
          </div>
          <label>
            Address
            <textarea
              rows="2"
              maxLength="300"
              value={profile.address || ""}
              onChange={(e) => update("address", e.target.value)}
            />
          </label>
        </section>

       <section className="editor-block">
  <div className="section-heading">
    <div>
      <span className="eyebrow">Professional information</span>
      <h2>Your direction</h2>
    </div>
  </div>

  <label>
    Professional headline
    <input
      maxLength="160"
      value={profile.headline || ""}
      onChange={(e) => update("headline", e.target.value)}
      placeholder="e.g. Aspiring Software Developer"
    />
  </label>

  <label>
    About me / career objective
    <textarea
      rows="5"
      maxLength="3000"
      value={profile.summary || ""}
      onChange={(e) => update("summary", e.target.value)}
      placeholder="Write a short introduction about your skills, interests, career goals, and experience..."
    />
  </label>

  <div className="form-grid">
    <label>
      Current job title (optional)
      <input
        maxLength="120"
        value={profile.current_job_title || ""}
        onChange={(e) => update("current_job_title", e.target.value)}
        placeholder="e.g. Fresher | Aspiring Software Developer"
      />
    </label>

    <label>
      Total experience (optional)
      <input
        maxLength="40"
        value={profile.total_experience || ""}
        onChange={(e) => update("total_experience", e.target.value)}
        placeholder="e.g. 0 Years (Fresher)"
      />
    </label>

    <label>
      Employment status
      <select
        value={profile.employment_status || ""}
        onChange={(e) => update("employment_status", e.target.value)}
      >
        <option value="">Choose status</option>
        <option>Employed</option>
        <option>Unemployed</option>
        <option>Freelance</option>
        <option>Student</option>
        <option>Open to work</option>
      </select>
    </label>
  </div>
</section>

        <section className="editor-block">
          <div className="section-heading">
            <div>
              <span className="eyebrow">Skills</span>
              <h2>Technical skills and soft skills</h2>
            </div>
          </div>
          <div className="form-grid profile-extracted-skill-fields">
            <label>Technical skills<textarea rows="3" value={profileListText(profile.technical_skills)} placeholder="Not provided" onChange={event => update("technical_skills", event.target.value.split("\n").map(value => value.trim()).filter(Boolean))}/></label>
            <label>Soft skills<textarea rows="3" value={profileListText(profile.soft_skills)} placeholder="Not provided" onChange={event => update("soft_skills", event.target.value.split("\n").map(value => value.trim()).filter(Boolean))}/></label>
          </div>
        </section>

        <section className="editor-block">
          <div className="section-heading"><div><span className="eyebrow">Credentials</span><h2>Certifications and internships</h2></div></div>
          <div className="form-grid">
            <label>Certifications<textarea rows="4" value={profileListText(profile.certifications)} placeholder="Not provided · one item per line" onChange={event => update("certifications", event.target.value.split("\n").map(value => value.trim()).filter(Boolean))}/></label>
            <label>Internships<textarea rows="4" value={profileListText(profile.internships)} placeholder="Not provided · one item per line" onChange={event => update("internships", event.target.value.split("\n").map(value => value.trim()).filter(Boolean))}/></label>
          </div>
        </section>

        <section className="editor-block">
          <div className="section-heading">
            <div>
              <span className="eyebrow">Education</span>
              <h2>Learning journey</h2>
            </div>
            <button
              type="button"
              className="secondary-button small-action"
              onClick={() => addList("education", blankEducation)}
            >
              + Add education
            </button>
          </div>

          {/* Clean Resume-Style Education Preview */}
          {profile.education?.length > 0 && (
            <div className="education-resume-preview-box">
              <span className="education-preview-label">Saved Qualifications</span>
              <ul className="education-bullet-list">
                {profile.education.map((entry, index) => {
                  const bulletText = formatEducationBulletLine(entry);
                  if (!bulletText) return null;
                  return (
                    <li key={`edu-preview-${index}`} className="education-bullet-item">
                      <span className="bullet-dot">•</span>
                      <span className="bullet-text">{bulletText}</span>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {(profile.education || []).map((entry, index) => {
            const formatted = formatEducationItem(entry);
            return (
              <div className="repeat-card" key={entry.id || index}>
                {formatted && (
                  <div className="repeat-card-resume-summary">
                    <p className="education-resume-record">
                      <strong className="education-resume-institution">{formatted.institution}</strong>
                      {formatted.details && (
                        <>
                          <span className="education-resume-sep"> — </span>
                          <span className="education-resume-details">{formatted.details}</span>
                        </>
                      )}
                    </p>
                  </div>
                )}
                <div className="form-grid">
                  <label>
                    Degree
                    <input
                      required
                      maxLength="120"
                      value={entry.degree || entry.qualification || ""}
                      onChange={(e) => updateList("education", index, "degree", e.target.value)}
                    />
                  </label>
                  <label>
                    Institution
                    <input
                      required
                      maxLength="160"
                      value={entry.institution || entry.college || ""}
                      onChange={(e) => updateList("education", index, "institution", e.target.value)}
                    />
                  </label>
                  <label>
                    Field of study
                    <input
                      maxLength="120"
                      value={entry.field_of_study || ""}
                      onChange={(e) => updateList("education", index, "field_of_study", e.target.value)}
                    />
                  </label>
                  <label>
                    Start year
                    <input
                      type="number"
                      min="1950"
                      max="2100"
                      value={entry.start_year ?? ""}
                      onChange={(e) =>
                        updateList(
                          "education",
                          index,
                          "start_year",
                          e.target.value ? Number(e.target.value) : null
                        )
                      }
                    />
                  </label>
                  <label>
                    End year
                    <input
                      type="number"
                      min="1950"
                      max="2100"
                      disabled={entry.currently_studying}
                      value={entry.end_year ?? entry.graduation_year ?? ""}
                      onChange={(e) =>
                        updateList(
                          "education",
                          index,
                          "end_year",
                          e.target.value ? Number(e.target.value) : null
                        )
                      }
                    />
                  </label>
                  <label>
                    Grade / CGPA (optional)
                    <input
                      maxLength="40"
                      value={entry.score || ""}
                      onChange={(e) => updateList("education", index, "score", e.target.value)}
                    />
                  </label>
                </div>
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={Boolean(entry.currently_studying)}
                    onChange={(e) =>
                      updateList("education", index, "currently_studying", e.target.checked)
                    }
                  />{" "}
                  Currently studying
                </label>
                <button
                  type="button"
                  className="text-button danger-text"
                  onClick={() =>
                    setPendingDelete({ key: "education", index, label: "education record" })
                  }
                >
                  Remove education
                </button>
              </div>
            );
          })}
          {!profile.education?.length && <p className="muted">No education added yet.</p>}
        </section>

        <section className="editor-block">
          <div className="section-heading">
            <div>
              <span className="eyebrow">Work experience</span>
              <h2>Where you’ve worked</h2>
            </div>
            <button
              type="button"
              className="secondary-button small-action"
              onClick={() => addList("experience", blankExperience)}
            >
              + Add experience
            </button>
          </div>
          {(profile.experience || []).map((entry, index) => (
            <div className="repeat-card" key={entry.id || index}>
              <div className="form-grid">
                <label>
                  Job title
                  <input
                    required
                    maxLength="120"
                    value={entry.job_title || ""}
                    onChange={(e) => updateList("experience", index, "job_title", e.target.value)}
                  />
                </label>
                <label>
                  Company
                  <input
                    required
                    maxLength="160"
                    value={entry.company || entry.company_name || ""}
                    onChange={(e) => updateList("experience", index, "company", e.target.value)}
                  />
                </label>
                <label>
                  Employment type
                  <select
                    value={entry.employment_type || "Full-time"}
                    onChange={(e) =>
                      updateList("experience", index, "employment_type", e.target.value)
                    }
                  >
                    <option>Full-time</option>
                    <option>Part-time</option>
                    <option>Contract</option>
                    <option>Internship</option>
                    <option>Freelance</option>
                  </select>
                </label>
                <label>
                  Location
                  <input
                    maxLength="120"
                    value={entry.location || ""}
                    onChange={(e) => updateList("experience", index, "location", e.target.value)}
                  />
                </label>
                <label>
                  Start date
                  <input
                    required
                    type="date"
                    value={entry.start_date || ""}
                    onChange={(e) => updateList("experience", index, "start_date", e.target.value)}
                  />
                </label>
                <label>
                  End date
                  <input
                    type="date"
                    disabled={entry.currently_working}
                    value={entry.end_date || ""}
                    onChange={(e) => updateList("experience", index, "end_date", e.target.value)}
                  />
                </label>
              </div>
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={Boolean(entry.currently_working)}
                  onChange={(e) =>
                    updateList("experience", index, "currently_working", e.target.checked)
                  }
                />{" "}
                Currently working here
              </label>
              <label>
                Description
                <textarea
                  rows="3"
                  maxLength="3000"
                  value={entry.description || ""}
                  onChange={(e) => updateList("experience", index, "description", e.target.value)}
                />
              </label>
              <button
                type="button"
                className="text-button danger-text"
                onClick={() =>
                  setPendingDelete({ key: "experience", index, label: "work experience record" })
                }
              >
                Remove experience
              </button>
            </div>
          ))}
          {!profile.experience?.length && <p className="muted">No work experience added yet.</p>}
        </section>

        <section className="editor-block">
          <div className="section-heading">
            <div>
              <span className="eyebrow">Projects</span>
              <h2>Work you can show</h2>
            </div>
            <button
              type="button"
              className="secondary-button small-action"
              onClick={() => addList("projects", blankProject)}
            >
              + Add project
            </button>
          </div>
          {(profile.projects || []).map((entry, index) => (
            <div className="repeat-card" key={entry.id || index}>
              <label>
                Project name
                <input
                  required
                  maxLength="140"
                  value={entry.name || entry.project_name || ""}
                  onChange={(e) => updateList("projects", index, "name", e.target.value)}
                />
              </label>
              <label>
                Role
                <input
                  maxLength="120"
                  value={entry.role || ""}
                  onChange={(e) => updateList("projects", index, "role", e.target.value)}
                />
              </label>
              <label>
                Description
                <textarea
                  rows="3"
                  maxLength="3000"
                  value={entry.description || ""}
                  onChange={(e) => updateList("projects", index, "description", e.target.value)}
                />
              </label>
              <label>
                Responsibilities
                <textarea
                  rows="3"
                  value={(entry.responsibilities || []).join("\n")}
                  placeholder="One responsibility per line"
                  onChange={(e) => updateList("projects", index, "responsibilities", e.target.value.split("\n").map(value => value.trim()).filter(Boolean))}
                />
              </label>
              <label>
                Technologies
                <input
                  placeholder="Add a technology, press Enter"
                  onKeyDown={(e) => addProjectTechnology(index, e)}
                />
              </label>
              <div className="chip-list">
                {(entry.technologies || []).map((rawTech, techIdx) => {
                  const tech = normalizeSkill(rawTech);
                  if (!tech) return null;
                  return (
                    <button
                      type="button"
                      className="skill-chip"
                      key={`${tech}-${techIdx}`}
                      onClick={() =>
                        updateList(
                          "projects",
                          index,
                          "technologies",
                          (entry.technologies || []).filter((_, i) => i !== techIdx)
                        )
                      }
                    >
                      {tech} ×
                    </button>
                  );
                })}
              </div>
              <div className="form-grid">
                <label>
                  Project link
                  <input
                    type="url"
                    placeholder="https://…"
                    value={entry.project_link || ""}
                    onChange={(e) => updateList("projects", index, "project_link", e.target.value)}
                  />
                </label>
                <label>
                  GitHub link
                  <input
                    type="url"
                    placeholder="https://github.com/…"
                    value={entry.github_link || ""}
                    onChange={(e) => updateList("projects", index, "github_link", e.target.value)}
                  />
                </label>
              </div>
              <button
                type="button"
                className="text-button danger-text"
                onClick={() =>
                  setPendingDelete({ key: "projects", index, label: "project" })
                }
              >
                Remove project
              </button>
            </div>
          ))}
          {!profile.projects?.length && <p className="muted">No projects added yet.</p>}
        </section>

        <section className="editor-block">
          <div className="section-heading">
            <div>
              <span className="eyebrow">Social and portfolio links</span>
              <h2>Find you online</h2>
            </div>
          </div>
          <div className="form-grid">
            <label>
              LinkedIn
              <input
                type="url"
                placeholder="https://linkedin.com/in/…"
                value={profile.linkedin || ""}
                onChange={(e) => update("linkedin", e.target.value)}
              />
            </label>
            <label>
              GitHub
              <input
                type="url"
                placeholder="https://github.com/…"
                value={profile.github || ""}
                onChange={(e) => update("github", e.target.value)}
              />
            </label>
            <label>
              Portfolio website
              <input
                type="url"
                placeholder="https://…"
                value={profile.portfolio || ""}
                onChange={(e) => update("portfolio", e.target.value)}
              />
            </label>
          </div>
        </section>

        <StatusMessage>{error}</StatusMessage>
        <StatusMessage tone="success">{message}</StatusMessage>
        <button className="primary-button" disabled={saving}>
          {saving ? "Saving…" : "Save profile →"}
        </button>
      </form>

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title="Remove this item?"
        message={`This ${pendingDelete?.label || "item"} will be removed from the form. Save your profile to make the change permanent.`}
        confirmLabel="Remove"
        onCancel={() => setPendingDelete(null)}
        onConfirm={removeList}
      />
    </section>
  );
}

export default Profile;
