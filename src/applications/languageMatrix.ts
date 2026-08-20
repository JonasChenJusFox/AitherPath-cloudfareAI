import type { ResumeProfile } from "../resume/types";
import type { FormFieldDescriptor } from "./types";

export type LanguageMatrixTarget = {
  code: string;
  name: string;
  yesOption: string;
  noOption: string;
  special?: "not_disclosed" | "other";
};

const LEVER_LANGUAGE_GROUP =
  /language\s+skill\(s\)\s*\(check\s+all\s+that\s+apply\)/i;

const LEVER_LANGUAGE_LABELS: Record<
  string,
  Pick<LanguageMatrixTarget, "code" | "name" | "special">
> = {
  "english (eng)": { code: "eng", name: "English" },
  "spanish (spa)": { code: "spa", name: "Spanish" },
  "french (fra)": { code: "fra", name: "French" },
  "german (deu)": { code: "deu", name: "German" },
  "japanese (jpn)": { code: "jpn", name: "Japanese" },
  "cantonese (cant)": { code: "yue", name: "Cantonese" },
  "mandarin (man)": { code: "cmn", name: "Mandarin" },
  "dutch (nld)": { code: "nld", name: "Dutch" },
  "hindi (hin)": { code: "hin", name: "Hindi" },
  "arabic (ara)": { code: "ara", name: "Arabic" },
  "danish (dan)": { code: "dan", name: "Danish" },
  "turkish (tur)": { code: "tur", name: "Turkish" },
  "portuguese (por)": { code: "por", name: "Portuguese" },
  "hebrew (heb)": { code: "heb", name: "Hebrew" },
  "swedish (swe)": { code: "swe", name: "Swedish" },
  "norwegian (nor)": { code: "nor", name: "Norwegian" },
  "italian (ita)": { code: "ita", name: "Italian" },
  "vietnamese (vie)": { code: "vie", name: "Vietnamese" },
  "tagalog (tgl)": { code: "tgl", name: "Tagalog" },
  "khmer (khm)": { code: "khm", name: "Khmer" },
  "hmong (hmn)": { code: "hmn", name: "Hmong" },
  "telugu (tel)": { code: "tel", name: "Telugu" },
  "bengali (bne)": { code: "ben", name: "Bengali" },
  "marathi (mar)": { code: "mar", name: "Marathi" },
  "urdu (urd)": { code: "urd", name: "Urdu" },
  "gujarati (guj)": { code: "guj", name: "Gujarati" },
  "lithuanian (lit)": { code: "lit", name: "Lithuanian" },
  "korean (kor)": { code: "kor", name: "Korean" },
  "american sign language (asl)": {
    code: "ase",
    name: "American Sign Language"
  },
  "british sign language (bsl)": {
    code: "bfi",
    name: "British Sign Language"
  },
  "choose not to disclose": {
    code: "und",
    name: "Choose not to disclose",
    special: "not_disclosed"
  },
  polish: { code: "pol", name: "Polish" },
  other: { code: "und", name: "Other", special: "other" }
};

const LANGUAGE_CODE_ALIASES: Record<string, string[]> = {
  ase: ["american sign language", "asl"],
  cmn: ["mandarin", "mandarin chinese"],
  fas: ["farsi", "persian"],
  fil: ["filipino"],
  hbs: ["serbo croatian", "bosnian croatian serbian"],
  mya: ["burmese", "myanmar"],
  nld: ["dutch", "flemish"],
  pes: ["farsi", "persian"],
  tgl: ["tagalog"],
  yue: ["cantonese", "cantonese chinese"],
  zho: ["chinese"],
  bfi: ["british sign language", "bsl"],
  ben: ["bengali", "bangla"]
};

function normalizeLanguageName(value: string) {
  return value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\b(?:language|dialect)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function normalizeLeverLabel(value: string) {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/\s+(?:\*|required)\s*$/i, "")
    .trim();
}

function languageDisplayName(code: string) {
  try {
    const displayName = new Intl.DisplayNames(["en"], {
      type: "language",
      fallback: "code"
    }).of(code.toLowerCase());
    if (!displayName) return null;
    const normalized = normalizeLanguageName(displayName);
    return normalized && normalized !== code.toLowerCase() ? displayName : null;
  } catch {
    return null;
  }
}

function uniqueOptions(field: Partial<FormFieldDescriptor>) {
  return [
    ...(field.options || []),
    ...(field.optionDetails || []).map((option) => option.label)
  ]
    .map((option) => option.trim())
    .filter(
      (option, index, all) =>
        Boolean(option) &&
        all.findIndex(
          (candidate) => candidate.toLowerCase() === option.toLowerCase()
        ) === index
    );
}

function yesNoOptions(field: Partial<FormFieldDescriptor>) {
  if (
    field.controlKind === "checkbox" ||
    (field.tag === "input" && field.type?.toLowerCase() === "checkbox")
  ) {
    return { yesOption: "Yes", noOption: "No" };
  }
  const options = uniqueOptions(field);
  const yesOption = options.find((option) => /^yes$/i.test(option));
  const noOption = options.find((option) => /^no$/i.test(option));
  return yesOption && noOption ? { yesOption, noOption } : null;
}

function targetFromLabel(label: string) {
  const match = label
    .trim()
    .match(/^(.{2,100}?)\s*\(([a-z]{3})\)\s*(?:\*|required)?\s*$/iu);
  if (!match?.[1] || !match[2]) return null;

  const name = match[1].trim();
  const code = match[2].toLowerCase();
  const displayName = languageDisplayName(code);
  if (!displayName) return null;

  const normalizedName = normalizeLanguageName(name);
  const recognizedNames = [
    normalizeLanguageName(displayName),
    ...(LANGUAGE_CODE_ALIASES[code] || []).map(normalizeLanguageName)
  ].filter(Boolean);
  const matchesCode = recognizedNames.some(
    (candidate) => normalizedName === candidate
  );
  return matchesCode ? { code, name } : null;
}

function isLeverLanguageGroup(field: Partial<FormFieldDescriptor>) {
  const groupText = [field.questionText, field.sectionHeading, field.nearbyText]
    .filter(Boolean)
    .join(" ");
  return LEVER_LANGUAGE_GROUP.test(groupText);
}

function leverLanguageTarget(field: Partial<FormFieldDescriptor>) {
  if (!isLeverLanguageGroup(field)) return null;
  const label = field.label || field.ariaLabel;
  if (!label) return null;
  return LEVER_LANGUAGE_LABELS[normalizeLeverLabel(label)] || null;
}

/**
 * Recognize an ATS language matrix row such as `Swedish (SWE)` with exact
 * Yes/No options. The ISO code and its English display name must agree, so a
 * generic screening question or programming-language control cannot opt in.
 */
export function languageMatrixTarget(
  field: Partial<FormFieldDescriptor>
): LanguageMatrixTarget | null {
  const decisions = yesNoOptions(field);
  if (!decisions) return null;

  if (isLeverLanguageGroup(field)) {
    const leverTarget = leverLanguageTarget(field);
    return leverTarget ? { ...leverTarget, ...decisions } : null;
  }

  for (const label of [field.label, field.ariaLabel]) {
    if (!label) continue;
    const target = targetFromLabel(label);
    if (target) return { ...target, ...decisions };
  }
  return null;
}

function targetAliases(target: Pick<LanguageMatrixTarget, "code" | "name">) {
  const displayName = languageDisplayName(target.code);
  const configuredAliases = LANGUAGE_CODE_ALIASES[target.code];
  return [
    target.name,
    ...(configuredAliases || (displayName ? [displayName] : []))
  ]
    .map(normalizeLanguageName)
    .filter(
      (value, index, all) => Boolean(value) && all.indexOf(value) === index
    );
}

function explicitlyListedLanguageNames(resume: ResumeProfile) {
  return (resume.naturalLanguages || [])
    .map((language) => normalizeLanguageName(language.name))
    .filter(Boolean);
}

export function languageMatrixAnswer(
  resume: ResumeProfile,
  field: Partial<FormFieldDescriptor>
) {
  const target = languageMatrixTarget(field);
  if (!target) return undefined;
  // Profiles from before structured language extraction are deliberately not
  // inferred from skills or prose. Starting Auto Apply requires a fresh parse.
  if (resume.naturalLanguages === undefined) return undefined;
  if (target.special === "not_disclosed") {
    // Lever requires at least one checkbox. If the resume lists no language,
    // choose the neutral disclosure option instead of fabricating proficiency.
    return explicitlyListedLanguageNames(resume).length > 0
      ? target.noOption
      : target.yesOption;
  }
  if (target.special === "other") {
    const knownTargets = Object.values(LEVER_LANGUAGE_LABELS).filter(
      (candidate) => !candidate.special
    );
    const hasUnlistedLanguage = (resume.naturalLanguages || []).some(
      (language) => {
        const candidate = normalizeLanguageName(language.name);
        return !knownTargets.some((known) =>
          targetAliases({ code: known.code, name: known.name }).some(
            (alias) => candidate === alias
          )
        );
      }
    );
    return hasUnlistedLanguage ? target.yesOption : target.noOption;
  }
  const aliases = targetAliases(target);
  const listed = explicitlyListedLanguageNames(resume).some((candidate) =>
    aliases.some((alias) => candidate === alias)
  );
  return listed ? target.yesOption : target.noOption;
}
