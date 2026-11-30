import { useEffect, useState } from "react";
import { API_URL, api } from "../../lib/api";

const blank = {
  company_name: "", website: "", industry: "", company_size: "", location: "",
  description: "", founded_year: "", company_email: "", contact_number: "",
  social_links: { linkedin: "", facebook: "", instagram: "", x: "" }, logo_url: "",
};
const imageUrl = path => path?.startsWith("/") ? `${API_URL}${path}` : path;
const formValues = company => ({
  ...blank, ...(company || {}), founded_year: company?.founded_year || "",
  social_links: { ...blank.social_links, ...(company?.social_links || {}) },
});

export function Company() {
  const [company, setCompany] = useState(undefined);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState(blank);
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [activating, setActivating] = useState(false);

  async function loadCompany() {
    try {
      const profile = await api("/api/companies/me");
      setCompany(profile);
      setForm(formValues(profile));
      setEditing(!profile);
      setError("");
    } catch (err) {
      setError(err.message);
      setCompany(null);
      setEditing(true);
    }
  }

  useEffect(() => { loadCompany(); }, []);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  function beginEdit() {
    setForm(formValues(company));
    setFile(null);
    setPreview("");
    setError("");
    setMessage("");
    setEditing(true);
  }

  function cancelEdit() {
    setForm(formValues(company));
    setFile(null);
    setPreview("");
    setError("");
    setEditing(false);
  }

  function update(key, value) {
    setForm(current => ({ ...current, [key]: value }));
  }

  function chooseLogo(event) {
    const selected = event.target.files?.[0];
    setError("");
    setMessage("");
    if (!selected) return;
    if (!/^image\/(png|jpeg|webp)$/.test(selected.type) || selected.size > 2 * 1024 * 1024) {
      setFile(null);
      setPreview("");
      event.target.value = "";
      setError("Choose a PNG, JPEG, or WebP image up to 2 MB.");
      return;
    }
    if (preview) URL.revokeObjectURL(preview);
    setFile(selected);
    setPreview(URL.createObjectURL(selected));
  }

  async function save(event) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const payload = {
        ...form,
        founded_year: form.founded_year ? Number(form.founded_year) : null,
        social_links: Object.fromEntries(Object.entries(form.social_links).filter(([, value]) => value.trim())),
      };
      const saved = await api("/api/companies/me", { method: "PUT", body: JSON.stringify(payload) });
      if (file) {
        const data = new FormData();
        data.append("file", file);
        await api("/api/companies/logo", { method: "POST", body: data });
      }
      await loadCompany();
      setFile(null);
      setPreview("");
      setEditing(false);
      setMessage(`${saved.company_name} profile saved.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  async function activateCompany() {
    if (!company?.id) return;
    setActivating(true);
    setError("");
    try {
      await api(`/api/companies/${company.id}/status`, { method: "PATCH", body: JSON.stringify({ status: "active" }) });
      await loadCompany();
      setMessage("Company profile is active and can be used for job postings.");
    } catch (err) {
      setError(err.message);
    } finally {
      setActivating(false);
    }
  }

  if (company === undefined) return <section className="dashboard-page"><p className="loading">Loading company profile…</p></section>;

  return <section className="dashboard-page recruiter-form-page company-profiles-page">
    <div className="company-profiles-heading">
      <div><span className="eyebrow">Recruiter workspace</span><h1>Company <em>profile.</em></h1><p className="muted page-intro">Manage the company information shown with your job postings.</p></div>
      {company && !editing && <div className="company-card-actions">{company.status === "paused" && <button className="primary-button" onClick={activateCompany} disabled={activating}>{activating ? "Activating…" : "Activate profile"}</button>}<button className="secondary-button" onClick={beginEdit}>Edit Company Profile</button></div>}
    </div>
    {error && <div className="error-box" role="alert">{error}</div>}
    {message && <div className="success-box" role="status">{message}</div>}

    {editing ? <form className="profile-form company-profile-form" onSubmit={save}>
      <div className="company-editor-heading"><div><span className="eyebrow">Company details</span><h2>{company ? form.company_name || "Edit company profile" : "Create your company profile"}</h2></div>{company && <button type="button" className="secondary-button" onClick={cancelEdit}>Cancel</button>}</div>
      <section className="company-logo-editor"><div className="company-logo-preview">{preview || form.logo_url ? <img src={preview || imageUrl(form.logo_url)} alt="Company logo preview"/> : <span>{form.company_name?.[0] || "◇"}</span>}</div><div><strong>Company logo</strong><p className="muted">PNG, JPEG, or WebP · maximum 2 MB.</p><label className="secondary-button logo-file-label">Choose logo<input type="file" accept="image/png,image/jpeg,image/webp" onChange={chooseLogo}/></label></div></section>
      <div className="form-grid"><label>Company name *<input required maxLength="160" value={form.company_name || ""} onChange={e => update("company_name", e.target.value)}/></label><label>Website<input type="url" maxLength="300" placeholder="https://company.com" value={form.website || ""} onChange={e => update("website", e.target.value)}/></label><label>Industry<input maxLength="120" value={form.industry || ""} onChange={e => update("industry", e.target.value)}/></label><label>Company size<select value={form.company_size || ""} onChange={e => update("company_size", e.target.value)}><option value="">Select company size</option><option>1–10 employees</option><option>11–50 employees</option><option>51–200 employees</option><option>201–500 employees</option><option>501–1,000 employees</option><option>1,001+ employees</option></select></label><label>Company location<input maxLength="160" value={form.location || ""} onChange={e => update("location", e.target.value)}/></label><label>Founded year<input type="number" min="1800" max={new Date().getFullYear()} value={form.founded_year || ""} onChange={e => update("founded_year", e.target.value)}/></label><label>Company email<input type="email" maxLength="254" value={form.company_email || ""} onChange={e => update("company_email", e.target.value)}/></label><label>Contact number<input type="tel" maxLength="40" value={form.contact_number || ""} onChange={e => update("contact_number", e.target.value)}/></label></div>
      <label>Company description<textarea rows="6" maxLength="5000" value={form.description || ""} onChange={e => update("description", e.target.value)}/></label>
      <div className="company-social-section"><h3>Social links</h3><div className="form-grid">{["linkedin", "facebook", "instagram", "x"].map(key => <label key={key}>{key === "x" ? "X / Twitter" : key[0].toUpperCase() + key.slice(1)}<input type="url" placeholder="https://" value={form.social_links?.[key] || ""} onChange={e => setForm(current => ({ ...current, social_links: { ...current.social_links, [key]: e.target.value } }))}/></label>)}</div></div>
      <button className="primary-button" disabled={saving}>{saving ? "Saving company profile…" : "Save Company Profile →"}</button>
    </form> : company ? <article className="company-profile-card">
      <div className="company-card-heading"><div className="company-card-logo">{company.logo_url ? <img src={imageUrl(company.logo_url)} alt={`${company.company_name} logo`}/> : <span>{company.company_name?.[0] || "C"}</span>}</div></div>
      <h2>{company.company_name}</h2><p className="muted">{[company.industry, company.location].filter(Boolean).join(" · ") || "Industry and location not provided"}</p>
      <div className="company-card-facts"><span><strong>Website</strong>{company.website || "Not provided"}</span><span><strong>Company size</strong>{company.company_size || "Not provided"}</span><span><strong>Contact</strong>{company.company_email || company.contact_number || "Not provided"}</span></div>
      <details className="company-card-details"><summary>View profile details</summary><p>{company.description || "No company description provided."}</p>{company.founded_year && <p>Founded {company.founded_year}</p>}<div>{Object.entries(company.social_links || {}).filter(([, value]) => value).map(([name, value]) => <a key={name} href={value} target="_blank" rel="noreferrer">{name === "x" ? "X / Twitter" : name}</a>)}</div></details>
    </article> : null}
  </section>;
}

export default Company;
