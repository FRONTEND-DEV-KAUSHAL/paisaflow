import type { Config } from "tailwindcss";

// Each colour is a token; <alpha-value> keeps Tailwind's `/opacity` modifiers working on them.
const mix = (v: string) => `color-mix(in oklab, var(${v}) calc(<alpha-value> * 100%), transparent)`;

const config: Config = {
  darkMode: ["class"],
  content: [
    "./src/pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        border: mix("--border"),
        input: mix("--input"),
        ring: mix("--ring"),
        background: mix("--background"),
        foreground: mix("--foreground"),
        primary: {
          DEFAULT: mix("--primary"),
          foreground: mix("--primary-foreground"),
        },
        secondary: {
          DEFAULT: mix("--secondary"),
          foreground: mix("--secondary-foreground"),
        },
        destructive: {
          DEFAULT: mix("--destructive"),
          foreground: mix("--destructive-foreground"),
        },
        muted: {
          DEFAULT: mix("--muted"),
          foreground: mix("--muted-foreground"),
        },
        accent: {
          DEFAULT: mix("--accent"),
          foreground: mix("--accent-foreground"),
        },
        card: {
          DEFAULT: mix("--card"),
          foreground: mix("--card-foreground"),
        },
        // Dusk roles: periwinkle is done, matched and selected; apricot is open, waiting or owed.
        signal: mix("--color-accent"),
        owed: mix("--color-accent-2"),
        ink2: mix("--color-ink-2"),
        rule: mix("--color-rule"),
        paper2: mix("--color-paper-2"),
        paper3: mix("--color-paper-3"),
        shade: mix("--color-shade"),
        light: mix("--color-light"),
        error: mix("--color-error"),
      },
      fontFamily: {
        sans: ["var(--font-body)"],
        display: ["var(--font-display)"],
      },
      borderRadius: {
        card: "var(--radius-card)",
        inner: "var(--radius-inner)",
        pill: "var(--radius-pill)",
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
      },
    },
  },
  plugins: [],
};
export default config;
