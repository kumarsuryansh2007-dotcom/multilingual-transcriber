"use client";

import type { SummaryResult } from "@/types/transcript";

interface SummaryCardProps {
  summary: SummaryResult;
}

export default function SummaryCard({ summary }: SummaryCardProps) {
  return (
    <div className="space-y-5">
      <div>
        <h3 className="text-[15px] font-medium leading-6 text-[#f5f5f5]">{summary.title}</h3>
        <p className="mt-2 text-[13px] leading-6 text-[#c6c6c6]">{summary.overview}</p>
      </div>

      {summary.key_takeaways.length > 0 && (
        <Section title="Takeaways" items={summary.key_takeaways} />
      )}
      {summary.action_items.length > 0 && <Section title="Actions" items={summary.action_items} />}
      {summary.speaker_highlights.length > 0 && (
        <Section title="Speakers" items={summary.speaker_highlights} />
      )}
    </div>
  );
}

function Section({ title, items }: { title: string; items: string[] }) {
  return (
    <div>
      <h4 className="mb-2 text-[11px] uppercase tracking-[0.14em] text-[#6f6f6f]">{title}</h4>
      <ul className="space-y-1.5 text-[13px] leading-5 text-[#d4d4d4]">
        {items.map((item, index) => (
          <li key={`${index}-${item}`} className="flex gap-2">
            <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-[#5c5c5c]" />
            <span>{item}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
