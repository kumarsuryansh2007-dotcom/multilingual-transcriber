"use client";

import type { LanguageSelection, SingleLanguageCode } from "@/types/transcript";
import { SINGLE_LANGUAGES } from "@/types/transcript";

interface LanguageSelectorProps {
  value: LanguageSelection;
  disabled?: boolean;
  onChange: (value: LanguageSelection) => void;
}

export function LanguageSelector({ value, disabled = false, onChange }: LanguageSelectorProps) {
  const selectSingle = (code: SingleLanguageCode) => {
    onChange({ ...value, singleLanguage: code });
  };

  const toggleMixed = (code: SingleLanguageCode) => {
    const selected = value.languages.includes(code);
    if (selected) {
      onChange({ ...value, languages: value.languages.filter((item) => item !== code) });
      return;
    }
    if (value.languages.length >= 3) return;
    onChange({ ...value, languages: [...value.languages, code] });
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-[13px] text-[#8a8a8a]">Languages</p>
        <div className="flex rounded-md bg-white/5 p-0.5">
          {(
            [
              ["single", "One"],
              ["multi", "Mixed"],
            ] as const
          ).map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              disabled={disabled}
              onClick={() => onChange({ ...value, mode })}
              className={`h-6 rounded px-2 text-[12px] transition disabled:opacity-40 ${
                value.mode === mode ? "bg-white text-black" : "text-[#a3a3a3] hover:text-white"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-0.5">
        {SINGLE_LANGUAGES.map((language) => {
          const selected =
            value.mode === "single"
              ? value.singleLanguage === language.code
              : value.languages.includes(language.code);
          const blocked = value.mode === "multi" && !selected && value.languages.length >= 3;
          return (
            <button
              key={language.code}
              type="button"
              disabled={disabled || blocked}
              aria-pressed={selected}
              onClick={() => (value.mode === "single" ? selectSingle(language.code) : toggleMixed(language.code))}
              className={`flex h-8 w-full items-center justify-between rounded-md px-2 text-left text-[13px] transition disabled:opacity-30 ${
                selected ? "bg-white/10 text-white" : "text-[#a3a3a3] hover:bg-white/[0.04] hover:text-white"
              }`}
            >
              <span>{language.label}</span>
              {language.native !== language.label && (
                <span className="text-[12px] text-[#6f6f6f]">{language.native}</span>
              )}
            </button>
          );
        })}
      </div>

      <p className="text-[12px] leading-5 text-[#6f6f6f]">
        {value.mode === "single"
          ? "Recognition stays in the language you select."
          : `${value.languages.length} of 3 selected. Mixed speech needs 2 or 3.`}
      </p>
    </div>
  );
}
