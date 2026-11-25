import { useEffect, useMemo, useState } from "react";
import { api } from "../../lib/api";
import { EmptyState, StatCard } from "../../components/Layout";
import { LoadingIndicator, Pagination, StatusMessage } from "../../components/ui";

export function QuestionBank({ onNavigate }) {
  const [questions, setQuestions] = useState(null);
  const [topicSummary, setTopicSummary] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  // Filters
  const [filterTopic, setFilterTopic] = useState("");
  const [filterSubtopic, setFilterSubtopic] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 10;

  // Multi-topic selection for assessment creation
  const [selectedTopics, setSelectedTopics] = useState(new Set());
  const [filterBySelectedOnly, setFilterBySelectedOnly] = useState(false);

  useEffect(() => {
    // Check if topic was passed via dashboard
    const savedTopic = sessionStorage.getItem("skillsphere_qb_filter_topic");
    if (savedTopic) {
      setFilterTopic(savedTopic);
      sessionStorage.removeItem("skillsphere_qb_filter_topic");
    }
    fetchData();
  }, []);

  async function fetchData() {
    setLoading(true);
    setError("");
    try {
      const [questionsData, topicsData] = await Promise.all([
        api("/api/assessment/question-bank/questions?limit=500"),
        api("/api/assessment/question-bank/topics"),
      ]);
      setQuestions(Array.isArray(questionsData) ? questionsData : []);
      setTopicSummary(topicsData || null);
    } catch (err) {
      setError(err.message || "Failed to load questions from Central Question Bank.");
      setQuestions([]);
    } finally {
      setLoading(false);
    }
  }

  // Subtopics for the currently selected filter topic
  const availableSubtopics = useMemo(() => {
    if (!filterTopic || !topicSummary?.topics) return [];
    const matched = topicSummary.topics.find(
      (t) => t.topic.toLowerCase() === filterTopic.toLowerCase()
    );
    return matched?.subtopics || [];
  }, [filterTopic, topicSummary]);

  // Toggle topic selection for assessment creation
  function toggleTopicSelection(topicName) {
    const next = new Set(selectedTopics);
    if (next.has(topicName)) {
      next.delete(topicName);
    } else {
      next.add(topicName);
    }
    setSelectedTopics(next);
  }

  function selectAllTopics() {
    if (!topicSummary?.topics) return;
    const all = new Set(topicSummary.topics.map((t) => t.topic));
    setSelectedTopics(all);
  }

  function clearSelectedTopics() {
    setSelectedTopics(new Set());
    setFilterBySelectedOnly(false);
  }

  // Count active questions across selected topics
  const selectedTopicsQuestionCount = useMemo(() => {
    if (!topicSummary?.topics || selectedTopics.size === 0) return 0;
    return topicSummary.topics
      .filter((t) => selectedTopics.has(t.topic))
      .reduce((sum, t) => sum + t.count, 0);
  }, [topicSummary, selectedTopics]);

  // Navigate to Create Assessment with selected topics stored in sessionStorage
  function handleCreateAssessmentWithTopics() {
    const topicsArray = Array.from(selectedTopics);
    if (topicsArray.length > 0) {
      sessionStorage.setItem("skillsphere_assessment_topics", JSON.stringify(topicsArray));
    } else if (filterTopic) {
      sessionStorage.setItem("skillsphere_assessment_topics", JSON.stringify([filterTopic]));
    }
    if (onNavigate) {
      onNavigate("create-assessment");
    }
  }

  // Filtering logic
  const filtered = useMemo(() => {
    return (questions || []).filter((q) => {
      const topic = q.topic || q.technology || "";
      const subtopic = q.subtopic || "";

      // If user toggled to view only questions in multi-selected topics
      if (filterBySelectedOnly && selectedTopics.size > 0) {
        if (!selectedTopics.has(topic)) return false;
      }

      // Single topic filter
      if (filterTopic && topic.toLowerCase() !== filterTopic.toLowerCase()) {
        return false;
      }

      // Subtopic filter
      if (filterSubtopic && subtopic.toLowerCase() !== filterSubtopic.toLowerCase()) {
        return false;
      }

      // Text search
      if (searchQuery.trim()) {
        const query = searchQuery.toLowerCase();
        const matchesText = (q.question_text || "").toLowerCase().includes(query);
        const matchesTopic = topic.toLowerCase().includes(query);
        const matchesSubtopic = subtopic.toLowerCase().includes(query);
        const matchesOption = (q.options || []).some((opt) =>
          (opt.text || "").toLowerCase().includes(query)
        );
        if (!matchesText && !matchesTopic && !matchesSubtopic && !matchesOption) {
          return false;
        }
      }

      return true;
    });
  }, [questions, filterTopic, filterSubtopic, searchQuery, filterBySelectedOnly, selectedTopics]);

  useEffect(() => {
    setCurrentPage(1);
  }, [filterTopic, filterSubtopic, searchQuery, filterBySelectedOnly]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const paginated = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filtered.slice(start, start + pageSize);
  }, [filtered, currentPage, pageSize]);

  const totalQuestions = topicSummary?.total || questions?.length || 0;
  const uniqueTopicsCount = topicSummary?.topics?.length || 0;
  const uniqueSubtopicsCount = (topicSummary?.topics || []).reduce((total, topic) => total + (topic.subtopics || []).length, 0);

  return (
    <section className="dashboard-page recruiter-form-page">
      <StatusMessage tone="error">{error}</StatusMessage>

      <div className="page-heading">
        <div>
          <span className="eyebrow">Recruiter Assessments</span>
          <h1>Central <em>Question Bank</em></h1>
          <p className="muted page-intro">
            Explore verified technical MCQs across platforms and select multiple topics to construct customized assessments for shortlisted candidates.
          </p>
        </div>
        <div className="top-actions">
          <button
            className="primary-button"
            onClick={handleCreateAssessmentWithTopics}
          >
            {selectedTopics.size > 0
              ? `Create Assessment (${selectedTopics.size} Topics) →`
              : "+ Create Assessment"}
          </button>
          <button className="icon-button" onClick={fetchData} title="Refresh Questions">
            ⟳
          </button>
        </div>
      </div>

      {/* Stats summary */}
      <div className="stats-grid role-stats">
        <StatCard
          label="Total Active Questions"
          value={totalQuestions}
          hint="Central repository"
          accent="pink"
        />
        <StatCard
          label="Technical Topics"
          value={uniqueTopicsCount}
          hint="Available domains"
          accent="purple"
        />
        <StatCard
          label="Available Subtopics"
          value={uniqueSubtopicsCount}
          hint="Across all technical topics"
          accent="cream"
        />
        <StatCard
          label="Selected Topics"
          value={selectedTopics.size}
          hint="For the next assessment"
          accent="brown"
        />
      </div>

      {/* Multi-Topic Assessment Creation Selector */}
      <div className="dashboard-panel" style={{ marginTop: "16px", marginBottom: "20px" }}>
        <div className="panel-heading">
          <div>
            <span className="eyebrow">Topic Selection for Assessment</span>
            <h2>Select Topics to Build an Assessment</h2>
          </div>
          <div style={{ display: "flex", gap: "10px", alignItems: "center" }}>
            <button
              type="button"
              className="text-button"
              onClick={selectAllTopics}
              style={{ fontSize: "13px" }}
            >
              Select All
            </button>
            <span className="muted">·</span>
            <button
              type="button"
              className="text-button"
              onClick={clearSelectedTopics}
              style={{ fontSize: "13px" }}
            >
              Clear
            </button>
          </div>
        </div>

        <p className="muted" style={{ fontSize: "13px", margin: "0 0 14px 0" }}>
          Check multiple topics below to prepare questions for an assessment. The active question count dynamically reflects your selection.
        </p>

        {topicSummary?.topics?.length > 0 ? (
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: "8px",
              marginTop: "8px",
              marginBottom: "16px",
            }}
          >
            {topicSummary.topics.map((t) => {
              const isSelected = selectedTopics.has(t.topic);
              return (
                <label
                  key={t.topic}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "8px",
                    padding: "7px 14px",
                    borderRadius: "20px",
                    cursor: "pointer",
                    fontSize: "13px",
                    fontWeight: isSelected ? "700" : "500",
                    background: isSelected
                      ? "color-mix(in srgb, var(--accent) 18%, transparent)"
                      : "var(--card)",
                    border: isSelected
                      ? "1px solid var(--accent)"
                      : "1px solid var(--border)",
                    color: isSelected ? "var(--accent)" : "var(--text)",
                    transition: "all 0.15s ease",
                    userSelect: "none",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={isSelected}
                    onChange={() => toggleTopicSelection(t.topic)}
                    style={{ margin: 0, width: "16px", height: "16px", cursor: "pointer" }}
                  />
                  <span>{t.topic}</span>
                  <span
                    style={{
                      fontSize: "11px",
                      opacity: 0.8,
                      background: isSelected
                        ? "color-mix(in srgb, var(--accent) 25%, transparent)"
                        : "color-mix(in srgb, var(--border) 40%, transparent)",
                      padding: "2px 6px",
                      borderRadius: "10px",
                    }}
                  >
                    {t.count}
                  </span>
                </label>
              );
            })}
          </div>
        ) : (
          <p className="muted">No topics loaded yet.</p>
        )}

        {/* Selected Topics Summary Bar */}
        {selectedTopics.size > 0 && (
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "14px",
              padding: "14px 18px",
              borderRadius: "12px",
              background: "color-mix(in srgb, var(--accent) 8%, var(--card))",
              border: "1px solid var(--accent)",
              marginTop: "10px",
            }}
          >
            <div>
              <strong style={{ display: "block", fontSize: "14px", color: "var(--accent)" }}>
                ✓ {selectedTopics.size} Topic{selectedTopics.size !== 1 ? "s" : ""} Selected:{" "}
                <span style={{ fontWeight: 500, color: "var(--text)" }}>
                  {Array.from(selectedTopics).join(", ")}
                </span>
              </strong>
              <small className="muted" style={{ fontSize: "12px" }}>
                Total <strong>{selectedTopicsQuestionCount}</strong> active questions available across chosen topics.
              </small>
            </div>
            <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
              <button
                type="button"
                className={`secondary-button small ${filterBySelectedOnly ? "active" : ""}`}
                onClick={() => setFilterBySelectedOnly(!filterBySelectedOnly)}
              >
                {filterBySelectedOnly ? "Showing Selected Topics Only" : "Filter List to Selected Topics"}
              </button>
              <button
                type="button"
                className="primary-button small"
                onClick={handleCreateAssessmentWithTopics}
              >
                Create Assessment with Selected Topics →
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Topics & Subtopics Quick Filter Bar */}
      {topicSummary?.topics?.length > 0 && (
        <div style={{ marginBottom: "16px" }}>
          <div className="admin-topic-pill-container" aria-label="Topic quick filter">
            <button
              type="button"
              className={`admin-topic-pill ${!filterTopic ? "active" : ""}`}
              onClick={() => {
                setFilterTopic("");
                setFilterSubtopic("");
              }}
            >
              All Topics ({totalQuestions})
            </button>
            {topicSummary.topics.map((t) => (
              <button
                type="button"
                key={t.topic}
                className={`admin-topic-pill ${
                  filterTopic.toLowerCase() === t.topic.toLowerCase() ? "active" : ""
                }`}
                onClick={() => {
                  if (filterTopic.toLowerCase() === t.topic.toLowerCase()) {
                    setFilterTopic("");
                    setFilterSubtopic("");
                  } else {
                    setFilterTopic(t.topic);
                    setFilterSubtopic("");
                  }
                }}
              >
                {t.topic} <span className="pill-count">{t.count}</span>
              </button>
            ))}
          </div>

          {/* Subtopics drilldown row when a single topic is chosen */}
          {filterTopic && availableSubtopics.length > 0 && (
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: "6px",
                alignItems: "center",
                marginTop: "10px",
                padding: "8px 14px",
                borderRadius: "10px",
                background: "color-mix(in srgb, var(--surface) 60%, transparent)",
                border: "1px dashed var(--border)",
              }}
            >
              <span className="muted" style={{ fontSize: "11px", fontWeight: "700", textTransform: "uppercase" }}>
                {filterTopic} Subtopics:
              </span>
              <button
                type="button"
                style={{
                  padding: "3px 8px",
                  borderRadius: "6px",
                  fontSize: "12px",
                  background: !filterSubtopic ? "var(--accent)" : "transparent",
                  color: !filterSubtopic ? "var(--button-text, #fff)" : "var(--muted)",
                  border: "1px solid var(--border)",
                }}
                onClick={() => setFilterSubtopic("")}
              >
                All
              </button>
              {availableSubtopics.map((sub) => (
                <button
                  type="button"
                  key={sub.subtopic}
                  style={{
                    padding: "3px 8px",
                    borderRadius: "6px",
                    fontSize: "12px",
                    background:
                      filterSubtopic.toLowerCase() === sub.subtopic.toLowerCase()
                        ? "var(--accent)"
                        : "transparent",
                    color:
                      filterSubtopic.toLowerCase() === sub.subtopic.toLowerCase()
                        ? "var(--button-text, #fff)"
                        : "var(--muted)",
                    border: "1px solid var(--border)",
                  }}
                  onClick={() => {
                    setFilterSubtopic(
                      filterSubtopic.toLowerCase() === sub.subtopic.toLowerCase()
                        ? ""
                        : sub.subtopic
                    );
                  }}
                >
                  {sub.subtopic} ({sub.count})
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Main Question Library Panel */}
      <div className="dashboard-panel" style={{ marginTop: "16px" }}>
        <div className="panel-heading">
          <div>
            <span className="eyebrow">Browse Technical Questions (Read-Only)</span>
            <h2>Question Library ({filtered.length})</h2>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <span
              style={{
                fontSize: "11px",
                fontWeight: "600",
                color: "var(--muted)",
                background: "color-mix(in srgb, var(--border) 40%, transparent)",
                padding: "4px 8px",
                borderRadius: "6px",
              }}
            >
              🔒 Confidential Answer Key
            </span>
          </div>
        </div>

        {/* Filters & Search Toolbar */}
        <div className="management-toolbar">
          <label style={{ flex: "2 1 240px" }}>
            Search questions or options
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search by keywords, algorithms, methods…"
            />
          </label>

          <label style={{ flex: "1 1 180px" }}>
            Topic
            <select
              value={filterTopic}
              onChange={(e) => {
                setFilterTopic(e.target.value);
                setFilterSubtopic("");
              }}
            >
              <option value="">All Topics</option>
              {topicSummary?.topics?.map((t) => (
                <option key={t.topic} value={t.topic}>
                  {t.topic} ({t.count})
                </option>
              ))}
            </select>
          </label>

          {filterTopic && availableSubtopics.length > 0 && (
            <label style={{ flex: "1 1 180px" }}>
              Subtopic
              <select
                value={filterSubtopic}
                onChange={(e) => setFilterSubtopic(e.target.value)}
              >
                <option value="">All Subtopics</option>
                {availableSubtopics.map((s) => (
                  <option key={s.subtopic} value={s.subtopic}>
                    {s.subtopic} ({s.count})
                  </option>
                ))}
              </select>
            </label>
          )}

          {(filterTopic || filterSubtopic || searchQuery || filterBySelectedOnly) && (
            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                setFilterTopic("");
                setFilterSubtopic("");
                setSearchQuery("");
                setFilterBySelectedOnly(false);
              }}
              style={{ alignSelf: "flex-end", height: "42px" }}
            >
              Reset Filters
            </button>
          )}
        </div>

        {loading ? (
          <LoadingIndicator label="Loading questions…" />
        ) : filtered.length ? (
          <div className="admin-question-list">
            {paginated.map((q, idx) => {
              const questionNumber = (currentPage - 1) * pageSize + idx + 1;
              return (
                <article className="admin-question-card" key={q.id}>
                  <div className="question-card-header">
                    <div className="question-meta-tags">
                      <span className="question-number">#{questionNumber}</span>
                      <span className="question-topic-badge">
                        {q.topic || q.technology} {q.subtopic ? `· ${q.subtopic}` : ""}
                      </span>
                      <span className="marks-badge">
                        {q.marks} mark{q.marks !== 1 ? "s" : ""}
                      </span>
                    </div>
                  </div>

                  <h3 className="question-text">{q.question_text}</h3>

                  <div className="question-options-grid">
                    {(q.options || []).map((opt) => (
                      <div className="question-option-item" key={opt.label}>
                        <span className="option-badge">{opt.label}</span>
                        <span className="option-text">{opt.text}</span>
                      </div>
                    ))}
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <EmptyState
            title="No questions match this filter"
            text="Try adjusting your search criteria or resetting filters."
            action="Reset Filters"
            onAction={() => {
              setFilterTopic("");
              setFilterSubtopic("");
              setFilterDiff("");
              setSearchQuery("");
              setFilterBySelectedOnly(false);
            }}
          />
        )}

        <Pagination
          page={currentPage}
          pageCount={pageCount}
          onChange={(p) => {
            setCurrentPage(p);
            window.scrollTo({ top: 400, behavior: "smooth" });
          }}
        />
      </div>
    </section>
  );
}

export default QuestionBank;
