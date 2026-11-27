/**
 * Formats an education record (object or string) into a clean, single-paragraph resume format:
 * **Institution** — Degree / Details | Years | Score
 */
export function formatEducationItem(item) {
  if (!item) return null;

  if (typeof item === "string") {
    const str = item.trim();
    if (!str) return null;

    // If already formatted with " — "
    if (str.includes(" — ")) {
      const parts = str.split(/\s*—\s*/);
      return {
        institution: parts[0].trim(),
        details: parts.slice(1).join(" — ").trim(),
      };
    }

    // If pipe-separated, e.g. "Rayat Bahra University, Punjab | B.Tech... | 2023–2027 | CGPA: 8.22 (Current)"
    if (str.includes(" | ")) {
      const parts = str.split(/\s*\|\s*/);
      return {
        institution: parts[0].trim(),
        details: parts.slice(1).join(" | ").trim(),
      };
    }

    // If middle-dot separated
    if (str.includes(" · ")) {
      const parts = str.split(/\s*·\s*/);
      return {
        institution: parts[0].trim(),
        details: parts.slice(1).join(" | ").trim(),
      };
    }

    return {
      institution: str,
      details: "",
    };
  }

  if (typeof item === "object") {
    const institution = (item.institution || item.college || item.school || item.university || "").trim();

    const degree = (item.degree || item.qualification || item.level || "").trim();
    const field = (item.field_of_study || item.field || item.major || item.board || "").trim();
    let credential = "";
    if (degree && field) {
      if (degree.toLowerCase().includes("in ") || field.toLowerCase().startsWith("in ")) {
        credential = `${degree}, ${field}`;
      } else if (field.toLowerCase().includes("board")) {
        credential = `${degree}, ${field}`;
      } else {
        credential = `${degree} in ${field}`;
      }
    } else {
      credential = degree || field;
    }

    let years = "";
    const start = item.start_year || item.start_date || "";
    const end = item.end_year || item.end_date || item.graduation_year || (item.currently_studying ? "Present" : "");
    if (start && end) {
      years = `${start}–${end}`;
    } else if (end) {
      years = `${end}`;
    } else if (start) {
      years = `${start}`;
    }

    let score = (item.score || item.grade || item.cgpa || item.percentage || "").trim();
    if (item.currently_studying && score && !score.toLowerCase().includes("current") && !score.toLowerCase().includes("present")) {
      score = `${score} (Current)`;
    } else if (item.currently_studying && !score && years && !years.toLowerCase().includes("present") && !years.toLowerCase().includes("current")) {
      years = `${years} (Current)`;
    }

    const details = [credential, years, score].filter(Boolean).join(" | ");

    return {
      institution: institution || (details ? "Education" : ""),
      details,
    };
  }

  return null;
}

/**
 * Formats an education record into a clean single bullet line:
 * Institution | Degree (Years) | Score / Grade
 */
export function formatEducationBulletLine(item) {
  if (!item) return "";
  if (typeof item === "string") {
    let s = item.trim();
    if (!s) return "";
    s = s.replace(/^[•▪\-\*]\s*/, "");
    if (s.includes(" — ")) {
      s = s.replace(/\s*—\s*/, " | ");
    }
    return s;
  }
  if (typeof item === "object") {
    const institution = (item.institution || item.college || item.school || item.university || "").trim();
    const degree = (item.degree || item.qualification || item.level || "").trim();
    const field = (item.field_of_study || item.field || item.major || item.board || "").trim();
    let credential = "";
    if (degree && field) {
      if (degree.toLowerCase().includes("in ") || field.toLowerCase().startsWith("in ")) {
        credential = `${degree}, ${field}`;
      } else if (field.toLowerCase().includes("board")) {
        credential = `${degree} | ${field}`;
      } else {
        credential = `${degree} in ${field}`;
      }
    } else {
      credential = degree || field;
    }

    let years = "";
    const start = item.start_year || item.start_date || "";
    const end = item.end_year || item.end_date || item.graduation_year || (item.currently_studying ? "Present" : "");
    if (start && end) {
      years = `(${start}–${end})`;
    } else if (end) {
      years = `(${end})`;
    } else if (start) {
      years = `(${start})`;
    }

    const credWithYears = [credential, years].filter(Boolean).join(" ");

    let score = (item.score || item.grade || item.cgpa || item.percentage || "").trim();
    if (item.currently_studying && score && !score.toLowerCase().includes("current") && !score.toLowerCase().includes("present")) {
      score = `${score} (Current)`;
    } else if (item.currently_studying && !score && !years.toLowerCase().includes("present") && !years.toLowerCase().includes("current")) {
      score = "(Current)";
    }

    const parts = [institution, credWithYears || credential, score].filter(Boolean);
    return parts.join(" | ");
  }
  return String(item);
}

