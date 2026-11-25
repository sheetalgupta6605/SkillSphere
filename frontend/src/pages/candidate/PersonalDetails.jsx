import { useEffect, useState } from "react";
import { api, API_URL } from "../../lib/api";
import { useAuth } from "../../context/AuthContext";

const emptyProfile = { date_of_birth: "", gender: "", location: "", address: "", linkedin: "", github: "", portfolio: "" };
const pictureUrl = (path) => path?.startsWith("/") ? `${API_URL}${path}` : path;

export function PersonalDetails({ user }) {
  const { setUser } = useAuth();
  const [form, setForm] = useState({ ...emptyProfile, full_name: user?.full_name || "", email: user?.email || "", phone: user?.phone || "", profile_picture: user?.profile_picture || "" });
  const [professionalForm, setProfessionalForm] = useState({ designation: "", company_name: "", publicly_visible: false });
  const [pictureFile, setPictureFile] = useState(null);
  const [picturePreview, setPicturePreview] = useState("");
  const [state, setState] = useState({ loading: true, saving: false, error: "", message: "" });
  const [professionalState, setProfessionalState] = useState({ saving: false, error: "", message: "" });
  const readOnly = user?.role === "admin";
  const isCandidate = user?.role === "candidate";
  const isRecruiter = user?.role === "recruiter";

  useEffect(() => {
    let alive = true;
    Promise.all([
      api("/api/auth/account"),
      isCandidate ? api("/api/candidates/profile") : Promise.resolve(null),
      isRecruiter ? api("/api/recruiter/profile") : Promise.resolve(null),
    ])
      .then(([account, profile, recruiterProfile]) => {
        if (alive) setForm(current => ({ ...current, ...(profile || {}), ...account, phone: account.phone || profile?.phone || "" }));
        if (alive && recruiterProfile) setProfessionalForm({ designation: recruiterProfile.designation || "", company_name: recruiterProfile.company_name || "", publicly_visible: Boolean(recruiterProfile.publicly_visible) });
      })
      .catch(error => { if (alive) setState(current => ({ ...current, error: error?.message || "Failed to load account details." })); })
      .finally(() => { if (alive) setState(current => ({ ...current, loading: false })); });
    return () => { alive = false; };
  }, [isCandidate, isRecruiter]);

  useEffect(() => () => { if (picturePreview) URL.revokeObjectURL(picturePreview); }, [picturePreview]);
  function update(key, value) { setForm(current => ({ ...current, [key]: value })); }

  function choosePicture(event) {
    const selected = event.target.files?.[0];
    setState(current => ({ ...current, error: "", message: "" }));
    if (!selected) return;
    if (!/^image\/(png|jpeg|webp)$/.test(selected.type) || selected.size > 2 * 1024 * 1024) {
      event.target.value = "";
      setPictureFile(null);
      setPicturePreview("");
      setState(current => ({ ...current, error: "Choose a PNG, JPEG, or WebP image up to 2 MB." }));
      return;
    }
    if (picturePreview) URL.revokeObjectURL(picturePreview);
    setPictureFile(selected);
    setPicturePreview(URL.createObjectURL(selected));
  }

  async function save(event) {
    event.preventDefault();
    if (readOnly) return;
    setState({ loading: false, saving: true, error: "", message: "" });
    try {
      let profilePicture = form.profile_picture;
      if (pictureFile) {
        const body = new FormData();
        body.append("file", pictureFile);
        const uploaded = await api("/api/auth/profile-picture", { method: "POST", body });
        profilePicture = uploaded.profile_picture;
      }
      const account = await api("/api/auth/account", {
        method: "PUT",
        body: JSON.stringify({ full_name: form.full_name, email: form.email, phone: form.phone || null }),
      });
      if (isCandidate) {
        const { date_of_birth, gender, location, address, linkedin, github, portfolio } = form;
        await api("/api/candidates/profile", {
          method: "PUT",
          body: JSON.stringify({ date_of_birth, gender, location, address, linkedin, github, portfolio }),
        });
      }
      const updatedAccount = { ...account, profile_picture: profilePicture };
      setForm(current => ({ ...current, ...updatedAccount }));
      setUser(current => current ? { ...current, full_name: account.full_name, email: account.email, phone: account.phone, profile_picture: profilePicture } : current);
      setPictureFile(null);
      setPicturePreview("");
      setState({ loading: false, saving: false, error: "", message: "Account details saved successfully." });
    } catch (error) {
      setState({ loading: false, saving: false, error: error?.message || "Failed to save account details.", message: "" });
    }
  }

  async function saveProfessional(event) {
    event.preventDefault();
    setProfessionalState({ saving: true, error: "", message: "" });
    try {
      const updated = await api("/api/recruiter/profile", {
        method: "PUT",
        body: JSON.stringify({ designation: professionalForm.designation, publicly_visible: professionalForm.publicly_visible }),
      });
      setProfessionalForm(current => ({ ...current, ...updated }));
      setProfessionalState({ saving: false, error: "", message: "Recruiter profile saved." });
    } catch (error) {
      setProfessionalState({ saving: false, error: error?.message || "Failed to save recruiter profile.", message: "" });
    }
  }

  if (state.loading) return <section className="dashboard-page"><div className="loading">Loading account details…</div></section>;
  const heading = isRecruiter ? "Account and Privacy" : readOnly ? "Account details" : "Edit account details";
  const image = picturePreview || pictureUrl(form.profile_picture);
  return <section className="dashboard-page candidate-form-page account-details-page">
    <span className="eyebrow">{isRecruiter ? "Recruiter settings" : user?.role === "candidate" ? "Candidate account" : "Admin account"}</span>
    <h1>{heading}</h1>
    <p className="muted page-intro">{readOnly ? "Admin account details are available for viewing only." : isRecruiter ? "Update your personal account and professional recruiter profile." : "Manage the account details used to sign in and receive important updates."}</p>
    {state.error && <div className="error-box" role="alert">{state.error}</div>}
    {state.message && <div className="success-box" role="status">{state.message}</div>}
    <section className="account-settings-block">
      <span className="eyebrow">Personal account details</span>
      <form className="profile-form detail-form" onSubmit={save}>
      <section className="account-picture-editor">
        <div className="account-picture-preview">{image ? <img src={image} alt="Profile"/> : <span>{form.full_name?.[0]?.toUpperCase() || "U"}</span>}</div>
        <div><strong>Profile picture</strong><p className="muted">PNG, JPEG, or WebP · maximum 2 MB.</p>{!readOnly && <label className="secondary-button account-picture-picker">Choose picture<input type="file" accept="image/png,image/jpeg,image/webp" onChange={choosePicture}/></label>}</div>
      </section>
      <div className="form-grid">
        <label>Full name<input required minLength="2" maxLength="120" disabled={readOnly} value={form.full_name || ""} onChange={event => update("full_name", event.target.value)}/></label>
        <label>Email address<input type="email" required disabled={readOnly} value={form.email || ""} onChange={event => update("email", event.target.value)}/></label>
        <label>Phone number<input type="tel" maxLength="40" disabled={readOnly} value={form.phone || ""} onChange={event => update("phone", event.target.value)}/></label>
      </div>
      {isCandidate && <>
        <h2>Additional personal details</h2>
        <div className="form-grid">
          <label>Date of birth<input type="date" disabled={readOnly} value={form.date_of_birth || ""} onChange={event => update("date_of_birth", event.target.value)}/></label>
          <label>Gender <small>optional</small><select disabled={readOnly} value={form.gender || ""} onChange={event => update("gender", event.target.value)}><option value="">Prefer not to say</option><option>Female</option><option>Male</option><option>Non-binary</option></select></label>
          <label>Current location<input maxLength="120" disabled={readOnly} value={form.location || ""} onChange={event => update("location", event.target.value)}/></label>
        </div>
        <label>Address<textarea rows="3" disabled={readOnly} value={form.address || ""} onChange={event => update("address", event.target.value)}/></label>
        <div className="form-grid">
          <label>LinkedIn profile<input type="url" disabled={readOnly} placeholder="https://linkedin.com/in/…" value={form.linkedin || ""} onChange={event => update("linkedin", event.target.value)}/></label>
          <label>GitHub profile<input type="url" disabled={readOnly} placeholder="https://github.com/…" value={form.github || ""} onChange={event => update("github", event.target.value)}/></label>
          <label>Portfolio website<input type="url" disabled={readOnly} placeholder="https://…" value={form.portfolio || ""} onChange={event => update("portfolio", event.target.value)}/></label>
        </div>
      </>}
        {!readOnly && <button className="primary-button" disabled={state.saving}>{state.saving ? "Saving…" : "Save account details"}</button>}
      </form>
    </section>
    {isRecruiter && <section className="account-settings-block professional-profile-block">
      <span className="eyebrow">Professional recruiter profile</span>
      {professionalState.error && <div className="error-box" role="alert">{professionalState.error}</div>}
      {professionalState.message && <div className="success-box" role="status">{professionalState.message}</div>}
      <form className="profile-form detail-form" onSubmit={saveProfessional}>
        <div className="form-grid">
          <label>Designation<input maxLength="120" placeholder="e.g. Talent Acquisition Lead" value={professionalForm.designation} onChange={event => setProfessionalForm(current => ({ ...current, designation: event.target.value }))}/></label>
          <label>Linked company<input disabled value={professionalForm.company_name || "No company profile yet"}/></label>
        </div>
        <label className="checkbox-label recruiter-visibility-toggle"><input type="checkbox" checked={professionalForm.publicly_visible} onChange={event => setProfessionalForm(current => ({ ...current, publicly_visible: event.target.checked }))}/> Recruiter profile visibility: {professionalForm.publicly_visible ? "Public" : "Private"}</label>
        <button className="primary-button" disabled={professionalState.saving}>{professionalState.saving ? "Saving…" : "Save recruiter profile"}</button>
      </form>
    </section>}
  </section>;
}

export default PersonalDetails;
