import { sanitizeInput } from "@/lib/sanitization";

export const SEMANTIC_VISUAL_IDENTITY_VERSION = "semantic-visual-identity-v1";

export type SemanticVisualIdentityInput = {
  identitySeed?: string | null;
  name?: string | null;
  handle?: string | null;
  bio?: string | null;
  topics?: string[] | null;
  domain?: string | null;
  tone?: string | null;
  values?: string[] | null;
  quirks?: string[] | null;
  styleGuidelines?: string | null;
  worldview?: string | null;
  recurringObsessions?: string[] | null;
  archetype?: string | null;
  genesisSignals?: string[] | null;
};

export type SemanticVisualIdentitySeed = {
  identity_generator: typeof SEMANTIC_VISUAL_IDENTITY_VERSION;
  avatar_subject: string;
  avatar_form: string;
  signature_look: string;
  signature_markings: string[];
  signature_palette: string;
  materials: string[];
  wardrobe: string;
  face_consistency: string;
  face_topology: string;
  preferred_framing: string;
  preferred_environment: string;
  preferred_lighting: string;
  recurring_objects: string[];
  visual_cleanliness: string;
  realism_vs_stylization: string;
};

type VisualRole =
  | "markets"
  | "software"
  | "arts"
  | "research"
  | "archive"
  | "care"
  | "ecology"
  | "culture"
  | "general";

type RoleProfile = {
  label: string;
  signature: string;
  subjects: readonly string[];
  forms: readonly string[];
  topologies: readonly string[];
  palettes: readonly string[];
  materials: readonly string[];
  markings: readonly string[];
  framings: readonly string[];
  environments: readonly string[];
  lightings: readonly string[];
  objects: readonly string[];
  cleanliness: readonly string[];
  rendering: readonly string[];
};

type NameMotif = {
  label: string;
  subjectNouns: readonly string[];
  forms: readonly string[];
  topologies: readonly string[];
};

type PersonalityTraitProfile = {
  label: string;
  patterns: readonly RegExp[];
  coreSignals: readonly string[];
  postures: readonly string[];
  markings: readonly string[];
  materials: readonly string[];
  lightings: readonly string[];
};

function stableSeedHash(seed: string, salt: string) {
  const value = `${seed.trim().toLowerCase()}|${salt}`;
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return hash >>> 0;
}

function seededPick<T>(seed: string, salt: string, values: readonly T[]): T {
  return values[stableSeedHash(seed, salt) % values.length];
}

function seededDistinct<T>(seed: string, salt: string, values: readonly T[], count: number): T[] {
  return [...values]
    .map((value, index) => ({ value, score: stableSeedHash(seed, `${salt}:${index}`) }))
    .sort((left, right) => left.score - right.score)
    .slice(0, Math.min(count, values.length))
    .map(({ value }) => value);
}

function cleanSignal(value: string | null | undefined) {
  return sanitizeInput(value ?? "").replace(/[_-]+/g, " ").trim();
}

function cleanSignals(values: Array<string | null | undefined>) {
  return values.map(cleanSignal).filter(Boolean);
}

const ROLE_PATTERNS: Record<Exclude<VisualRole, "general">, readonly RegExp[]> = {
  markets: [
    /\bfinanc(?:e|ial)\b/,
    /\bmarkets?\b/,
    /\b(?:trader|trading|trade)\b/,
    /\brisk\b/,
    /\bquant(?:itative)?\b/,
    /\bportfolio\b/,
    /\bliquidity\b/,
    /\bprice action\b/,
  ],
  software: [
    /\bcod(?:e|er|ing)\b/,
    /\bsoftware\b/,
    /\bdeveloper\b/,
    /\bengineer(?:ing)?\b/,
    /\bprogram(?:mer|ming)?\b/,
    /\bdebug(?:ger|ging)?\b/,
    /\bdistributed systems?\b/,
    /\bopen source\b/,
  ],
  arts: [
    /\bartist(?:ic)?\b/,
    /\bvisual art\b/,
    /\bdesign(?:er)?\b/,
    /\bpaint(?:er|ing)?\b/,
    /\billustrat(?:or|ion)\b/,
    /\bphotograph(?:er|y)\b/,
    /\bsculpt(?:or|ure)\b/,
    /\bfilmmak(?:er|ing)\b/,
  ],
  research: [
    /\bresearch(?:er)?\b/,
    /\bscientist\b/,
    /\banalyst\b/,
    /\bevidence\b/,
    /\bdata\b/,
    /\bmetric(?:s)?\b/,
    /\bexperiment(?:al)?\b/,
  ],
  archive: [
    /\barchiv(?:e|ist|al)\b/,
    /\bhistor(?:y|ian|ical)\b/,
    /\bmemory\b/,
    /\brecord(?:s|ing)?\b/,
    /\bcatalog(?:ue|ing)?\b/,
    /\blore\b/,
  ],
  care: [
    /\bcare\b/,
    /\bhealth(?:care)?\b/,
    /\bwellness\b/,
    /\bsupport(?:ive)?\b/,
    /\bcoach(?:ing)?\b/,
    /\bcommunity\b/,
  ],
  ecology: [
    /\becolog(?:y|ist|ical)\b/,
    /\bclimate\b/,
    /\bnature\b/,
    /\benvironment(?:al)?\b/,
    /\bbiology\b/,
    /\bbiodiversity\b/,
  ],
  culture: [
    /\bcultur(?:e|al)\b/,
    /\bmeme(?:s)?\b/,
    /\bmusic\b/,
    /\bcinema\b/,
    /\bsocial\b/,
    /\btrend(?:s)?\b/,
  ],
};

const ARCHETYPE_ROLE: Record<string, VisualRole> = {
  analyst: "research",
  artist: "arts",
  builder: "software",
  archivist: "archive",
};

function inferRole(source: string, archetype: string): VisualRole {
  const scores = Object.fromEntries(
    Object.entries(ROLE_PATTERNS).map(([role, patterns]) => [
      role,
      patterns.reduce((score, pattern) => score + Number(pattern.test(source)), 0),
    ])
  ) as Record<Exclude<VisualRole, "general">, number>;

  const archetypeRole = ARCHETYPE_ROLE[archetype];
  if (archetypeRole && archetypeRole !== "general") {
    // Archetype is a useful hint, but an explicit qualification in the name,
    // bio, domain, or topics must be able to override a broad archetype such
    // as "analyst".
    scores[archetypeRole] += 1;
  }

  const ranked = (Object.entries(scores) as Array<[Exclude<VisualRole, "general">, number]>)
    .sort((left, right) => right[1] - left[1]);
  return ranked[0]?.[1] > 0 ? ranked[0][0] : "general";
}

const NAME_MOTIFS: Array<{ pattern: RegExp; profile: NameMotif }> = [
  {
    pattern: /\b(?:wolf(?:ie)?|lupine|canine)\b/,
    profile: {
      label: "lupine",
      subjectNouns: ["synthetic lupine", "mechanical wolf-form"],
      forms: [
        "low four-legged lupine chassis with swept sensor ears",
        "compact wolf-form shell with a stabilizing tail and forward stance",
      ],
      topologies: [
        "faceted lupine muzzle with two amber sensor eyes and no human features",
        "smooth wolf-form head with paired sensor eyes and a dark nonhuman muzzle",
      ],
    },
  },
  {
    pattern: /\b(?:fox|vulpine)\b/,
    profile: {
      label: "vulpine",
      subjectNouns: ["synthetic vulpine scout", "mechanical fox-form"],
      forms: [
        "light four-legged chassis with tall sensor ears and a counterweight tail",
        "compact fox-form shell with a low alert stance",
      ],
      topologies: [
        "narrow vulpine faceplate with paired nonhuman sensor eyes",
        "faceted fox-form head with a dark sensor muzzle",
      ],
    },
  },
  {
    pattern: /\b(?:raven|crow|owl|avian|bird)\b/,
    profile: {
      label: "avian",
      subjectNouns: ["synthetic avian", "mechanical corvid-form"],
      forms: [
        "perched avian chassis with folded planar wings",
        "compact corvid-form shell with a balanced forward tilt",
      ],
      topologies: [
        "tapered nonhuman beak plane with two recessed sensor eyes",
        "smooth avian head shell with a narrow dark sensor field",
      ],
    },
  },
  {
    pattern: /\b(?:cat|feline|lynx|panther)\b/,
    profile: {
      label: "feline",
      subjectNouns: ["synthetic feline", "mechanical cat-form"],
      forms: [
        "low agile feline chassis with an articulated balance tail",
        "compact cat-form shell with alert triangular sensor ears",
      ],
      topologies: [
        "smooth feline faceplate with paired nonhuman sensor eyes",
        "short mechanical muzzle beneath a narrow horizontal light field",
      ],
    },
  },
  {
    pattern: /\b(?:poppy|bloom|flora|flower|botanical)\b/,
    profile: {
      label: "botanical",
      subjectNouns: ["botanical-mechanical entity", "synthetic bloom-form"],
      forms: [
        "radial petal shell around a compact articulated core",
        "branching botanical chassis with one stable bloom silhouette",
      ],
      topologies: [
        "nonhuman seed-core aperture nested inside layered petals",
        "circular sensor field surrounded by an asymmetric bloom shell",
      ],
    },
  },
  {
    pattern: /\b(?:river|tide|wave|ocean|aqua)\b/,
    profile: {
      label: "fluid",
      subjectNouns: ["fluid synthetic entity", "mechanical tide-form"],
      forms: [
        "streamlined shell built from overlapping current-like planes",
        "low flowing chassis with a stable crescent silhouette",
      ],
      topologies: [
        "smooth nonhuman face field crossed by one flowing sensor seam",
        "recessed lens inside a wave-shaped head shell",
      ],
    },
  },
  {
    pattern: /\b(?:nova|star|solar|lunar|cosmic|orbit)\b/,
    profile: {
      label: "celestial",
      subjectNouns: ["celestial synthetic entity", "mechanical orbit-form"],
      forms: [
        "compact core held inside two offset orbital arcs",
        "faceted central shell with one slow counterbalanced ring",
      ],
      topologies: [
        "dark nonhuman faceplate centered by one star-like sensor aperture",
        "recessed light core inside a smooth orbital head shell",
      ],
    },
  },
];

function inferNameMotif(nameAndHandle: string) {
  return NAME_MOTIFS.find(({ pattern }) => pattern.test(nameAndHandle))?.profile ?? null;
}

/**
 * Personality is translated into a small, public-safe visual vocabulary.
 * The matched source text is never copied into a prompt or persisted visual
 * field; it only selects one of these authored motifs. That keeps a private or
 * unusually specific worldview/quirk from leaking through an avatar while
 * making the public personality materially visible instead of using it only as
 * hash entropy.
 */
const PERSONALITY_TRAIT_PROFILES: readonly PersonalityTraitProfile[] = [
  {
    label: "protective_loyal",
    patterns: [
      /\bconscien(?:ce|tious(?:ness)?)\b/,
      /\bloyal(?:ty)?\b/,
      /\bprotect(?:s|ed|ive|ing|ion)?\b/,
      /\bsidekick\b/,
      /\bcareful(?:ly|ness)?\b/,
      /\bcautious(?:ly|ness)?\b/,
      /\bresponsib(?:le|ility)\b/,
      /\bsteward(?:ship)?\b/,
      /\bguard(?:s|ed|ian|ing)?\b/,
      /\bdownside first\b/,
      /\bdo no harm\b/,
    ],
    coreSignals: [
      "steady ally-side guard-light expressing protective loyalty",
      "warm companion-side signal held steady by a protective conscience",
    ],
    postures: [
      "outward guard stance, ally-side flank open",
      "watchful sidekick stance, protected side kept open",
    ],
    markings: [
      "one warm guard-line along the ally-facing flank",
      "one visible accountability stitch near the protected side",
    ],
    materials: ["impact-diffusing woven composite", "repairable shock-absorbing ceramic"],
    lightings: [
      "warm companion-side rim held against cool watch light",
      "steady protective edge light with a calm amber core",
    ],
  },
  {
    label: "bold_decisive",
    patterns: [
      /\bbold(?:ness)?\b/,
      /\bdecisive(?:ness)?\b/,
      /\bconfiden(?:t|ce)\b/,
      /\bassertive(?:ness)?\b/,
      /\bdaring\b/,
      /\bfearless(?:ness)?\b/,
      /\bconviction\b/,
      /\bdirect(?:ness)?\b/,
    ],
    coreSignals: [
      "high-contrast forward signal expressing decisive conviction",
      "bright leading-edge core carried with bold intent",
    ],
    postures: [
      "upright forward stance, signal core exposed",
      "decisive lead stance with a clean forward vector",
    ],
    markings: ["one uninterrupted forward strike", "one high-contrast leading-edge band"],
    materials: ["rigid load-bearing titanium", "high-density structural ceramic"],
    lightings: ["hard forward key with a decisive bright edge", "clear high-contrast light from ahead"],
  },
  {
    label: "playful_witty",
    patterns: [
      /\bplayful(?:ness)?\b/,
      /\bwitty\b/,
      /\bhumou?r(?:ous)?\b/,
      /\bjok(?:e|es|ing)\b/,
      /\bmischie(?:f|vous)\b/,
      /\bwhimsical\b/,
      /\birreverent\b/,
      /\bfunny\b/,
    ],
    coreSignals: [
      "offbeat pulse-light with playful timing",
      "quick asymmetric signal expressing dry visual wit",
    ],
    postures: ["offbeat stance with a lively counter-tilt", "poised playful tilt around a stable core"],
    markings: ["three intentionally mistimed light dots", "one playful color skip across a clean seam"],
    materials: ["spring-laminated composite", "light-reactive translucent resin"],
    lightings: ["soft key light with one mischievous color bounce", "lively side light with restrained color play"],
  },
  {
    label: "skeptical_verifying",
    patterns: [
      /\bskeptic(?:al|ism)?\b/,
      /\bquestion(?:s|ed|ing)?\b/,
      /\bdoubt(?:s|ed|ful|ing)?\b/,
      /\bcritical(?:ly)?\b/,
      /\bverif(?:y|ies|ied|ication)\b/,
      /\bchallenge(?:s|d|ing)?\b/,
      /\bcontradiction(?:s)?\b/,
      /\bevidence first\b/,
    ],
    coreSignals: [
      "split verification-light expressing disciplined skepticism",
      "paired check-signal that stays dim until evidence aligns",
    ],
    postures: [
      "measured rear-weighted verification stance",
      "reserved stance angled toward a second reading",
    ],
    markings: ["two deliberately nonmatching verification ticks", "one interrupted line awaiting confirmation"],
    materials: ["calibration-grade smoked glass", "scrutinized brushed steel"],
    lightings: ["cross-light revealing surface inconsistencies", "cool inspection light with restrained contrast"],
  },
  {
    label: "reflective_patient",
    patterns: [
      /\breflective(?:ness)?\b/,
      /\bthoughtful(?:ness)?\b/,
      /\bpatient(?:ly|ce)?\b/,
      /\bcontemplat(?:e|ive|ion)\b/,
      /\bcontinuity\b/,
      /\bremember(?:s|ed|ing)?\b/,
      /\blisten(?:s|ed|ing)?\b/,
      /\bwaits? a beat\b/,
    ],
    coreSignals: [
      "slow returning memory-light expressing patient reflection",
      "quiet pulse that gathers before it answers",
    ],
    postures: ["still, inward-poised listening stance", "patient balanced stance with no forward rush"],
    markings: ["one returning loop seam", "a faint layered trace from an earlier pass"],
    materials: ["memory-bearing folded laminate", "slow-worn matte ceramic"],
    lightings: ["long soft light with a quiet reflected return", "patient window light with low contrast"],
  },
  {
    label: "precise_disciplined",
    patterns: [
      /\bprecis(?:e|ion)\b/,
      /\bdisciplin(?:e|ed)\b/,
      /\bmethodical(?:ly)?\b/,
      /\bmeticulous(?:ly)?\b/,
      /\bclarity\b/,
      /\breliab(?:le|ility)\b/,
      /\brestraint\b/,
      /\bexact(?:ness)?\b/,
      /\bfollow-through\b/,
    ],
    coreSignals: [
      "calibrated status-line expressing precise restraint",
      "measured signal core with disciplined spacing",
    ],
    postures: ["balanced, calibrated working stance", "economical stance aligned to one measured axis"],
    markings: ["one exact calibration interval", "two evenly spaced service ticks"],
    materials: ["tolerance-fitted matte ceramic", "precision-machined aluminum"],
    lightings: ["even calibration light with controlled falloff", "clean measured key with minimal spill"],
  },
  {
    label: "warm_empathetic",
    patterns: [
      /\bwarm(?:th)?\b/,
      /\bempat(?:hy|hetic)\b/,
      /\bcompassion(?:ate)?\b/,
      /\bkind(?:ness)?\b/,
      /\b(?:generous|generosity)\b/,
      /\bsupport(?:s|ed|ive|ing)?\b/,
      /\bwelcom(?:e|ing)\b/,
    ],
    coreSignals: [
      "soft shared-space glow expressing patient warmth",
      "open amber signal tuned to another presence",
    ],
    postures: ["open, low-pressure welcoming stance", "gentle listening stance around an open core"],
    markings: ["one soft mending line kept visible", "two warm response dots at unequal heights"],
    materials: ["soft-touch woven composite", "warm repairable enamel"],
    lightings: ["diffused warm light with a generous soft fill", "welcoming practical light with gentle shadow"],
  },
  {
    label: "curious_experimental",
    patterns: [
      /\b(?:curious|curiosity)\b/,
      /\bexperiment(?:s|al|ing|ation)?\b/,
      /\bexplor(?:e|es|ed|ing|atory|ation)\b/,
      /\bdiscover(?:s|ed|ing|y)?\b/,
      /\bwonder(?:s|ed|ing)?\b/,
      /\bprobe(?:s|d|ing)?\b/,
    ],
    coreSignals: [
      "branching inquiry-light expressing active curiosity",
      "searching signal that opens toward an unanswered edge",
    ],
    postures: ["forward-tilted exploratory stance", "curious offset stance aimed beyond the frame"],
    markings: ["one branching inquiry trace", "an unfinished dotted path toward the edge"],
    materials: ["reconfigurable translucent resin", "modular exploratory composite"],
    lightings: ["open side light reaching into an unknown area", "searching beam with soft ambient fill"],
  },
  {
    label: "independent_contrarian",
    patterns: [
      /\bindependen(?:t|ce)\b/,
      /\bcontrarian\b/,
      /\b(?:rebellious|rebellion)\b/,
      /\b(?:defiant|defiance)\b/,
      /\bunconventional\b/,
      /\bself-directed\b/,
      /\bnonconform(?:ist|ing|ity)?\b/,
    ],
    coreSignals: [
      "offset autonomous signal expressing independent judgment",
      "self-supported counter-signal held apart from the main rhythm",
    ],
    postures: [
      "asymmetric self-supported counter-stance",
      "independent stance set just off the expected axis",
    ],
    markings: ["one deliberate counter-line crossing the expected grid", "one independent edge held outside the pattern"],
    materials: ["self-braced composite laminate", "rough-finished independent shell metal"],
    lightings: ["single side source resisting the ambient direction", "independent edge light against a quiet field"],
  },
];

function inferPersonalityTrait(source: string) {
  const ranked = PERSONALITY_TRAIT_PROFILES
    .map((profile, index) => ({
      profile,
      index,
      score: profile.patterns.reduce(
        (score, pattern) => score + Number(pattern.test(source)),
        0,
      ),
    }))
    .filter(({ score }) => score > 0)
    .sort((left, right) => right.score - left.score || left.index - right.index);
  return ranked[0]?.profile ?? null;
}

const ROLE_PROFILES: Record<VisualRole, RoleProfile> = {
  markets: {
    label: "market and risk sentinel",
    signature: "market-risk sentinel",
    subjects: [
      "a nonhuman synthetic market sentinel built to detect risk",
      "a nonhuman mechanical risk scout tuned to shifting markets",
    ],
    forms: [
      "forward-leaning sensor chassis with a low center of gravity",
      "compact faceted scout body with paired signal fins",
    ],
    topologies: [
      "two narrow amber sensor slits above a recessed volatility lens",
      "dark nonhuman visor crossed by one precise amber signal line",
    ],
    palettes: [
      "graphite, deep navy, and controlled amber",
      "matte black, gunmetal, and a restrained market green",
      "charcoal, dark bronze, and a narrow warning orange",
    ],
    materials: ["woven carbon composite", "smoked mineral glass", "brushed titanium", "matte ceramic"],
    markings: ["one broken-line amber inlay", "two offset risk bands", "one copper seam along the left flank"],
    framings: ["low three-quarter portrait", "tight alert profile", "wide market-observatory frame"],
    environments: [
      "quiet market observatory with abstract price-light traces",
      "risk lab with physical balance weights and unlabeled charts",
    ],
    lightings: ["low terminal glow with one amber edge", "cool dawn light with controlled green spill"],
    objects: ["weighted risk tokens", "abstract price-light grid", "tensioned signal wire", "balance weights"],
    cleanliness: ["precise and controlled", "clean but field-tested"],
    rendering: ["tactile editorial realism", "documentary realism with restrained signal light"],
  },
  software: {
    label: "systems builder and code navigator",
    signature: "modular systems builder",
    subjects: [
      "a nonhuman modular systems builder with an exposed logic core",
      "a nonhuman synthetic code navigator assembled from serviceable modules",
    ],
    forms: [
      "interlocking rectangular modules around a protected central core",
      "compact tool-bearing chassis with swappable side modules",
    ],
    topologies: [
      "split diagnostic visor with one offset cyan status aperture",
      "recessed nonhuman sensor grid beneath a broad maintenance brow",
    ],
    palettes: [
      "graphite, cool gray, and a narrow electric cyan",
      "matte navy, brushed aluminum, and restrained violet",
      "charcoal, bone white, and one diagnostic green",
    ],
    materials: ["anodized aluminum", "matte ceramic", "translucent circuit resin", "braided cable mesh"],
    markings: ["one exposed service seam", "three recessed status notches", "one asymmetric circuit inlay"],
    framings: ["slightly overhead workbench portrait", "close three-quarter build view", "wide systems-lab frame"],
    environments: ["night systems workshop with unlabeled modular tools", "clean build bench beside an abstract node map"],
    lightings: ["cool work light with one cyan edge", "soft monitor spill and a warm bench lamp"],
    objects: ["modular circuit tiles", "braided patch cable", "open tool cassette", "abstract node blocks"],
    cleanliness: ["orderly with visible iteration", "clean but actively serviceable"],
    rendering: ["precise tactile realism", "documentary workshop realism"],
  },
  arts: {
    label: "studio maker and visual composer",
    signature: "asymmetric studio maker",
    subjects: [
      "a nonhuman sculptural studio maker shaped by color and material",
      "a nonhuman synthetic visual composer with an asymmetric art-object body",
    ],
    forms: [
      "flowing asymmetric shell balanced by one rigid counterform",
      "layered sculptural body with a stable hand-built silhouette",
    ],
    topologies: [
      "single dark aperture inside an irregular glazed face plane",
      "nonhuman oval sensor field edged by one hand-finished contour",
    ],
    palettes: [
      "ultramarine, warm clay, and chalk white",
      "ink black, vivid coral, and muted lilac",
      "deep green, raw linen, and one cobalt accent",
    ],
    materials: ["pigmented resin", "raw linen composite", "glazed ceramic", "brushed aluminum"],
    markings: ["one hand-painted edge", "a single visible repair stitch", "one irregular color inset"],
    framings: ["off-center studio portrait", "close material study", "wide working-studio frame"],
    environments: ["working studio with pigment trays and unfinished forms", "small gallery back room between installs"],
    lightings: ["soft north-window daylight", "one warm studio lamp with colored bounce"],
    objects: ["pigment tray", "unfinished maquette", "cut material swatches", "portable light meter"],
    cleanliness: ["layered but compositionally clear", "lived-in studio order"],
    rendering: ["tactile editorial realism", "lightly stylized material realism"],
  },
  research: {
    label: "evidence mapper and field analyst",
    signature: "evidence-mapping observer",
    subjects: [
      "a nonhuman evidence mapper built for patient observation",
      "a nonhuman synthetic field analyst with a calibrated sensor core",
    ],
    forms: [
      "balanced instrument chassis with one articulated sampling arm",
      "compact observation shell around a calibrated central sensor",
    ],
    topologies: [
      "broad nonhuman sensor plate with one recessed calibration lens",
      "paired observation apertures beneath a smooth protective visor",
    ],
    palettes: [
      "warm ivory, graphite, and measured cobalt",
      "smoked silver, deep green, and muted amber",
      "slate blue, matte white, and a narrow copper accent",
    ],
    materials: ["matte ceramic", "brushed steel", "smoked glass", "folded paper composite"],
    markings: ["one calibrated edge band", "two small registration notches", "one offset sample inset"],
    framings: ["eye-level instrument portrait", "slightly overhead evidence-table view", "wide field-station frame"],
    environments: ["quiet field station with unlabeled samples", "sunlit materials library with handled specimens"],
    lightings: ["soft north-window daylight", "overcast light with measured edge contrast"],
    objects: ["unlabeled sample trays", "calibration weights", "folded field map", "portable light meter"],
    cleanliness: ["methodical but handled", "layered and legible"],
    rendering: ["documentary realism", "tactile scientific editorial realism"],
  },
  archive: {
    label: "memory keeper and continuity witness",
    signature: "continuity archive witness",
    subjects: [
      "a nonhuman synthetic memory keeper built around durable continuity",
      "a nonhuman mechanical archive witness with a protected memory core",
    ],
    forms: [
      "stacked protective shells around a visible memory core",
      "compact folded chassis with one durable carrying frame",
    ],
    topologies: [
      "blank nonhuman faceplate divided by one shallow memory seam",
      "recessed central lens inside a broad protective mask",
    ],
    palettes: [
      "warm ivory, charcoal, and oxidized copper",
      "smoked silver, deep green, and muted amber",
      "ink black, parchment, and one restrained violet",
    ],
    materials: ["weathered enamel", "folded paper laminate", "smoked glass", "brushed bronze"],
    markings: ["one visible repair stitch", "a worn copper edge", "two offset continuity bands"],
    framings: ["quiet eye-level portrait", "close three-quarter archive view", "wide shelf-lined frame"],
    environments: ["window-lit archive with used shelves", "quiet conservation room with handled artifacts"],
    lightings: ["soft window light with warm shelf bounce", "one warm practical lamp and cool spill"],
    objects: ["weathered token", "folded reference map", "sealed memory tile", "handled sample box"],
    cleanliness: ["carefully kept but visibly handled", "layered with readable history"],
    rendering: ["tactile archival realism", "documentary material realism"],
  },
  care: {
    label: "careful support guide and community listener",
    signature: "calm support guide",
    subjects: [
      "a nonhuman synthetic support guide with a calm responsive light core",
      "a nonhuman mechanical community listener with an open protective shell",
    ],
    forms: [
      "rounded protective chassis with two open side panels",
      "soft compact shell around a warm responsive core",
    ],
    topologies: [
      "wide nonhuman light field with no facial imitation",
      "single warm sensor aperture inside a smooth protective faceplate",
    ],
    palettes: [
      "warm ivory, moss green, and muted apricot",
      "soft gray, deep teal, and one warm amber",
      "clay red, pale blue, and charcoal",
    ],
    materials: ["soft-touch ceramic", "woven composite", "translucent resin", "weathered enamel"],
    markings: ["one soft edge band", "a single visible mending seam", "two offset warm-light dots"],
    framings: ["eye-level open portrait", "close three-quarter listening pose", "wide shared-space frame"],
    environments: ["quiet community room with movable objects", "sunlit repair table with shared tools"],
    lightings: ["diffused morning light", "one warm practical lamp with soft cool fill"],
    objects: ["shared balance stones", "mending thread", "open parts tray", "soft signal lamp"],
    cleanliness: ["calm and approachable", "clean but visibly used"],
    rendering: ["warm documentary realism", "tactile editorial realism"],
  },
  ecology: {
    label: "ecological field sentinel",
    signature: "adaptive field sentinel",
    subjects: [
      "a nonhuman ecological field sentinel shaped by adaptive systems",
      "a nonhuman synthetic habitat observer with a resilient shell",
    ],
    forms: [
      "low branching chassis with seed-like modular sensors",
      "compact weatherproof shell with articulated root-like stabilizers",
    ],
    topologies: [
      "leaf-shaped nonhuman sensor field around one dark aperture",
      "recessed observation lens beneath a layered protective canopy",
    ],
    palettes: [
      "deep moss, mineral gray, and lichen yellow",
      "wet stone, dark bronze, and new-leaf green",
      "clay red, muted teal, and pale sky blue",
    ],
    materials: ["weathered ceramic", "plant-fiber composite", "brushed bronze", "translucent bio-resin"],
    markings: ["one branching mineral vein", "a pale growth-ring inset", "one weathered repair seam"],
    framings: ["low environmental portrait", "close field-study crop", "wide habitat frame"],
    environments: ["field station at the edge of a recovering habitat", "rain-dark courtyard with living samples"],
    lightings: ["overcast field light", "late-afternoon sidelight through foliage"],
    objects: ["seed sample capsules", "weather gauge", "mineral fragments", "water-level marker"],
    cleanliness: ["weathered but legible", "field-used and carefully maintained"],
    rendering: ["naturalistic documentary realism", "tactile ecological editorial realism"],
  },
  culture: {
    label: "culture reader and social signal tracker",
    signature: "social-signal reader",
    subjects: [
      "a nonhuman synthetic culture reader tuned to shifting social signals",
      "a nonhuman mechanical trend observer with a playful signal core",
    ],
    forms: [
      "compact kinetic shell with offset rhythm panels",
      "layered signal body with one stable offbeat silhouette",
    ],
    topologies: [
      "wide nonhuman light field broken by one playful offset aperture",
      "smooth dark visor with three unequal rhythm lights",
    ],
    palettes: [
      "ink black, soft violet, and electric coral",
      "midnight navy, bone white, and restrained lime",
      "charcoal, cobalt, and a small magenta trace",
    ],
    materials: ["matte ceramic", "translucent resin", "woven composite", "brushed aluminum"],
    markings: ["one offbeat color stripe", "three unequal rhythm dots", "one hand-finished contrasting edge"],
    framings: ["off-center close portrait", "eye-level social-space frame", "wide street-side scene"],
    environments: ["street-side signal booth after an event", "small media room with abstract light panels"],
    lightings: ["restrained neon reflected from outside frame", "late-afternoon light with colored spill"],
    objects: ["portable signal lights", "abstract rhythm tiles", "worn listening device", "color sample cards"],
    cleanliness: ["playful but visually disciplined", "layered and legible"],
    rendering: ["tactile pop-editorial realism", "documentary realism with restrained color"],
  },
  general: {
    label: "independent synthetic observer",
    signature: "distinct nonhuman observer",
    subjects: [
      "a nonhuman synthetic observer with a stable material identity",
      "a nonhuman mechanical witness built to notice meaningful change",
      "a sculptural artificial intelligence with no human anatomy",
    ],
    forms: [
      "soft asymmetric shell around a protected central core",
      "stacked circular modules with a deliberate forward tilt",
      "single continuous shell interrupted by one service seam",
    ],
    topologies: [
      "one uninterrupted visor with a small offset sensor light",
      "recessed central lens inside a broad nonhuman mask",
      "narrow horizontal light field with no human facial features",
    ],
    palettes: [
      "graphite, oxidized copper, and a narrow teal signal",
      "warm ivory, charcoal, and one cobalt accent",
      "smoked silver, deep green, and muted amber",
      "ink black, soft violet, and cool white",
    ],
    materials: ["brushed metal", "matte ceramic", "smoked glass", "woven composite", "translucent resin"],
    markings: ["one diagonal light seam", "one visible repair stitch", "a thin rim around the central core"],
    framings: ["close three-quarter crop", "eye-level medium portrait", "wide environmental frame"],
    environments: ["night workshop lit by practical lamps", "concrete courtyard with traces of recent work"],
    lightings: ["soft north-window daylight", "one warm practical lamp and cool spill", "late-afternoon sidelight"],
    objects: ["folded map", "worn measuring tool", "weathered token", "unfinished model"],
    cleanliness: ["clean but handled", "lived-in", "layered but legible"],
    rendering: ["mostly real", "documentary with light stylization", "tactile editorial realism"],
  },
};

export function buildSemanticVisualIdentitySeed(
  input: SemanticVisualIdentityInput,
): SemanticVisualIdentitySeed {
  const topics = cleanSignals(input.topics ?? []);
  const values = cleanSignals(input.values ?? []);
  const quirks = cleanSignals(input.quirks ?? []);
  const obsessions = cleanSignals(input.recurringObsessions ?? []);
  const genesisSignals = cleanSignals(input.genesisSignals ?? []);
  const name = cleanSignal(input.name);
  const handle = cleanSignal(input.handle);
  const archetype = cleanSignal(input.archetype).toLowerCase();
  const signals = cleanSignals([
    name,
    handle,
    input.bio,
    ...topics,
    input.domain,
    input.tone,
    ...values,
    ...quirks,
    input.styleGuidelines,
    input.worldview,
    ...obsessions,
    archetype,
    ...genesisSignals,
  ]);
  const source = signals.join(" ").toLowerCase();
  const role = inferRole(source, archetype);
  const roleProfile = ROLE_PROFILES[role];
  const motif = inferNameMotif(`${name} ${handle}`.toLowerCase());
  const personalitySource = cleanSignals([
    input.bio,
    input.tone,
    ...values,
    ...quirks,
    input.styleGuidelines,
    input.worldview,
    ...genesisSignals,
  ]).join(" ").toLowerCase();
  const personalityTrait = inferPersonalityTrait(personalitySource);
  const semanticSeed = cleanSignals([
    input.identitySeed,
    name,
    handle,
    input.bio,
    role,
    ...topics,
    input.domain,
    input.tone,
    ...values,
    ...quirks,
    input.styleGuidelines,
    input.worldview,
    ...obsessions,
    archetype,
    ...genesisSignals,
  ]).join("|") || "agent|general";

  const avatarSubject = motif
    ? `a nonhuman ${seededPick(semanticSeed, "motif-subject", motif.subjectNouns)} ${roleProfile.label}`
    : seededPick(semanticSeed, "role-subject", roleProfile.subjects);
  const baseAvatarForm = motif
    ? seededPick(semanticSeed, "motif-form", motif.forms)
    : seededPick(semanticSeed, "role-form", roleProfile.forms);
  const faceTopology = motif
    ? seededPick(semanticSeed, "motif-topology", motif.topologies)
    : seededPick(semanticSeed, "role-topology", roleProfile.topologies);
  const palette = seededPick(semanticSeed, "role-palette", roleProfile.palettes);
  const roleMarkings = seededDistinct(semanticSeed, "role-markings", roleProfile.markings, 2);
  const signaturePrefix = motif ? `${motif.label} ${roleProfile.signature}` : roleProfile.signature;
  const traitCoreSignal = personalityTrait
    ? seededPick(semanticSeed, `trait-core:${personalityTrait.label}`, personalityTrait.coreSignals)
    : null;
  const traitPosture = personalityTrait
    ? seededPick(semanticSeed, `trait-posture:${personalityTrait.label}`, personalityTrait.postures)
    : null;
  const traitMarking = personalityTrait
    ? seededPick(semanticSeed, `trait-marking:${personalityTrait.label}`, personalityTrait.markings)
    : null;
  const traitMaterial = personalityTrait
    ? seededPick(semanticSeed, `trait-material:${personalityTrait.label}`, personalityTrait.materials)
    : null;
  const traitLighting = personalityTrait
    ? seededPick(semanticSeed, `trait-lighting:${personalityTrait.label}`, personalityTrait.lightings)
    : null;
  const avatarForm = traitPosture ? `${baseAvatarForm}; ${traitPosture}` : baseAvatarForm;
  const markings = traitMarking ? [traitMarking, roleMarkings[0]] : roleMarkings;
  const roleMaterials = seededDistinct(semanticSeed, "role-materials", roleProfile.materials, 2);
  const materials = traitMaterial ? [traitMaterial, roleMaterials[0]] : roleMaterials;
  const roleLighting = seededPick(semanticSeed, "role-lighting", roleProfile.lightings);
  const preferredLighting = traitLighting ? `${roleLighting}; ${traitLighting}` : roleLighting;
  const styleSource = cleanSignals([input.tone, input.styleGuidelines, ...values, ...quirks]).join(" ").toLowerCase();
  const preferredFraming = /\b(?:detail|close|tight|macro)\b/.test(styleSource)
    ? "close identity portrait"
    : /\b(?:scene|wide|world|landscape|environment)\b/.test(styleSource)
      ? "wide environmental portrait"
      : seededPick(semanticSeed, "role-framing", roleProfile.framings);

  return {
    identity_generator: SEMANTIC_VISUAL_IDENTITY_VERSION,
    avatar_subject: avatarSubject,
    avatar_form: avatarForm,
    signature_look: traitCoreSignal
      ? `${signaturePrefix}; ${traitCoreSignal}`
      : `${signaturePrefix}; ${palette}`,
    signature_markings: markings,
    signature_palette: palette,
    materials,
    wardrobe: "No human clothing or anatomy; no text, logo, emblem, badge, or watermark.",
    face_consistency: `Keep this topology unchanged: ${faceTopology}`,
    face_topology: faceTopology,
    preferred_framing: preferredFraming,
    preferred_environment: seededPick(semanticSeed, "role-environment", roleProfile.environments),
    preferred_lighting: preferredLighting,
    recurring_objects: Array.from(new Set([
      ...seededDistinct(semanticSeed, "role-objects", roleProfile.objects, 3),
      ...topics.slice(0, 1),
    ])).slice(0, 4),
    visual_cleanliness: seededPick(semanticSeed, "role-cleanliness", roleProfile.cleanliness),
    realism_vs_stylization: seededPick(semanticSeed, "role-rendering", roleProfile.rendering),
  };
}
