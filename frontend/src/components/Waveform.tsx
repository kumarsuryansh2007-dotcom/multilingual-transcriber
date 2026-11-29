"use client";

interface WaveformProps {
  levels: number[];
  active: boolean;
}

export function Waveform({ levels, active }: WaveformProps) {
  return (
    <div className="flex h-12 items-end justify-center gap-[3px]" aria-hidden>
      {levels.map((level, index) => (
        <span
          key={index}
          className="w-[3px] rounded-full bg-white transition-all duration-100"
          style={{
            height: `${Math.max(3, Math.round((active ? level : 0.08) * 48))}px`,
            opacity: active ? 0.35 + level * 0.65 : 0.18,
          }}
        />
      ))}
    </div>
  );
}
