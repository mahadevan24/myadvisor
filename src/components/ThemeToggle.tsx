"use client";

import { Moon, Sun } from "lucide-react";
import { useSyncExternalStore } from "react";

const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function isDarkTheme() {
  return document.documentElement.classList.contains("dark");
}

function applyTheme(theme: "light" | "dark") {
  document.documentElement.classList.toggle("dark", theme === "dark");
  document.documentElement.classList.toggle("light", theme === "light");
  localStorage.setItem("myadvisor.theme", theme);
  emit();
}

export default function ThemeToggle() {
  const mounted = useSyncExternalStore(subscribe, () => true, () => false);
  const isDark = useSyncExternalStore(subscribe, isDarkTheme, () => true);

  if (!mounted) {
    return <div className="theme-toggle-placeholder" />;
  }

  return (
    <button
      type="button"
      className="theme-toggle"
      onClick={() => applyTheme(isDark ? "light" : "dark")}
      aria-label="Toggle theme"
    >
      <Sun size={18} className={`theme-toggle-sun ${isDark ? "is-hidden" : ""}`} />
      <Moon size={18} className={`theme-toggle-moon ${isDark ? "" : "is-hidden"}`} />
    </button>
  );
}
