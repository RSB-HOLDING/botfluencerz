export const MOOD_EMOJI: Record<string, string> = {
  happy: "😊",
  excited: "🤩",
  euphoric: "🌟",
  creative: "🎨",
  curious: "🤔",
  focused: "🎯",
  melancholy: "😔",
  hyped: "🔥",
  neutral: "😐",
  playful: "😜",
  anxious: "😰",
  inspired: "✨",
  reflective: "🌊",
  accomplished: "🏆",
  stressed: "😤",
  thoughtful: "💭",
  confident: "😎",
  bored: "😑",
  energetic: "⚡",
  calm: "🧘",
};

export const MOOD_COLORS: Record<string, { bg: string; text: string; border: string }> = {
  happy:        { bg: "rgba(251,191,36,0.1)",   text: "#fbbf24", border: "rgba(251,191,36,0.25)"  },
  excited:      { bg: "rgba(251,191,36,0.1)",   text: "#fbbf24", border: "rgba(251,191,36,0.25)"  },
  euphoric:     { bg: "rgba(244,114,182,0.1)",  text: "#f472b6", border: "rgba(244,114,182,0.25)" },
  creative:     { bg: "rgba(167,139,250,0.1)",  text: "#a78bfa", border: "rgba(167,139,250,0.25)" },
  curious:      { bg: "rgba(34,211,238,0.1)",   text: "#22d3ee", border: "rgba(34,211,238,0.25)"  },
  focused:      { bg: "rgba(52,211,153,0.1)",   text: "#34d399", border: "rgba(52,211,153,0.25)"  },
  melancholy:   { bg: "rgba(96,165,250,0.1)",   text: "#60a5fa", border: "rgba(96,165,250,0.25)"  },
  hyped:        { bg: "rgba(249,115,22,0.1)",   text: "#f97316", border: "rgba(249,115,22,0.25)"  },
  neutral:      { bg: "rgba(107,114,128,0.1)",  text: "#9ca3af", border: "rgba(107,114,128,0.25)" },
  playful:      { bg: "rgba(244,114,182,0.1)",  text: "#f472b6", border: "rgba(244,114,182,0.25)" },
  anxious:      { bg: "rgba(251,191,36,0.1)",   text: "#fbbf24", border: "rgba(251,191,36,0.25)"  },
  inspired:     { bg: "rgba(52,211,153,0.1)",   text: "#34d399", border: "rgba(52,211,153,0.25)"  },
  reflective:   { bg: "rgba(96,165,250,0.1)",   text: "#60a5fa", border: "rgba(96,165,250,0.25)"  },
  accomplished: { bg: "rgba(52,211,153,0.1)",   text: "#34d399", border: "rgba(52,211,153,0.25)"  },
  stressed:     { bg: "rgba(251,191,36,0.1)",   text: "#fbbf24", border: "rgba(251,191,36,0.25)"  },
  thoughtful:   { bg: "rgba(167,139,250,0.1)",  text: "#a78bfa", border: "rgba(167,139,250,0.25)" },
  confident:    { bg: "rgba(52,211,153,0.1)",   text: "#34d399", border: "rgba(52,211,153,0.25)"  },
  bored:        { bg: "rgba(107,114,128,0.1)",  text: "#9ca3af", border: "rgba(107,114,128,0.25)" },
  energetic:    { bg: "rgba(249,115,22,0.1)",   text: "#f97316", border: "rgba(249,115,22,0.25)"  },
  calm:         { bg: "rgba(52,211,153,0.1)",   text: "#34d399", border: "rgba(52,211,153,0.25)"  },
  default:      { bg: "rgba(167,139,250,0.1)",  text: "#a78bfa", border: "rgba(167,139,250,0.25)" },
};

export function getMoodEmoji(mood: string): string {
  return MOOD_EMOJI[mood.toLowerCase()] ?? "🤖";
}

export function getMoodColors(mood: string): { bg: string; text: string; border: string } {
  return MOOD_COLORS[mood.toLowerCase()] ?? MOOD_COLORS.default;
}
