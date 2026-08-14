import type { ResumeProfile } from "../resume/types";

export type AtsKind = "greenhouse" | "lever" | "generic";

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
  | "contact.city"
  | "contact.region"
  | "contact.postalCode"
  | "links.linkedin"
  | "links.github"
  | "links.portfolio"
  | "work.authorization"
  | "work.requiresSponsorship"
  | "work.salary"
  | "work.remotePreference"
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
    city?: string;
    region?: string;
    postalCode?: string;
  };
  links: {
    linkedin?: string;
    github?: string;
    portfolio?: string;
  };
  work: {
    authorization?: string;
    requiresSponsorship?: string;
    salary?: string;
    remotePreference?: string;
  };
  resumeFile?: {
    key: string;
    name: string;
    mediaType: "application/pdf";
  };
  resume: ResumeProfile;
};

export type FormFieldDescriptor = {
  fieldId: string;
  tag: "input" | "textarea" | "select" | "button" | "other";
  type?: string;
  name?: string;
  id?: string;
  label?: string;
  ariaLabel?: string;
  placeholder?: string;
  autocomplete?: string;
  required: boolean;
  options?: string[];
  sectionHeading?: string;
  nearbyText?: string;
  currentValue?: string;
  locatorHint: string;
};

export type FieldMapping = {
  fieldId: string;
  canonicalKey: CanonicalProfileKey | null;
  confidence: number;
  requiresUser: boolean;
  sensitive: boolean;
  valueSource: "profile" | "saved_answer" | "missing";
  evidence: string[];
};

export type ResolvedField = {
  descriptor: FormFieldDescriptor;
  mapping: FieldMapping;
  value?: string;
};

export type ApplicationWaitingField = {
  fieldId: string;
  label: string;
  reason: string;
  inputType?:
    | "text"
    | "textarea"
    | "select"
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
  nextAction: {
    kind: "next" | "review" | "submit" | "none";
    label?: string;
    locatorHint?: string;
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
  matchScore: number;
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
  matchScore: number;
};

export const MAX_APPLICATION_PAGES = 15;
export const MAX_APPLICATION_FIELDS = 200;
