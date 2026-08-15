export type JobSource = "jooble" | "linkedin";

export type JobSearchInput = {
  keywords: string;
  location?: string;
  sources?: JobSource[];
  linkedinSessionId?: string;
};

export type JobSummary = {
  title: string;
  company: string;
  location: string;
  link: string;
  source: JobSource;
  description?: string;
  /**
   * Provider-owned completeness metadata. A search-card snippet must never be
   * treated as a complete job description merely because it is long.
   */
  descriptionStatus?: "full" | "snippet" | "missing";
};

export type ProviderStatus = {
  provider: JobSource;
  status: "ok" | "skipped" | "error";
  message?: string;
};
