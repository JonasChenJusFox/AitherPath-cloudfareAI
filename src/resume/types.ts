export type ResumeSkill = {
  name: string;
  level?: string;
  evidence?: string;
};

export type ResumeNaturalLanguage = {
  name: string;
  proficiency?: string;
  evidence?: string;
};

export type ResumeProject = {
  name: string;
  description: string;
  technologies: string[];
};

export type ResumeEducation = {
  school: string;
  degree?: string;
  field?: string;
  startDate?: string;
  endDate?: string;
};

export type ResumeExperience = {
  company: string;
  title: string;
  description: string;
  technologies: string[];
  /** Factual dates copied from the resume; no date is inferred. */
  startDate?: string;
  endDate?: string;
};

export type ResumeProfile = {
  name?: string;
  email?: string;
  phone?: string;
  location?: string;
  links?: {
    linkedin?: string;
    github?: string;
    portfolio?: string;
  };
  summary?: string;
  /** Natural/human languages explicitly claimed in the resume. */
  naturalLanguages?: ResumeNaturalLanguage[];
  skills: ResumeSkill[];
  projects: ResumeProject[];
  education: ResumeEducation[];
  experience: ResumeExperience[];
};

export type ResumeVectorChunk = {
  id: string;
  text: string;
  kind:
    | "summary"
    | "language"
    | "skill"
    | "project"
    | "education"
    | "experience";
  score?: number;
};
