import type { ResumeNaturalLanguage, ResumeSkill } from "./types";

type LanguageDefinition = {
  canonical: string;
  codes: readonly string[];
  aliases?: readonly string[];
};

// These curated definitions cover ATS-specific three-letter codes and aliases.
// ISO-639-1 display names are added separately below for trusted languages
// outside the current matrix without admitting arbitrary resume prose.
const LANGUAGE_DEFINITIONS: readonly LanguageDefinition[] = [
  { canonical: "English", codes: ["eng"] },
  { canonical: "Spanish", codes: ["spa"] },
  { canonical: "French", codes: ["fra"] },
  { canonical: "German", codes: ["deu"] },
  { canonical: "Japanese", codes: ["jpn"] },
  {
    canonical: "Cantonese",
    codes: ["yue"],
    aliases: ["Cantonese Chinese"]
  },
  {
    canonical: "Mandarin",
    codes: ["cmn"],
    aliases: ["Mandarin Chinese"]
  },
  { canonical: "Dutch", codes: ["nld"], aliases: ["Flemish"] },
  { canonical: "Hindi", codes: ["hin"] },
  { canonical: "Arabic", codes: ["ara"] },
  { canonical: "Danish", codes: ["dan"] },
  { canonical: "Turkish", codes: ["tur"] },
  { canonical: "Portuguese", codes: ["por"] },
  { canonical: "Hebrew", codes: ["heb"] },
  { canonical: "Swedish", codes: ["swe"] },
  { canonical: "Norwegian", codes: ["nor"] },
  { canonical: "Italian", codes: ["ita"] },
  { canonical: "Vietnamese", codes: ["vie"] },
  { canonical: "Tagalog", codes: ["tgl"] },
  { canonical: "Khmer", codes: ["khm"] },
  { canonical: "Hmong", codes: ["hmn"] },
  { canonical: "Telugu", codes: ["tel"] },
  { canonical: "Bengali", codes: ["ben"], aliases: ["Bangla"] },
  { canonical: "Marathi", codes: ["mar"] },
  { canonical: "Urdu", codes: ["urd"] },
  { canonical: "Gujarati", codes: ["guj"] },
  { canonical: "Lithuanian", codes: ["lit"] },
  { canonical: "Korean", codes: ["kor"] },
  {
    canonical: "American Sign Language",
    codes: ["ase"],
    aliases: ["ASL"]
  },
  {
    canonical: "British Sign Language",
    codes: ["bfi"],
    aliases: ["BSL"]
  },
  { canonical: "Norwegian Sign Language", codes: ["nsl"] },
  { canonical: "Native American Sign Language", codes: [] },
  { canonical: "English Creole", codes: [] },
  { canonical: "Polish", codes: ["pol"] },
  // These aliases preserve existing generic-matrix and `Other` behavior. They
  // must never be broadened to Mandarin or Cantonese.
  { canonical: "Chinese", codes: ["zho"] },
  { canonical: "Russian", codes: ["rus"] },
  { canonical: "Persian", codes: ["fas", "pes"], aliases: ["Farsi"] },
  { canonical: "Filipino", codes: ["fil"] },
  { canonical: "Burmese", codes: ["mya"], aliases: ["Myanmar"] },
  {
    canonical: "Serbo-Croatian",
    codes: ["hbs"],
    aliases: ["Bosnian Croatian Serbian"]
  }
];

const ISO_639_1_CODES = `
aa ab ae af ak am an ar as av ay az ba be bg bh bi bm bn bo br bs ca ce ch co
cr cs cu cv cy da de dv dz ee el en eo es et eu fa ff fi fj fo fr fy ga gd gl
gn gu gv ha he hi ho hr ht hu hy hz ia id ie ig ii ik io is it iu ja jv ka kg
ki kj kk kl km kn ko kr ks ku kv kw ky la lb lg li ln lo lt lu lv mg mh mi mk
ml mn mr ms mt my na nb nd ne ng nl nn no nr nv ny oc oj om or os pa pi pl ps
pt qu rm rn ro ru rw sa sc sd se sg si sk sl sm sn so sq sr ss st su sv sw ta
te tg th ti tk tl tn to tr ts tt tw ty ug uk ur uz ve vi vo wa wo xh yi yo za
zh zu
`
  .trim()
  .split(/\s+/);

function iso639LanguageDefinitions(): LanguageDefinition[] {
  try {
    const names = new Intl.DisplayNames(["en"], {
      type: "language",
      fallback: "code"
    });
    return ISO_639_1_CODES.flatMap((code) => {
      const canonical = names.of(code);
      return canonical && canonical.toLowerCase() !== code
        ? [{ canonical, codes: [code] }]
        : [];
    });
  } catch {
    return [];
  }
}

const PROFICIENCY = String.raw`(?:native(?:\s+(?:speaker|proficiency))?|mother\s+tongue|bilingual|fluent|proficient|advanced|full\s+professional(?:\s+proficiency)?|professional(?:\s+working)?(?:\s+proficiency)?|working\s+proficiency|limited\s+working(?:\s+proficiency)?|business(?:\s+proficiency)?|conversational|intermediate|elementary(?:\s+proficiency)?|basic|beginner|[abc][12])`;
const PARENTHETICAL_PROFICIENCY = new RegExp(
  String.raw`\s*\(\s*(${PROFICIENCY})\s*\)\s*$`,
  "i"
);
const DELIMITED_PROFICIENCY = new RegExp(
  String.raw`\s*[-\u2012-\u2015:]\s*(${PROFICIENCY})\s*$`,
  "i"
);
const BARE_PROFICIENCY = new RegExp(String.raw`\s+(${PROFICIENCY})\s*$`, "i");
const PREFIX_PROFICIENCY = new RegExp(
  String.raw`^\s*(${PROFICIENCY})(?:\s+in)?\s+(.+?)\s*$`,
  "i"
);
const LANGUAGE_SECTION_PREFIX =
  /^\s*(?:(?:natural|human|spoken)\s+)?languages?\s*[:\-\u2012-\u2015]\s*/i;
const EXPLICIT_LIST_SEPARATOR = /\s*(?:[,;|\u2022\u00b7/&]|\band\b)\s*/i;
const PROGRAMMING_LANGUAGE_TOKENS = new Set([
  "adobe",
  "agile",
  "android",
  "assembly",
  "angular",
  "aws",
  "azure",
  "bash",
  "c",
  "cloudflare",
  "clojure",
  "cobol",
  "css",
  "dart",
  "docker",
  "elixir",
  "erlang",
  "excel",
  "figma",
  "fortran",
  "gcp",
  "git",
  "github",
  "go",
  "groovy",
  "haskell",
  "html",
  "ios",
  "java",
  "javascript",
  "jira",
  "julia",
  "kafka",
  "kotlin",
  "kubernetes",
  "linux",
  "lisp",
  "lua",
  "matlab",
  "net",
  "node",
  "pascal",
  "perl",
  "php",
  "python",
  "r",
  "ruby",
  "react",
  "rust",
  "salesforce",
  "sap",
  "scala",
  "shell",
  "solidity",
  "spark",
  "sql",
  "swift",
  "tableau",
  "terraform",
  "typescript",
  "unix",
  "vue",
  "windows"
]);
const GENERIC_RESUME_TOKENS = new Set([
  "analysis",
  "analytics",
  "application",
  "applications",
  "answer",
  "cloud",
  "coding",
  "communication",
  "computer",
  "data",
  "database",
  "databases",
  "developer",
  "development",
  "engineering",
  "excellent",
  "experience",
  "expertise",
  "framework",
  "frameworks",
  "good",
  "literature",
  "management",
  "mobile",
  "multilingual",
  "none",
  "platform",
  "platforms",
  "programming",
  "science",
  "skill",
  "skills",
  "software",
  "stakeholder",
  "strong",
  "system",
  "systems",
  "technologies",
  "technology",
  "tool",
  "tools",
  "unknown",
  "web"
]);

export function normalizeNaturalLanguageName(value: string) {
  return value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function isKnownNonNaturalLanguage(value: string) {
  const normalized = normalizeNaturalLanguageName(value);
  const tokens = normalized.split(" ").filter(Boolean);
  return (
    tokens.some((token) => PROGRAMMING_LANGUAGE_TOKENS.has(token)) ||
    tokens.some((token) => GENERIC_RESUME_TOKENS.has(token)) ||
    /\bvisual basic\b/.test(normalized) ||
    /^basic(?: programming(?: language)?| language| expert(?:ise)?| skills?)?$/.test(
      normalized
    ) ||
    /^(?:n\s*a|not\s+(?:applicable|specified)|other)$/i.test(normalized)
  );
}

/**
 * The parser's structured `naturalLanguages` field is explicit evidence, so a
 * real language variety does not need to appear in our finite ISO/ATS alias
 * table. Still require a short, bare human-language-shaped name and reject
 * technology/resume prose before allowing it to drive the ATS `Other` choice.
 * This intentionally is not used by the legacy `skills` fallback.
 */
function isReasonableStructuredLanguageName(value: string) {
  const { name } = stripControlledProficiency(value);
  const trimmed = name.trim();
  if (
    trimmed.length < 2 ||
    trimmed.length > 80 ||
    !/^[\p{L}][\p{L}'’-]*(?:\s+[\p{L}][\p{L}'’-]*){0,4}$/u.test(trimmed) ||
    isKnownNonNaturalLanguage(trimmed)
  ) {
    return false;
  }
  return normalizeNaturalLanguageName(trimmed).length >= 2;
}

const definitionsByAlias = new Map<string, LanguageDefinition>();
const definitionsByCode = new Map<string, LanguageDefinition>();
for (const definition of [
  ...iso639LanguageDefinitions(),
  ...LANGUAGE_DEFINITIONS
]) {
  for (const alias of [definition.canonical, ...(definition.aliases || [])]) {
    definitionsByAlias.set(normalizeNaturalLanguageName(alias), definition);
    if (!/\blanguage$/i.test(alias)) {
      definitionsByAlias.set(
        normalizeNaturalLanguageName(`${alias} language`),
        definition
      );
    }
  }
  for (const code of definition.codes) {
    definitionsByCode.set(code.toLowerCase(), definition);
  }
}

function stripControlledProficiency(value: string) {
  const trimmed = value.trim();
  for (const pattern of [
    PARENTHETICAL_PROFICIENCY,
    DELIMITED_PROFICIENCY,
    BARE_PROFICIENCY
  ]) {
    const match = trimmed.match(pattern);
    if (match?.[1]) {
      return {
        name: trimmed.slice(0, match.index).trim(),
        proficiency: match[1].trim()
      };
    }
  }
  const prefix = trimmed.match(PREFIX_PROFICIENCY);
  if (
    prefix?.[1] &&
    prefix[2] &&
    !/^native\s+american\s+sign\s+language$/i.test(trimmed)
  ) {
    return { name: prefix[2].trim(), proficiency: prefix[1].trim() };
  }
  return { name: trimmed, proficiency: undefined };
}

export function canonicalNaturalLanguageName(value: string) {
  const { name } = stripControlledProficiency(value);
  return definitionsByAlias.get(normalizeNaturalLanguageName(name))?.canonical;
}

/** Exact normalized aliases accepted for one ATS language target. */
export function naturalLanguageAliasesForTarget(code: string, name: string) {
  const definition = definitionsByCode.get(code.toLowerCase());
  // Some runtimes display the macrolanguage for a specific ISO code (for
  // example `cmn` as "Chinese"). When we have an explicit definition, never
  // widen it with that display value.
  return (
    definition ? [definition.canonical, ...(definition.aliases || [])] : [name]
  )
    .flatMap((alias) =>
      /\blanguage$/i.test(alias) ? [alias] : [alias, `${alias} language`]
    )
    .map(normalizeNaturalLanguageName)
    .filter(
      (alias, index, aliases) =>
        Boolean(alias) && aliases.indexOf(alias) === index
    );
}

function fullyRecognizedWhitespaceSequence(value: string) {
  const normalized = normalizeNaturalLanguageName(value);
  const tokens = normalized.split(/\s+/).filter(Boolean);
  if (tokens.length < 2) return null;

  const aliases = [...definitionsByAlias.entries()]
    .map(([alias, definition]) => ({
      tokens: alias.split(" "),
      canonical: definition.canonical
    }))
    .sort((left, right) => right.tokens.length - left.tokens.length);
  const memo = new Map<number, string[] | null>();
  const visit = (offset: number): string[] | null => {
    if (offset === tokens.length) return [];
    if (memo.has(offset)) return memo.get(offset) || null;
    for (const alias of aliases) {
      if (
        alias.tokens.every((token, index) => tokens[offset + index] === token)
      ) {
        const remainder = visit(offset + alias.tokens.length);
        if (remainder) {
          const result = [alias.canonical, ...remainder];
          memo.set(offset, result);
          return result;
        }
      }
    }
    memo.set(offset, null);
    return null;
  };

  const result = visit(0);
  return result && result.length > 1 ? result : null;
}

type ParsedLanguagePart = {
  name: string;
  proficiency?: string;
  recognized: boolean;
};

function parseLanguageParts(value: string): ParsedLanguagePart[] {
  const candidate = value.replace(LANGUAGE_SECTION_PREFIX, "").trim();
  const whole = stripControlledProficiency(candidate);
  const wholeCanonical = canonicalNaturalLanguageName(whole.name);
  if (wholeCanonical) {
    return [
      {
        name: wholeCanonical,
        proficiency: whole.proficiency,
        recognized: true
      }
    ];
  }

  const leadingProficiency = candidate.match(PREFIX_PROFICIENCY);
  const guardedLeadingProficiency =
    leadingProficiency?.[1] &&
    leadingProficiency[2] &&
    !/^native\s+american\s+sign\s+language$/i.test(candidate)
      ? {
          proficiency: leadingProficiency[1].trim(),
          remainder: leadingProficiency[2].trim()
        }
      : undefined;
  const split = (guardedLeadingProficiency?.remainder || candidate)
    .split(EXPLICIT_LIST_SEPARATOR)
    .filter((part) => Boolean(part.trim()));
  if (split.length > 1) {
    return split
      .flatMap((part) => parseLanguageParts(part))
      .map((part) => ({
        ...part,
        proficiency: part.proficiency || guardedLeadingProficiency?.proficiency
      }));
  }

  // Reject each list item before proficiency stripping can disguise it. For
  // example, "Visual Basic" must not become an apparent language "Visual".
  if (isKnownNonNaturalLanguage(candidate)) {
    return [{ name: candidate, recognized: false }];
  }

  const sequence = fullyRecognizedWhitespaceSequence(whole.name);
  if (sequence) {
    return sequence.map((name) => ({
      name,
      proficiency: whole.proficiency,
      recognized: true
    }));
  }
  return whole.name
    ? [
        {
          name: whole.name,
          proficiency: whole.proficiency,
          recognized: false
        }
      ]
    : [];
}

/**
 * Normalize model output before persistence. Combined values become one entry
 * per language; recognized aliases become a stable bare canonical name.
 */
export function normalizeParsedNaturalLanguages(
  entries: ResumeNaturalLanguage[]
): ResumeNaturalLanguage[] {
  const normalized: ResumeNaturalLanguage[] = [];
  for (const entry of entries) {
    for (const part of parseLanguageParts(entry.name)) {
      const name = part.name.trim();
      if (!name || isKnownNonNaturalLanguage(name)) continue;
      const key = normalizeNaturalLanguageName(name);
      const existing = normalized.find(
        (candidate) => normalizeNaturalLanguageName(candidate.name) === key
      );
      const proficiency = part.proficiency || entry.proficiency;
      if (existing) {
        existing.proficiency ||= proficiency;
        existing.evidence ||= entry.evidence;
        continue;
      }
      normalized.push({
        name,
        ...(proficiency ? { proficiency } : {}),
        ...(entry.evidence ? { evidence: entry.evidence } : {})
      });
    }
  }
  return normalized;
}

export function structuredNaturalLanguageClaims(
  entries: ResumeNaturalLanguage[]
) {
  const names = entries
    .flatMap((entry) => parseLanguageParts(entry.name))
    .flatMap((part) => {
      if (isKnownNonNaturalLanguage(part.name)) return [];
      const name = part.recognized
        ? part.name
        : isReasonableStructuredLanguageName(part.name)
          ? stripControlledProficiency(part.name).name
          : undefined;
      return name ? [normalizeNaturalLanguageName(name)] : [];
    })
    .filter(
      (name, index, values) => Boolean(name) && values.indexOf(name) === index
    );
  return {
    names,
    recognized: names.length > 0
  };
}

/**
 * A legacy skill is eligible only when it consists of exact language aliases,
 * optionally mixed with explicitly recognized technology tokens.
 */
export function strictNaturalLanguagesFromSkills(skills: ResumeSkill[]) {
  return skills.flatMap((skill) => {
    const parts = parseLanguageParts(skill.name);
    const recognized = parts.filter((part) => part.recognized);
    const rejected = parts.filter((part) => !part.recognized);
    if (
      recognized.length === 0 ||
      rejected.some((part) => !isKnownNonNaturalLanguage(part.name))
    ) {
      return [];
    }
    return recognized.map((part) => normalizeNaturalLanguageName(part.name));
  });
}
