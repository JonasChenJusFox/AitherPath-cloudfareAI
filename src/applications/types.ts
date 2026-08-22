import type { ResumeProfile } from "../resume/types";

export type AtsKind = "greenhouse" | "lever" | "generic";

export type ApplicationInitiationType = "recommended" | "user_direct" | "demo";

export type ApplicationEvaluationStatus =
  | "not_evaluated"
  | "resolving"
  | "evaluated"
  | "insufficient_job_content"
  | "failed";

export type ApplicationStatus =
  | "created"
  | "running"
  | "waiting_for_answer"
  | "waiting_for_takeover"
  | "waiting_for_retry"
  | "waiting_for_approval"
  | "ready_for_review"
  | "submitted"
  | "blocked"
  | "failed"
  | "cancelled";

export type CanonicalProfileKey =
  | "identity.fullName"
  | "identity.firstName"
  | "identity.lastName"
  | "contact.email"
  | "contact.phone"
  | "contact.location"
  | "contact.address"
  | "contact.addressLine2"
  | "contact.city"
  | "contact.region"
  | "contact.postalCode"
  | "contact.country"
  | "links.linkedin"
  | "links.github"
  | "links.portfolio"
  | "education.school"
  | "education.degree"
  | "education.field"
  | "education.startDate"
  | "education.endDate"
  | "work.currentCompany"
  | "work.currentTitle"
  | "work.description"
  | "work.startDate"
  | "work.endDate"
  | "work.availableDate"
  | "work.authorization"
  | "work.requiresSponsorship"
  | "work.salary"
  | "work.remotePreference"
  | "preferences.favoriteProgrammingLanguage"
  | "preferences.favoriteProgrammingLanguageReason"
  | "demographics.gender"
  | "demographics.raceEthnicity"
  | "demographics.disabilityStatus"
  | "demographics.veteranStatus"
  | "resume.skills"
  | "resume.file";

export type ApplicantProfile = {
  identity: {
    fullName?: string;
    firstName?: string;
    lastName?: string;
  };
  contact: {
    email?: string;
    phone?: string;
    location?: string;
    address?: string;
    addressLine2?: string;
    city?: string;
    region?: string;
    postalCode?: string;
    country?: string;
  };
  links: {
    linkedin?: string;
    github?: string;
    portfolio?: string;
  };
  education: {
    school?: string;
    degree?: string;
    field?: string;
    startDate?: string;
    endDate?: string;
  };
  work: {
    currentCompany?: string;
    currentTitle?: string;
    description?: string;
    startDate?: string;
    endDate?: string;
    availableDate?: string;
    authorization?: string;
    requiresSponsorship?: string;
    salary?: string;
    remotePreference?: string;
  };
  preferences: {
    favoriteProgrammingLanguage?: string;
    favoriteProgrammingLanguageReason?: string;
  };
  demographics: {
    gender?: string;
    raceEthnicity?: string;
    disabilityStatus?: string;
    veteranStatus?: string;
  };
  resumeFile?: {
    key: string;
    name: string;
    mediaType: "application/pdf";
    contentHash?: string;
  };
  resume: ResumeProfile;
};

export type FormControlKind =
  | "text"
  | "textarea"
  | "native_select"
  | "native_multiselect"
  | "checkbox"
  | "radio"
  | "combobox"
  | "multiselect"
  | "date"
  | "file"
  | "contenteditable"
  | "button"
  | "unknown";

export type RepeatSectionKind = "education" | "experience";

export type FormOptionDescriptor = {
  label: string;
  value?: string;
  selected?: boolean;
  disabled?: boolean;
};

export type FormFieldDescriptor = {
  fieldId: string;
  tag: "input" | "textarea" | "select" | "button" | "other";
  controlKind?: FormControlKind;
  role?: string;
  type?: string;
  name?: string;
  id?: string;
  label?: string;
  ariaLabel?: string;
  placeholder?: string;
  autocomplete?: string;
  maxLength?: number;
  required: boolean;
  options?: string[];
  optionDetails?: FormOptionDescriptor[];
  /** Total live option count before the discovery payload was compacted. */
  optionCount?: number;
  /** True when optionDetails is only a bounded preview of the live options. */
  optionsTruncated?: boolean;
  multiple?: boolean;
  checked?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  ariaExpanded?: boolean;
  ariaControls?: string;
  ariaHasPopup?: string;
  ariaInvalid?: boolean;
  contentEditable?: boolean;
  selectedValues?: string[];
  sectionHeading?: string;
  /** Stable identity of a fieldset/ARIA/question container for grouping. */
  groupId?: string;
  /** Value-free question prompt shared by one or more controls. */
  questionText?: string;
  nearbyText?: string;
  currentValue?: string;
  locatorHint: string;
  /** Zero-based locator match used when an ATS repeats the same name/id. */
  locatorIndex?: number;
  /** Value-free repeatable-section metadata discovered from the DOM. */
  repeatKind?: RepeatSectionKind;
  repeatIndex?: number;
  repeatItemRef?: string;
  repeatSectionId?: string;
};

export type ApplicationOperationKind =
  | "fill"
  | "select_one"
  | "select_many"
  | "check"
  | "upload"
  | "add_repeat"
  | "next"
  | "submit";

/**
 * Value-free operation telemetry. Applicant answers and DOM text are never
 * stored here; the record exists to measure verified browser behavior.
 */
export type ApplicationOperation = {
  operationId: string;
  kind: ApplicationOperationKind;
  controlKind?: FormControlKind;
  fieldId?: string;
  verified: boolean;
  durationMs: number;
  failureCode?: string;
};

export type FieldMapping = {
  fieldId: string;
  canonicalKey: CanonicalProfileKey | null;
  confidence: number;
  requiresUser: boolean;
  sensitive: boolean;
  valueSource: "profile" | "saved_answer" | "generated" | "missing";
  evidence: string[];
};

/**
 * A value the user supplied for an application question and explicitly chose
 * to reuse. Storage implementations must keep this scoped to the authenticated
 * profile owner; a transient form field id is intentionally not the identity.
 */
export type SavedApplicationAnswer = {
  answerId: string;
  canonicalKey: CanonicalProfileKey | null;
  /** Prompt-bound scope used by native radio groups. Legacy answers omit it. */
  answerScope?: "radio_group";
  question: string;
  normalizedQuestion: string;
  value: string;
  sensitive: boolean;
  userConfirmed: true;
  reusable: true;
  sourceOrigin?: string;
  createdAt: number;
  updatedAt: number;
};

export type SavedAnswerCandidate = SavedApplicationAnswer & {
  /** Similarity supplied by the RAG retrieval layer, in the range 0..1. */
  similarity?: number;
};

export type ResolvedField = {
  descriptor: FormFieldDescriptor;
  mapping: FieldMapping;
  value?: string;
};

/** Ephemeral, run-scoped AI draft. It is never treated as user-confirmed. */
export type GeneratedApplicationAnswerDraft = {
  value: string;
  questionText: string;
  questionIdentity: string;
};

export type GeneratedApplicationAnswerState = Record<
  string,
  GeneratedApplicationAnswerDraft
>;

export type ApplicationWaitingField = {
  fieldId: string;
  label: string;
  reason: string;
  /** Prevents run-specific grouped choices from becoming profile facts. */
  answerScope?: "radio_group" | "checkbox_group" | "conditional_group";
  /** Internal semantic identity used to save/retrieve a confirmed answer. */
  canonicalKey?: CanonicalProfileKey | null;
  /** Sensitive answers require exact-key reuse; fuzzy RAG reuse is forbidden. */
  sensitive?: boolean;
  /** Server-derived permission to request an editable, resume-grounded draft. */
  aiAutoEligible?: true;
  /** Bounded form question text, never an inferred answer. */
  question?: string;
  inputType?:
    | "text"
    | "textarea"
    | "select"
    | "multiselect"
    | "date"
    | "checkbox"
    | "radio"
    | "verification";
  options?: string[];
  required?: boolean;
};

export type ApplicationInterrupt = {
  interruptId: string;
  kind: "questions" | "human_verification" | "retry" | "final_approval";
  status: "pending" | "resolved";
  reason: string;
  fields?: ApplicationWaitingField[];
  createdAt?: number;
};

export type ApplicationPageInterruption = Omit<
  ApplicationInterrupt,
  "interruptId" | "status" | "createdAt"
>;

export type ApplicationPageResult = {
  ats: AtsKind;
  url: string;
  /** Locked origin of the ATS page used by this browser session. */
  origin?: string;
  title: string;
  pageIndex: number;
  fingerprint: string;
  fields: ResolvedField[];
  filled: number;
  errors: string[];
  operations?: ApplicationOperation[];
  /** Value-free performance and decision summary for explainable UI/metrics. */
  analysis?: {
    durationMs: number;
    discoveredControls: number;
    liveOptions: number;
    transferredOptions: number;
    profileResolvedFields: number;
    generatedResolvedFields: number;
    reusedResolvedFields: number;
    skippedUnchangedFields: number;
    waitingFields: number;
  };
  nextAction: {
    kind: "next" | "review" | "submit" | "add_repeat" | "none";
    label?: string;
    locatorHint?: string;
    repeatKind?: RepeatSectionKind;
    expectedCountBefore?: number;
    expectedCount?: number;
    operationKey?: string;
  };
  waitingFields: ApplicationWaitingField[];
  interruption?: ApplicationPageInterruption;
  submissionOutcome?: "confirmed" | "unknown" | "rejected";
  submissionReceipt?: string;
};

export type ApplicationRun = {
  runId: string;
  workflowId?: string;
  userId: string;
  jobUrl: string;
  jobTitle: string;
  company: string;
  /** Present only when this run is bound to a trusted server evaluation. */
  matchScore?: number;
  evaluationId?: string;
  evaluationStatus: ApplicationEvaluationStatus;
  initiationType: ApplicationInitiationType;
  jobId?: string;
  ats: AtsKind;
  status: ApplicationStatus;
  currentPage: number;
  browserSessionId?: string;
  shadowMode: true;
  message?: string;
  createdAt: number;
  updatedAt: number;
};

export type FormFillWorkflowParams = {
  runId: string;
  userId: string;
  /** Stable auth owner (normally google:<sub>), never a transient chat id. */
  ownerName: string;
  jobUrl: string;
  jobTitle: string;
  company: string;
  /** Legacy compatibility value; never use this field as authorization. */
  matchScore?: number;
  evaluationId?: string;
  evaluationStatus: ApplicationEvaluationStatus;
  initiationType: ApplicationInitiationType;
  jobId?: string;
};

export const MAX_APPLICATION_PAGES = 15;
export const MAX_APPLICATION_FIELDS = 200;
